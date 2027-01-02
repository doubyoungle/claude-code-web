import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stageWindowsPty } from "../packaging/windows/stage-pty.mjs";

test("Windows desktop replaces a partially traced PTY including its dynamic worker", (t) => {
  const root = mkdtempSync(join(tmpdir(), "stage-pty-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "node-pty");
  mkdirSync(target);
  writeFileSync(join(target, "package.json"), "{}");
  for (const arch of ["x64", "arm64"]) {
    stageWindowsPty(join(process.cwd(), "node_modules", "node-pty"), target, arch);
    assert.deepEqual(readdirSync(join(target, "prebuilds")), ["win32-" + arch]);
    assert.ok(existsSync(join(target, "lib", "worker", "conoutSocketWorker.js")));
    assert.ok(existsSync(join(target, "lib", "windowsPtyAgent.js")));
    for (const file of ["conpty.dll", "OpenConsole.exe"]) {
      assert.ok(existsSync(join(target, "prebuilds", "win32-" + arch, "conpty", file)));
    }
  }
});
