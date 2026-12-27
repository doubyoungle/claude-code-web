import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createJiti } from "jiti";
import { sessionTitle, stripTaskNotifications } from "../../../lib/claude-command.mjs";
import { Transcript } from "./messages.ts";

const notice = (summary) =>
  "<task-notification><task-id>task-1</task-id><status>completed</status><summary>" +
  summary +
  "</summary></task-notification>";
const xml = notice("Finished");
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });

test("protocol removal preserves fences, inline examples and blank-line boundaries", () => {
  for (const fence of ["~~~", "```"]) {
    const code = fence + "xml\n" + xml + "\n" + fence;
    const notification = notice("review\n" + fence + "js\nhello\n" + fence);
    for (const [raw, expected] of [
      ["before\n" + notification + "\n" + code, "before\n" + code],
      [code + "\nafter\n" + notification, code + "\nafter"],
      ["  " + notification + "  ", ""],
      ["`example " + xml + "`\n" + notification, "`example " + xml + "`"],
      ["  margin\r\n" + notification + "\r\n  keep", "  margin\r\n  keep"],
    ]) {
      const calls = [];
      assert.equal(
        stripTaskNotifications(raw, (body) => calls.push(body)),
        expected,
      );
      assert.equal(calls.length, 1);
      assert.match(calls[0], /hello/);
    }
  }
});

test("unattributed prose, human input and attachments stay literal while protocol text updates once", async () => {
  const { extractClaudeSearchUnits } = await jiti.import("@/lib/claude-search.ts");
  const log = new Transcript();
  const example = "示例：" + xml + "结束";
  const attachment = '[Claude Web attachment] "a.txt"\n' + xml;
  const user = { content: example };
  log.accept("user", user);
  log.accept("user", { content: xml, literalInput: true });
  log.accept("user", {
    content: [
      { type: "text", text: attachment },
      { type: "text", text: example },
    ],
  });
  assert.deepEqual(
    log.messages.map((m) => m.text),
    [example, xml, example],
  );
  assert.equal(Buffer.from(log.messages[2].attachments[0].data, "base64").toString(), xml);
  const blocks = ["<system-reminder>", notice("\n~~~js\nsecret\n~~~\n"), "</system-reminder>", "visible"].map(
    (text) => ({ type: "text", text }),
  );
  const protocol = { content: blocks, taskProtocol: true };
  assert.deepEqual(
    extractClaudeSearchUnits([user, protocol].map((message) => ({ type: "user", message }))).map(
      (u) => u.text,
    ),
    [example, "visible"],
  );
  const updates = [];
  const live = new Transcript((tool) => updates.push(tool));
  live.accept("assistant", { content: [{ type: "tool_use", id: "call", name: "Agent", input: {} }] });
  live.handleSubagent({ type: "system", subtype: "task_started", task_id: "task-1", tool_use_id: "call" });
  live.handleSubagent({
    type: "system",
    subtype: "task_notification",
    task_id: "task-1",
    tool_use_id: "call",
    status: "completed",
    summary: "~~~js\nsecret\n~~~",
  });
  live.accept("user", protocol);
  assert.deepEqual(
    live.messages.map((m) => m.text),
    ["", "visible"],
  );
  assert.equal(updates.filter((tool) => tool.agent?.status === "completed").length, 1);
});

test("CLI command arguments containing task XML survive playback, search and both exports", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-command-xml-")));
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
  const command = {
    uuid: randomUUID(),
    parentUuid: null,
    cwd,
    sessionId: id,
    version: "2.1.358",
    timestamp: new Date().toISOString(),
    isSidechain: false,
    userType: "external",
    type: "user",
    rowSource: "user",
    promptId: randomUUID(),
    message: {
      role: "user",
      content: "<command-name>/explain</command-name><command-args>" + xml + "</command-args>",
    },
  };
  const output = {
    ...command,
    uuid: randomUUID(),
    parentUuid: command.uuid,
    type: "system",
    rowSource: "local",
    subtype: "local_command",
    message: undefined,
    content: "<local-command-stdout>answer</local-command-stdout>",
  };
  const typed = {
    ...command,
    uuid: randomUUID(),
    parentUuid: output.uuid,
    message: { role: "user", content: xml },
  };
  const system = {
    ...typed,
    uuid: randomUUID(),
    parentUuid: typed.uuid,
    rowSource: "harness",
    promptId: undefined,
    message: { role: "user", content: "before\n" + notice("metadata") + "\n~~~txt\nkeep\n~~~" },
  };
  await writeFile(
    join(dir, id + ".jsonl"),
    [command, output, typed, system].map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  const { commandHistory } = await jiti.import("@/lib/claude-history.ts");
  const { extractClaudeSearchUnits } = await jiti.import("@/lib/claude-search.ts");
  const rows = await commandHistory(id, cwd);
  const log = new Transcript();
  for (const row of rows) log.accept(row.type, row.message, row.uuid);
  const expected = ["/explain " + xml, "answer", xml, "before\n~~~txt\nkeep\n~~~"];
  assert.deepEqual(
    log.finish().map((m) => m.text),
    expected,
  );
  assert.deepEqual(
    extractClaudeSearchUnits(rows).map((u) => u.text),
    expected.map((text) => text.replace(/\s+/g, " ")),
  );
  const { POST } = await jiti.import("./session/route.ts");
  for (const format of ["markdown", "json"]) {
    const res = await POST(
      new Request("http://localhost:30142/api/claude/session", {
        method: "POST",
        headers: { host: "localhost:30142", "x-claude-web": "1" },
        body: JSON.stringify({ action: "export", format, id, cwd }),
      }),
    );
    assert.equal(res.status, 200);
    const body = await res.text();
    if (format === "json") {
      const messages = JSON.parse(body).messages;
      assert.equal(messages[0].message.content, command.message.content);
      assert.equal(messages[1].message.content, output.content);
    } else {
      for (const value of expected) assert.ok(body.includes(value));
      assert.doesNotMatch(body, /metadata|<command-name>/);
    }
  }
});

test("custom titles preserve embedded XML examples and command arguments, hiding standalone notifications", () => {
  assert.equal(sessionTitle("generated", "example: " + xml), "example: " + xml);
  assert.equal(sessionTitle(xml), "");
  assert.equal(sessionTitle("/explain " + xml), "/explain " + xml);
});
