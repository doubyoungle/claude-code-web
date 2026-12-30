import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, writeFile, readFile, chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";

test("isolated Claude session lifecycle", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-session-actions-")));
  const vars = { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, ".claude") };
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
  const later = {
    ...user,
    parentUuid: assistant.uuid,
    uuid: randomUUID(),
    message: { role: "user", content: "Later" },
  };
  await writeFile(
    join(dir, id + ".jsonl"),
    [user, assistant, later].map((row) => JSON.stringify(row) + "\n").join(""),
  );
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const { POST } = await jiti.import("./route.ts");
  const { startJob, completeJob, taskList } = await jiti.import("../tasks/store.ts");
  const request = (action, options = {}, headers = {}) =>
    POST(
      new Request("http://localhost:30142/api/claude/session", {
        method: "POST",
        headers: { host: "localhost:30142", "x-claude-web": "1", ...headers },
        body: JSON.stringify({ id, cwd, action, ...options }),
      }),
    );
  assert.equal((await request("delete", { confirmId: id }, { origin: "http://other.local" })).status, 403);
  assert.equal((await request("delete")).status, 400);
  assert.equal((await request("rename", { title: " " })).status, 400);
  assert.equal((await request("fork", { cwd: root })).status, 404);
  globalThis.claudeWebRegistry.active.add(id);
  assert.equal((await request("delete", { confirmId: id })).status, 409);
  const md = await request("export", { format: "markdown" });
  assert.match(await md.text(), /hello world/);
  globalThis.claudeWebRegistry.active.delete(id);
  const sessions = join(vars.CLAUDE_CONFIG_DIR, "sessions");
  await mkdir(sessions, { recursive: true });
  const marker = join(sessions, process.pid + ".json");
  const record = { sessionId: id, pid: process.pid, status: "busy" };
  await writeFile(marker, JSON.stringify(record));
  const file = join(dir, id + ".jsonl");
  const original = await readFile(file);
  for (const action of ["rename", "fork", "delete"]) {
    const response = await request(action, { title: "busy", confirmId: id });
    assert.equal(response.status, 409, action);
    assert.match((await response.json()).error, /CLI/);
    assert.equal(globalThis.claudeWebRegistry.active.has(id), false);
    assert.deepEqual(await readFile(file), original);
  }
  assert.equal((await request("export", { format: "json" })).status, 200);
  await writeFile(marker, JSON.stringify({ ...record, status: "idle" }));
  assert.deepEqual(await (await request("rename", { title: "新标题" })).json(), { id });
  const json = async (sessionId) => (await request("export", { id: sessionId, format: "json" })).json();
  const parent = await json(id);
  assert.equal(parent.session.summary, "新标题");
  assert.equal(parent.messages.length, 3);
  assert.equal((await request("fork", { messageId: randomUUID() })).status, 404);
  assert.equal((await request("fork", { messageId: assistant.uuid, before: true })).status, 400);
  const at = async (messageId, before = false) =>
    (await (await request("fork", { messageId, before })).json()).id;
  assert.equal(await at(user.uuid, true), null);
  assert.equal((await json(await at(user.uuid))).messages.length, 1);
  assert.equal((await json(await at(assistant.uuid))).messages.length, 2);
  assert.equal((await json(await at(later.uuid, true))).messages.length, 2);
  const fork = await (await request("fork")).json();
  assert.ok(fork.id && fork.id !== id);
  assert.equal((await json(fork.id)).messages.length, 3);
  const job = startJob(fork.id, cwd, [], "fork", new AbortController());
  assert.equal((await request("delete", { id: fork.id, confirmId: fork.id })).status, 409);
  completeJob(job);
  assert.ok(taskList().some((task) => task.id === fork.id));
  await writeFile(marker, JSON.stringify(record)); // A busy parent must not block its idle fork.
  // Even if the sidebar metadata cannot be written, a completed deletion must report success.
  const meta = join(root, ".claude-web");
  const readOnly = process.platform !== "win32" && process.getuid() !== 0;
  if (readOnly) {
    await mkdir(meta, { recursive: true });
    await writeFile(join(meta, "ui-state.json"), JSON.stringify({ pinned: [fork.id] }));
    await chmod(meta, 0o500);
  }
  try {
    assert.equal((await request("delete", { id: fork.id, confirmId: fork.id })).status, 200);
  } finally {
    if (readOnly) await chmod(meta, 0o700);
  }
  assert.ok(!taskList().some((task) => task.id === fork.id));
  assert.equal((await request("export", { id: fork.id, format: "json" })).status, 404);
  assert.deepEqual(await json(id), parent);
});
