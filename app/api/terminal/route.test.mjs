import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { POST } = await jiti.import("./route.ts");

test("a deleted folder is refused with the typed cwd-missing body, not a 500 naming the OS error", async (t) => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "claude-web-terminal-route-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const gone = path.join(parent, "deleted-project");

  const response = await POST(
    new Request("http://localhost/api/terminal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: gone }),
    }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: `Directory does not exist: ${gone}`,
    reason: "cwd-missing",
    cwd: gone,
  });
});

test("Windows shell lookup preserves non-ASCII paths and validates candidates", {
  skip: process.platform !== "win32",
}, async (t) => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "claude-terminal-shell-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "工具目录-测试");
  await mkdir(dir);
  const pwsh = path.join(dir, "pwsh.exe");
  await writeFile(pwsh, "");
  const env = { ...process.env, PATH: dir, Path: dir, PATHEXT: ".EXE;.CMD" };
  const { resolveWindowsExecutable } = await jiti.import("../../../lib/claude-env.mjs");
  assert.equal(resolveWindowsExecutable("pwsh.exe", env), pwsh);
  assert.equal(resolveWindowsExecutable("powershell.exe", env), "");
  const { terminalShell } = await jiti.import("../../../lib/terminal-manager.ts");
  assert.deepEqual(terminalShell("win32", env), { file: pwsh, args: [] });

  // Store pwsh starts in a different job on Windows 10. Model both the
  // execution alias and a package directory without requiring Store in CI.
  const alias = path.join(parent, "Microsoft", "WindowsApps");
  const packaged = path.join(alias, "Microsoft.PowerShell_fixture");
  await mkdir(packaged, { recursive: true });
  for (const folder of [alias, packaged]) await writeFile(path.join(folder, "pwsh.exe"), "");
  const legacy = path.join(parent, "powershell.exe");
  await writeFile(legacy, "");
  const PATH = `"${alias}";${packaged};${parent}`;
  assert.equal(terminalShell("win32", { PATH }).file, path.join(alias, "pwsh.exe"));
  const desktop = { PATH, CLAUDE_WEB_DESKTOP: "1" };
  assert.equal(terminalShell("win32", desktop).file, legacy);
  assert.equal(terminalShell("win32", { ...desktop, PATH: PATH + ";" + dir }).file, pwsh);
});

test("terminal routes reject malformed and oversized requests before dispatch", async () => {
  const send = await jiti.import("./[id]/route.ts");
  for (const fn of [POST, send.POST]) {
    for (const [body, status] of [
      ["null", 400],
      ["{", 400],
      ["a".repeat(400000), 413],
    ]) {
      const req = new Request("http://localhost/api/terminal", { method: "POST", body });
      assert.equal((await fn(req, { params: Promise.resolve({ id: "fixture" }) })).status, status);
    }
  }
});

test("a Windows junction reconnects to its existing terminal unless it is retargeted", {
  skip: process.platform !== "win32",
}, async (t) => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "claude-terminal-junction-"));
  const target = path.join(parent, "workspace");
  const other = path.join(parent, "other");
  const alias = path.join(parent, "alias");
  await mkdir(target);
  await mkdir(other);
  await symlink(target, alias, "junction");
  const { windowsTerminalCwd } = await jiti.import("../../../lib/terminal-cwd.ts");
  const { GET, DELETE } = await jiti.import("./[id]/route.ts");
  const oldRegistry = globalThis.__claudeWebTerminals;
  const oldRoots = globalThis.__claudeWebAllowedRootsCache;
  const id = "c".repeat(32);
  const registry = (globalThis.__claudeWebTerminals = new Map());
  globalThis.__claudeWebAllowedRootsCache = { roots: new Set([parent]), expiresAt: Date.now() + 30_000 };
  t.after(async () => {
    globalThis.__claudeWebTerminals = oldRegistry;
    globalThis.__claudeWebAllowedRootsCache = oldRoots;
    await rm(parent, { recursive: true, force: true });
  });
  const canonical = windowsTerminalCwd(target);
  assert.equal(windowsTerminalCwd(alias), canonical);
  registry.set(id, { cwd: alias, windowsCwd: canonical, listeners: new Set(), exited: true });
  const params = { params: Promise.resolve({ id }) };
  const req = new Request("http://localhost/api/terminal/" + id + "?" + new URLSearchParams({ cwd: alias }));
  const restored = await GET(req, params);
  assert.equal(restored.status, 200);
  const reattach = await POST(new Request("http://localhost/api/terminal", {
    method: "POST", body: JSON.stringify({ id, cwd: alias }),
  }));
  assert.equal(reattach.status, 200);
  await rm(alias, { recursive: true });
  await symlink(other, alias, "junction");
  assert.equal((await GET(req, params)).status, 409);
  await DELETE(req, params);
  assert.equal(registry.has(id), true);
});
test("terminal event streams bound subscriptions and stop attaching on replay backpressure", async (t) => {
  const { GET } = await jiti.import("./events/route.ts");
  const old = globalThis.__claudeWebTerminals;
  const map = (globalThis.__claudeWebTerminals = new Map());
  t.after(() => {
    for (const record of map.values()) clearTimeout(record.cleanupTimer);
    globalThis.__claudeWebTerminals = old;
  });
  const ids = Array.from({ length: 65 }, (_, i) => i.toString(16).padStart(32, "0"));
  const get = (names) => GET(new Request("http://localhost/api/terminal/events?t=" + names.join("&t=")));
  assert.equal((await get(ids)).status, 400);
  assert.equal((await get(["bad"])).status, 400);
  for (const id of ids.slice(0, 6))
    map.set(id, {
      cwd: os.tmpdir(),
      backlog: "\0".repeat(128 * 1024),
      listeners: new Set(),
      offset: 128 * 1024,
    });
  const response = await get(ids.slice(0, 12));
  assert.equal(response.status, 200);
  for (const record of map.values()) assert.equal(record.listeners.size, 0);
  await response.body.cancel();
});
