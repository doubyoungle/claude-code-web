import { test, after } from "node:test";
import { mkdtemp, writeFile, readFile, mkdir, rm, stat, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const home = await realpath(await mkdtemp(join(tmpdir(), "cc-resource-")));
const old = process.env.HOME;
process.env.HOME = home;
after(async () => {
  if (old) process.env.HOME = old;
  else delete process.env.HOME;
  await rm(home, { recursive: true, force: true });
});
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { resource, approvedServers } = await jiti.import("@/lib/claude-resources");
const { getClaudeSettings, saveClaudeSettings } = await jiti.import("@/lib/claude-settings");
const { POST } = await jiti.import("./route.ts");
test("requires local access and rejects unsafe resource keys", async () => {
  assert.equal(
    (await POST(new Request("http://127.0.0.1:30142/api/claude/resources", { method: "POST" }))).status,
    403,
  );
  for (const id of ["../x", "a/b", "constructor", "-option"])
    await assert.rejects(resource({ action: "read", id }));
  await assert.rejects(resource({ action: "install", id: "--help" }));
});
test("CLAUDE.md, skill creation, conflict and archive are scoped to safe files", async () => {
  const memory = await resource({ action: "write", text: "fixtures", revision: "new" });
  assert.deepEqual(await resource({ action: "read" }), memory);
  await assert.rejects(resource({ action: "write", text: "oops", revision: "new" }), { status: 409 });
  const created = await resource({ action: "write", id: "skill", text: "demo", revision: "new" });
  assert.deepEqual(await resource({ action: "skills" }), { skills: ["skill"] });
  await resource({ action: "archive", id: "skill", revision: created.revision });
  assert.deepEqual(await resource({ action: "skills" }), { skills: [] });
  if (process.platform !== "win32") {
    await symlink(home, join(home, ".claude", "skills", "escape"));
    await assert.rejects(resource({ action: "write", id: "escape", text: "bad", revision: "new" }));
  }
});
test("auto backup and revision-checked restore preserve secrets without returning contents", async () => {
  await mkdir(join(home, ".claude"), { recursive: true });
  const file = join(home, ".claude", "settings.json");
  const raw = JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "temporary-secret" }, model: "opus" });
  await writeFile(file, raw);
  const before = await getClaudeSettings();
  const changed = await saveClaudeSettings({ ...before.settings, model: "sonnet" }, before.revision);
  const result = await resource({ action: "backups" });
  assert.equal(result.backups.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /temporary-secret/);
  const id = result.backups[0];
  if (process.platform !== "win32")
    assert.equal((await stat(join(home, ".claude-web", "settings-backups", id))).mode & 0o777, 0o600);
  await assert.rejects(resource({ action: "restore", id, revision: before.revision }), { status: 409 });
  await assert.rejects(resource({ action: "restore", id: "../bad", revision: changed.revision }));
  await resource({ action: "restore", id, revision: changed.revision });
  assert.equal(await readFile(file, "utf8"), raw);
  assert.equal((await resource({ action: "backups" })).backups.length, 2);
});
test("MCP approval is per project, default off, and pinned to exact config", async () => {
  const file = join(home, ".claude.json");
  const srv = { command: "test", env: { TOKEN: "temporary-secret" } };
  await writeFile(file, JSON.stringify({ mcpServers: { docs: srv } }));
  const args = { cwd: home, id: "docs" };
  const view = await resource({ ...args, action: "mcp" });
  assert.doesNotMatch(JSON.stringify(view), /temporary-secret/);
  assert.deepEqual(await approvedServers(home), {});
  const revision = view.servers[0].revision;
  await assert.rejects(resource({ ...args, action: "grant", revision }));
  await resource({ ...args, action: "grant", trusted: true, revision });
  assert.deepEqual(await approvedServers(home), { docs: srv });
  assert.deepEqual(await approvedServers(join(home, ".claude")), {});
  await writeFile(file, JSON.stringify({ mcpServers: { docs: { command: "other" } } }));
  assert.deepEqual(await approvedServers(home), {});
  await assert.rejects(resource({ ...args, action: "grant", trusted: true, revision }), { status: 409 });
});
