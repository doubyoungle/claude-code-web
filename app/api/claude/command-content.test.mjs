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
  log.accept("user", { content: "<local-command-caveat>hidden</local-command-caveat>" });
  log.accept("user", {
    content: [{ type: "text", text: invocation.replace("<command-args>", "<command-args>100k") }],
  });
  log.accept("user", { content: "<local-command-stderr>\x1b[31mfailed\x1b[0m</local-command-stderr>" });
  log.accept("user", { content: "Example: " + invocation });
  log.accept("assistant", { content: invocation });
  assert.deepEqual(log.finish(), [
    { role: "user", text: "/autocompact 100k" },
    { role: "assistant", text: "failed" },
    { role: "user", text: "Example: " + invocation },
    { role: "assistant", text: invocation },
  ]);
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
    [command, output].map((v) => JSON.stringify(v)).join("\n") + "\n",
  );
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const { commandHistory } = await jiti.import("@/lib/claude-history.ts");
  const { extractClaudeSearchUnits } = await jiti.import("@/lib/claude-search.ts");
  const rows = await commandHistory(id, cwd);
  const log = new Transcript();
  for (const row of rows) log.accept(row.type, row.message, row.uuid);
  const expected = [
    { role: "user", text: "/autocompact", uuid: command.uuid },
    { role: "assistant", text: "Window 400k", uuid: output.uuid },
  ];
  assert.deepEqual(log.finish(), expected);
  assert.deepEqual(
    extractClaudeSearchUnits(rows),
    expected.map(({ role, ...rest }) => ({ kind: role, ...rest })),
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
