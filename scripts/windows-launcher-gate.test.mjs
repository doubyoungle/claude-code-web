import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const source = readFileSync(new URL("../packaging/windows/launcher/Program.cs", import.meta.url), "utf8");

test("tray child loads the server only after its launcher releases the process", async (t) => {
  const gate = source.match(/const string startupGate = "([^"]+)"/)?.[1];
  assert.ok(gate, "missing server startup gate");
  const cwd = mkdtempSync(join(tmpdir(), "claude-tray-gate-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "server.js"), "require('node:fs').writeFileSync('started', 'yes');");
  const closingLauncher = spawn(process.execPath, ["-e", gate], { cwd });
  const gone = once(closingLauncher, "exit");
  closingLauncher.stdin.end();
  assert.deepEqual(await gone, [1, null]);
  assert.equal(existsSync(join(cwd, "started")), false);
  const readyLauncher = spawn(process.execPath, ["-e", gate], { cwd });
  const finished = once(readyLauncher, "exit");
  readyLauncher.stdin.end("1");
  assert.deepEqual(await finished, [0, null]);
  assert.equal(readFileSync(join(cwd, "started"), "utf8"), "yes");
});
