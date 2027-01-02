import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { POST } = await jiti.import("./route.ts");

test("terminal creation refuses a conflicting workspace without replacing the original terminal", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "terminal-conflict-"));
  const oldRegistry = globalThis.__claudeWebTerminals;
  const oldRoots = globalThis.__claudeWebAllowedRootsCache;
  t.after(async () => {
    globalThis.__claudeWebTerminals = oldRegistry;
    globalThis.__claudeWebAllowedRootsCache = oldRoots;
    await rm(root, { recursive: true, force: true });
  });
  const first = join(root, "项目 A");
  const other = join(root, "项目 B");
  await mkdir(first);
  await mkdir(other);
  const id = "a".repeat(32);
  const record = { cwd: first };
  const registry = (globalThis.__claudeWebTerminals = new Map([[id, record]]));
  globalThis.__claudeWebAllowedRootsCache = { roots: new Set([first, other]), expiresAt: Date.now() + 30_000 };
  const create = (cwd) => POST(new Request("http://localhost/api/terminal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, cwd }),
  }));

  const denied = await create(root);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "Access denied" });
  const conflict = await create(other);
  assert.equal(conflict.status, 409);
  const message = "Terminal belongs to a different workspace";
  assert.deepEqual(await conflict.json(), { error: message });
  const restored = await create(first);
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), { id });
  assert.equal(registry.get(id), record);

  // A matching message or a third-party status alone is not a typed refusal.
  t.mock.method(registry, "get", () => { throw Object.assign(new Error(message), { status: 409 }); });
  assert.equal((await create(first)).status, 500);
});
