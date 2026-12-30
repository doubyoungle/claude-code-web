import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, realpath, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";

test("isolated native checkpoint rewind", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-session-actions-")));
  const vars = {
    HOME: root,
    USERPROFILE: root,
    CLAUDE_CONFIG_DIR: join(root, ".claude"),
  };
  // A clean CI runner has the SDK platform dependency but no global Claude CLI.
  if (!process.env.CLAUDE_WEB_CLI) {
    const binary = process.platform === "win32" ? "claude.exe" : "claude";
    const bundled = join(
      process.cwd(),
      `node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`,
      binary,
    );
    if (await realpath(bundled).catch(() => null)) vars.CLAUDE_WEB_CLI = bundled;
  }
  const old = { ...process.env };
  Object.assign(process.env, vars);
  t.after(async () => {
    for (const key of Object.keys(vars))
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const cwd = join(root, "project");
  await mkdir(cwd);
  await mkdir(vars.CLAUDE_CONFIG_DIR, { recursive: true });
  await writeFile(
    join(vars.CLAUDE_CONFIG_DIR, "settings.json"),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1", ANTHROPIC_AUTH_TOKEN: "fixture" } }),
  );
  const dir = join(vars.CLAUDE_CONFIG_DIR, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(dir, { recursive: true });
  const id = randomUUID();
  const user = {
    parentUuid: null,
    isSidechain: false,
    userType: "external",
    cwd,
    sessionId: id,
    version: "2.1.358",
    type: "user",
    message: { role: "user", content: "Hello" },
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
  };
  const assistant = {
    ...user,
    parentUuid: user.uuid,
    type: "assistant",
    message: { role: "assistant", type: "message", content: [{ type: "text", text: "hello world" }] },
    uuid: randomUUID(),
  };
  const toolResult = {
    ...user,
    parentUuid: assistant.uuid,
    uuid: randomUUID(),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "call_fixture", content: "result" }],
    },
  };
  const notification = {
    ...user,
    parentUuid: toolResult.uuid,
    uuid: randomUUID(),
    message: {
      role: "user",
      content:
        "<task-notification><task-id>a0123456789abcdef</task-id><status>completed</status><summary>done</summary></task-notification>",
    },
  };
  const time = new Date().toISOString();
  const snapshot = {
    type: "file-history-snapshot",
    messageId: user.uuid,
    snapshot: {
      messageId: user.uuid,
      trackedFileBackups: { "demo.txt": { backupFileName: null, version: 1, backupTime: time } },
      timestamp: time,
    },
    isSnapshotUpdate: false,
  };
  await writeFile(join(cwd, "demo.txt"), "new");
  await writeFile(
    join(dir, id + ".jsonl"),
    [snapshot, user, assistant, toolResult, notification].map((row) => JSON.stringify(row) + "\n").join(""),
  );
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const { POST } = await jiti.import("./route.ts");
  const request = async (action, confirm, messageId = user.uuid) =>
    POST(
      new Request("http://localhost:30142/api/claude/checkpoint", {
        method: "POST",
        headers: { host: "localhost:30142", "x-claude-web": "1" },
        body: JSON.stringify({ id, cwd, uuid: messageId, action, confirm }),
      }),
    );
  assert.equal((await request("timeline")).status, 403);
  const { allowFileRoot } = await jiti.import("@/lib/file-access");
  allowFileRoot(cwd);
  assert.equal((await request("preview", undefined, toolResult.uuid)).status, 404);
  assert.equal((await request("preview", undefined, notification.uuid)).status, 404);
  assert.equal((await request("restore")).status, 400);
  const previewResponse = await request("preview");
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.deepEqual(preview.filesChanged, [join(cwd, "demo.txt")], JSON.stringify(preview));
  assert.deepEqual(preview.diffs, [
    { path: join(cwd, "demo.txt"), oldText: "new", newText: "", remove: true },
  ]);
  const listing = await (await request("timeline")).json();
  assert.deepEqual(listing.timeline, [{ uuid: user.uuid, title: "Hello", tracked: 1, timestamp: time }]);
  const file = join(cwd, "demo.txt");
  assert.equal(await readFile(file, "utf8"), "new");
  const sessions = join(vars.CLAUDE_CONFIG_DIR, "sessions");
  await mkdir(sessions, { recursive: true });
  const marker = join(sessions, process.pid + ".json");
  await writeFile(marker, JSON.stringify({ sessionId: id, pid: process.pid, status: "busy" }));
  assert.equal((await request("timeline")).status, 200);
  for (const action of ["preview", "restore"]) {
    const response = await request(action, preview.fingerprint);
    assert.equal(response.status, 409, action);
    assert.match((await response.json()).error, /CLI/);
    assert.equal(globalThis.claudeWebRegistry.active.has(id), false);
    assert.equal(await readFile(file, "utf8"), "new");
  }
  await rm(marker);
  await writeFile(file, "changed");
  assert.equal((await request("restore", preview.fingerprint)).status, 409);
  assert.equal(await readFile(file, "utf8"), "changed");
  const latest = await (await request("preview")).json();
  const result = await (await request("restore", latest.fingerprint)).json();
  assert.equal(result.canRewind, true, JSON.stringify(result));
  await assert.rejects(readFile(file), { code: "ENOENT" });
});
