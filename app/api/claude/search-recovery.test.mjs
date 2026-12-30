import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, link, mkdir, mkdtemp, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { claudeProjectDirName } from "../../../lib/claude-transcript.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { searchClaudeSessions } = await jiti.import("../../../lib/claude-search.ts");

async function fixture(t, text) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "search-recovery-")));
  const config = join(root, ".claude");
  const cwd = join(root, "project");
  const cache = globalThis.__claudeWebSearchCache;
  globalThis.__claudeWebSearchCache = undefined;
  for (const [key, value] of Object.entries({ HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: config })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  t.after(async () => {
    globalThis.__claudeWebSearchCache = cache;
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  await mkdir(cwd);
  const dir = join(config, "projects", claudeProjectDirName(cwd));
  await mkdir(dir, { recursive: true });
  const sessionId = randomUUID();
  const path = join(dir, sessionId + ".jsonl");
  const common = { sessionId, cwd, isSidechain: false, timestamp: new Date().toISOString() };
  const user = {
    ...common, type: "user", uuid: randomUUID(), parentUuid: null,
    message: { role: "user", content: "anchorquestion" },
  };
  const assistant = {
    ...common, type: "assistant", uuid: randomUUID(), parentUuid: user.uuid,
    message: { role: "assistant", model: "fixture", content: [{ type: "text", text }] },
  };
  await writeFile(path, JSON.stringify(user) + "\n" + JSON.stringify(assistant) + "\n");
  return { path, assistant, index: join(root, ".claude-web", "search-v1") };
}

test("unverified history stays partial and cannot poison either search cache", async (t) => {
  const { path, index } = await fixture(t, "answerneedle");
  // A second link blocks verification without changing file size or mtime.
  await link(path, path + ".alias");
  const partial = await searchClaudeSessions("anchorquestion", false);
  assert.ok(partial.matches.some((m) => m.kind === "user"));
  assert.equal(partial.truncated, true);
  assert.deepEqual((await searchClaudeSessions("answerneedle", false)).matches, []);
  assert.equal(globalThis.__claudeWebSearchCache.size, 0);
  assert.deepEqual(await readdir(index).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  }), []);

  await unlink(path + ".alias");
  for (const cold of [false, true]) {
    if (cold) globalThis.__claudeWebSearchCache.clear();
    const recovered = await searchClaudeSessions("answerneedle", false);
    assert.equal(recovered.truncated, false);
    assert.ok(recovered.matches.some((m) => m.kind === "assistant"));
  }
});

test("a negative disk filter hit preserves the truncation flag after memory eviction", async (t) => {
  const { index } = await fixture(t, "文".repeat(49_999) + "🚀beyondwindow");
  for (const cold of [false, true]) {
    if (cold) globalThis.__claudeWebSearchCache.clear();
    const result = await searchClaudeSessions("beyondwindow", false);
    assert.deepEqual(result.matches, []);
    assert.equal(result.truncated, true);
    assert.equal((await readdir(index)).length, 1);
    assert.equal(globalThis.__claudeWebSearchCache.size, cold ? 0 : 1);
  }
});

test("a replacement invalidates previously indexed assistant text and remains searchable", async (t) => {
  const { path, assistant } = await fixture(t, "obsoleteanswer");
  const before = await searchClaudeSessions("obsoleteanswer", false);
  assert.ok(before.matches.some((m) => m.uuid === assistant.uuid));
  const replacement = {
    ...assistant, uuid: randomUUID(), parentUuid: assistant.uuid, supersedes: [assistant.uuid],
    message: { ...assistant.message, content: [{ type: "text", text: "replacementanswer" }] },
  };
  await appendFile(path, JSON.stringify(replacement) + "\n");
  for (const cold of [false, true]) {
    if (cold) globalThis.__claudeWebSearchCache.clear();
    const removed = await searchClaudeSessions("obsoleteanswer", false);
    assert.deepEqual(removed.matches, []);
    assert.equal(removed.truncated, false);
    const current = await searchClaudeSessions("replacementanswer", false);
    assert.ok(current.matches.some((m) => m.uuid === replacement.uuid));
  }
});

test("a retracted call cannot leave an orphaned result in a searchable batch", async (t) => {
  const { path, assistant } = await fixture(t, "intro");
  const call = (id, parentUuid) => ({ ...assistant, parentUuid, uuid: randomUUID(),
    message: { role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: {} }] } });
  const a = call("a", assistant.uuid), b = call("b", a.uuid);
  const results = { ...assistant, type: "user", uuid: randomUUID(), parentUuid: b.uuid,
    message: { role: "user", content: [
      { type: "tool_result", tool_use_id: "a", content: "obsoleteoutput" },
      { type: "tool_result", tool_use_id: "b", content: "survivingoutput" },
    ] } };
  const next = { ...assistant, uuid: randomUUID(), parentUuid: results.uuid, supersedes: [a.uuid] };
  await appendFile(path, [a, b, results, next].map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.deepEqual((await searchClaudeSessions("obsoleteoutput", false)).matches, []);
  assert.ok((await searchClaudeSessions("survivingoutput", false)).matches.some((m) => m.toolUseId === "b"));
});
