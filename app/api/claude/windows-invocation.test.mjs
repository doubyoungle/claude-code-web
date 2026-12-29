import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveWindowsExecutable } from "../../../lib/claude-env.mjs";
import { cliInvocation, npmClaudeShimTarget, UnsupportedCliInvocationError } from "../../../lib/claude-invocation.mjs";
import { cliProcess } from "../../../lib/claude-probe.mjs";

function fixture(t) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "claude-cli-项目-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  return cwd;
}

test("Windows discovery keeps supported PATHEXT order and reads mixed-case environment keys", (t) => {
  const cwd = fixture(t);
  for (const name of ["claude.PS1", "claude.EXE", "claude.CMD"]) writeFileSync(join(cwd, name), "");
  const env = { Path: cwd, PathExt: ".PS1; .EXE;.CMD" };
  assert.equal(resolveWindowsExecutable("claude", env), join(cwd, "claude.EXE"));
  assert.equal(resolveWindowsExecutable("claude.ps1", env), "");
  assert.equal(resolveWindowsExecutable("claude", { ...env, PathExt: ".PS1;.CMD;.EXE" }), join(cwd, "claude.CMD"));
  assert.equal(resolveWindowsExecutable("claude", { ...env, PathExt: ".PS1" }), "");
});

const template = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n";
const prelude = '\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\n';
const nativeLine = '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n';
const jsLine = 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';

test("npm shim recognition covers native and JS layouts while preserving custom wrappers", () => {
  assert.deepEqual(npmClaudeShimTarget(template + nativeLine), {
    path: "node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe", node: false,
  });
  assert.deepEqual(npmClaudeShimTarget(template + prelude + jsLine), {
    path: "node_modules\\@anthropic-ai\\claude-code\\cli.js", node: true,
  });
  assert.equal(npmClaudeShimTarget(template + 'SET "FIXTURE=custom"\r\n' + nativeLine), undefined);
});

test("npm native Claude shim runs its binary with exact arguments and the selected cwd", {
  skip: process.platform !== "win32",
}, async (t) => {
  const cwd = fixture(t);
  const bin = join(cwd, "node_modules", "@anthropic-ai", "claude-code", "bin");
  mkdirSync(bin, { recursive: true });
  const executable = join(bin, "claude.exe");
  copyFileSync(process.execPath, executable);
  const shim = join(cwd, "claude.cmd");
  writeFileSync(shim, template + nativeLine);
  const recorder = join(cwd, "record.cjs");
  writeFileSync(recorder, "console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));");
  const args = ["100%", "%USERNAME%", "hello !", 'quote "here"', "尾部路径\\", "a & b"];
  const result = await cliProcess(shim, [recorder, ...args], { cwd, timeout: 10000 });
  assert.equal(result.status, "ok");
  assert.deepEqual(JSON.parse(result.stdout), { cwd, args });
  const unc = "\\\\server\\share\\project";
  assert.equal(cliInvocation(shim, args, { cwd: unc }).file, executable);

  writeFileSync(shim, template + 'SET "FIXTURE=custom"\r\n' + nativeLine);
  assert.throws(() => cliInvocation(shim, args, { cwd }), UnsupportedCliInvocationError);
});

test("npm Claude JS shim preserves the Node entry and literal arguments", { skip: process.platform !== "win32" }, (t) => {
  const cwd = fixture(t);
  const pkg = join(cwd, "node_modules", "@anthropic-ai", "claude-code");
  mkdirSync(pkg, { recursive: true });
  const entry = join(pkg, "cli.js");
  writeFileSync(entry, "console.log(JSON.stringify(process.argv.slice(2)));");
  const shim = join(cwd, "claude.cmd");
  writeFileSync(shim, template + prelude + jsLine);
  const args = ["%USERNAME%", 'a "quoted" value', "中文\\尾部", ""];
  const invocation = cliInvocation(shim, args, { cwd, env: { Path: "" } });
  assert.equal(invocation.args[0], entry);
  assert.deepEqual(JSON.parse(execFileSync(invocation.file, invocation.args, { cwd, encoding: "utf8", timeout: 10000 })), args);
});

test("custom batch wrappers refuse unsupported tokens and UNC cwd without a child launch", {
  skip: process.platform !== "win32",
}, async (t) => {
  const cwd = fixture(t);
  const shim = join(cwd, "custom.cmd");
  writeFileSync(shim, "@echo off\r\nexit /b 0\r\n");
  for (const arg of ["%USERNAME%", "line one\nline two", "a & b", "hello !"]) {
    assert.throws(() => cliInvocation(shim, [arg], { cwd }), UnsupportedCliInvocationError);
  }
  assert.throws(() => cliInvocation(shim, [], { cwd: "\\\\server\\share" }), UnsupportedCliInvocationError);
  const denied = await cliProcess(shim, ["%USERNAME%"], { cwd });
  assert.equal(denied.status, "launch");
  assert.match(denied.warning, /批处理 CLI/);
  assert.doesNotMatch(denied.warning, /USERNAME/);
  const call = cliInvocation(shim, ["--settings", '{"disableAllHooks":true}'], { cwd });
  assert.equal(call.verbatim, true);
  assert.equal(execFileSync(call.file, call.args, { cwd, windowsVerbatimArguments: call.verbatim }).length, 0);
});
