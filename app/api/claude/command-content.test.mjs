import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { Transcript } from "./messages.ts";
import { attachmentPrompt } from "./attachments.ts";

const invocation =
  "<command-name>/autocompact</command-name>\n            <command-message>autocompact</command-message>\n            <command-args></command-args>";

test("command aliases, arguments, stderr and literal examples stay distinct", () => {
  assert.equal(attachmentPrompt("/auto-compact 100k", []), "/autocompact 100k");
  assert.equal(attachmentPrompt("/auto-compact-other", []), "/auto-compact-other");
  const log = new Transcript();
  const examples = [
    invocation,
    "<local-command-stdout>example</local-command-stdout>",
    "<local-command-caveat>hidden</local-command-caveat>",
    "示例：\n```xml\n<task-notification>example</task-notification>\n```",
  ];
  for (const content of examples) log.accept("user", { content });
  assert.deepEqual(
    log.finish(),
    examples.map((text) => ({ role: "user", text })),
  );
});

test("native CLI command results survive SDK history, search and export", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-slash-")));
  const old = process.env.CLAUDE_CONFIG_DIR;
  const config = (process.env.CLAUDE_CONFIG_DIR = join(root, ".claude"));
  t.after(async () => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
    await rm(root, { recursive: true, force: true });
  });
  const cwd = join(root, "project");
  const dir = join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(dir, { recursive: true });
  await mkdir(cwd);
  const id = randomUUID();
  const base = {
    isSidechain: false,
    userType: "external",
    cwd,
    sessionId: id,
    version: "2.1.358",
    timestamp: new Date().toISOString(),
  };
  const command = {
    ...base,
    type: "user",
    parentUuid: null,
    uuid: randomUUID(),
    message: { role: "user", content: invocation },
  };
  const output = {
    ...base,
    type: "system",
    subtype: "local_command",
    parentUuid: command.uuid,
    uuid: randomUUID(),
    content: "<local-command-stdout>Window 400k</local-command-stdout>",
  };
  await writeFile(
    join(dir, id + ".jsonl"),
    [
      command,
      output,
      { ...command, uuid: randomUUID(), parentUuid: output.uuid, message: { role: "user", content: "next" } },
    ]
      .map((v) => JSON.stringify(v))
      .join("\n") + "\n",
  );
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const { commandHistory } = await jiti.import("@/lib/claude-history.ts");
  const { extractClaudeSearchUnits } = await jiti.import("@/lib/claude-search.ts");
  const rows = await commandHistory(id, cwd);
  const log = new Transcript();
  for (const row of rows) log.accept(row.type, row.message, row.uuid);
  const expected = [
    { role: "user", text: "/autocompact", uuid: command.uuid },
    {
      role: "assistant",
      text: "Window 400k",
      commandOutput: true,
      commandName: "autocompact",
      uuid: output.uuid,
    },
  ];
  expected.push({ role: "user", text: "next", uuid: rows.at(-1).uuid });
  assert.deepEqual(log.finish(), expected);
  assert.deepEqual(
    extractClaudeSearchUnits(rows),
    expected.map(({ role, text, uuid }) => ({ kind: role, text, uuid })),
  );
  const { POST } = await jiti.import("./session/route.ts");
  for (const format of ["markdown", "json"]) {
    const response = await POST(
      new Request("http://localhost:30142/api/claude/session", {
        method: "POST",
        headers: { host: "localhost:30142", "x-claude-web": "1" },
        body: JSON.stringify({ action: "export", format, id, cwd }),
      }),
    );
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.match(text, /Window 400k/);
    if (format === "markdown") assert.doesNotMatch(text, /<command-|<local-command-/);
    else assert.match(text, /<local-command-stdout>/);
  }
});

test("compact preserves literal hook output and only marks CLI records", () => {
  const text =
    'Compacted PostCompact [if [ -x "$HOME/hook" ]; then echo **ok** 2>&1; fi] completed successfully: {}';
  const log = new Transcript();
  log.accept("assistant", { content: text, commandOutput: true });
  log.accept("assistant", { content: text });
  assert.deepEqual(log.finish(), [
    { role: "assistant", text, commandOutput: true },
    { role: "assistant", text },
  ]);
});

test("mixed terminal streams preserve alignment, ANSI is removed and stderr remains distinct", async () => {
  const { commandEvents } = await import("../../../lib/claude-command.mjs");
  const { appendDelta, commandMarkdown } = await import("../../claude/command-format.mjs");
  const raw =
    "<local-command-stdout>  \x1b[32mA\x1b[0m  \n</local-command-stdout>\n<local-command-stderr>  B  </local-command-stderr>";
  const turn = [];
  for (const e of commandEvents(raw, "/cost")) appendDelta(turn, e);
  assert.deepEqual(
    turn.map((m) => [m.text, m.commandName, !!m.commandError]),
    [
      ["  A  \n", "cost", false],
      ["  B  ", "cost", true],
    ],
  );
  assert.equal(commandMarkdown("context", false), true);
  assert.equal(commandMarkdown("context", true), false);
  assert.equal(commandMarkdown("usage", false), false);
  const files = [{ name: "a.txt", mimeType: "text/plain", data: "YQ==" }];
  for await (const item of attachmentPrompt("/auto-compact 100k", files))
    assert.equal(item.message.content.at(-1).text, "/autocompact 100k");
});

test("preserve examples and aligned text while filtering blank output and embedded notifications", async () => {
  const { commandEvents, stripTaskNotifications } = await import("../../../lib/claude-command.mjs");
  const notice = "<task-notification><task-id>foo</task-id><status>completed</status></task-notification>";
  const code = "~~~xml\n" + notice + "\n~~~";
  let calls = 0;
  assert.equal(
    stripTaskNotifications(notice + "\n<system-reminder></system-reminder>\n" + code, () => calls++),
    code,
  );
  assert.equal(calls, 1);
  assert.deepEqual(commandEvents("   ", "usage"), []);
  const log = new Transcript();
  log.accept("user", { content: notice, literalInput: true });
  assert.equal(log.finish()[0].text, notice);
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
  const { extractClaudeSearchUnits } = await jiti.import("@/lib/claude-search.ts");
  const units = extractClaudeSearchUnits([
    { type: "user", message: { content: code + "\n<system-reminder>hidden</system-reminder>" } },
  ]);
  assert.match(units[0].text, /task-id/);
  assert.doesNotMatch(units[0].text, /hidden/);
});
test("skill exact bare name outranks a command prefix", async () => {
  const { filterSlashCommands, buildSlashCommandLayout } = await import(
    "../../../lib/composer-slash-commands.ts"
  );
  const items = [
    { source: "skill", name: "skill:review" },
    { source: "prompt", name: "review-pr" },
  ];
  assert.equal(
    buildSlashCommandLayout(filterSlashCommands(items, "review"), "review").commands[0].name,
    "skill:review",
  );
});
