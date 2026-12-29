import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Give a CommonJS fixture the same entry point shape as an installed CLI. */
export function writeCliFixture(dir, source) {
  if (process.platform !== "win32") {
    const cli = join(dir, "claude-fixture");
    writeFileSync(cli, "#!/usr/bin/env node\n" + source, { mode: 0o700 });
    return cli;
  }
  const entry = join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.cjs");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, source);
  const shim = join(dir, "claude-fixture.cmd");
  writeFileSync(shim, [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b",
    ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.cjs" %*',
    "",
  ].join("\r\n"));
  return shim;
}
