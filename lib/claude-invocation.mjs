import { readFileSync, statSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { resolveWindowsExecutable, windowsEnvironmentValue } from "./claude-env.mjs";

const npmShimHead = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
].join("\n");

const npmNodePrelude = [
  "",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
].join("\n");

function isFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Execute a known npm-generated forwarding shim without cmd expansion.
 * A custom wrapper may intentionally change the environment or arguments.
 * Verify the whole template before replacing it with its Node invocation.
 */
export function npmClaudeShimTarget(text) {
  const script = text.replace(/\r\n/g, "\n").trimEnd();
  if (!script.startsWith(npmShimHead)) return;
  const body = script.slice(npmShimHead.length);
  const nativeTarget = /^"%dp0%\\((?:node_modules|\.\.)\\@anthropic-ai\\claude-code\\bin\\claude\.exe)" +%\*$/.exec(body)?.[1];
  if (nativeTarget) return { path: nativeTarget, node: false };
  if (!body.startsWith(npmNodePrelude)) return;
  const launch = body.slice(npmNodePrelude.length).trimStart();
  const nodeTarget = /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +"%dp0%\\((?:node_modules|\.\.)\\@anthropic-ai\\claude-code\\cli\.(?:js|mjs|cjs))" %\*$/.exec(launch)?.[1];
  if (nodeTarget) return { path: nodeTarget, node: true };
}

function npmClaudeInvocation(shim, args, env) {
  let target;
  try {
    if (statSync(shim).size > 4096) return;
    target = npmClaudeShimTarget(readFileSync(shim, "utf8"));
  } catch {
    return;
  }
  if (!target) return;
  const bin = dirname(shim);
  const entry = join(bin, target.path);
  if (!isFile(entry)) return;
  if (!target.node) return { file: entry, args, verbatim: false };
  const adjacent = join(bin, "node.exe");
  const file = isFile(adjacent) ? adjacent : resolveWindowsExecutable("node.exe", env) || process.execPath;
  return { file, args: [entry, ...args], verbatim: false };
}

function quoteCmdArg(value) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

export class UnsupportedCliInvocationError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsupportedCliInvocationError";
  }
}

export function cliInvocation(executable, args, { cwd = process.cwd(), env = process.env } = {}) {
  if (process.platform !== "win32" || !/\.(?:cmd|bat)$/i.test(executable))
    return { file: executable, args, verbatim: false };

  const npm = npmClaudeInvocation(executable, args, env);
  if (npm) return npm;
  if (/^[/\\]{2}/.test(cwd)) {
    throw new UnsupportedCliInvocationError("自定义批处理 CLI 不支持 UNC 工作目录，请使用 Claude Code 原生程序或 npm 安装。");
  }
  // cmd parses the command line and the wrapper can expand %* a second time.
  // Legacy wrappers remain usable with arguments that need no shell expansion.
  if ([executable, ...args].some((value) => /[%!&|<>^\r\n]/.test(value) || value.includes("\0"))) {
    throw new UnsupportedCliInvocationError("自定义批处理 CLI 无法安全传递此参数，请使用 Claude Code 原生程序或 npm 安装。");
  }

  const system = windowsEnvironmentValue(process.env, "SystemRoot");
  const configured = windowsEnvironmentValue(process.env, "ComSpec");
  const file = configured && win32.isAbsolute(configured) ? configured
    : system && win32.isAbsolute(system) ? win32.join(system, "System32", "cmd.exe") : undefined;
  if (!file) throw new UnsupportedCliInvocationError("找不到 Windows 命令处理器，请核对系统设置。");
  const line = '"' + [executable, ...args].map(quoteCmdArg).join(" ") + '"';
  return { file, args: ["/d", "/v:off", "/s", "/c", line], verbatim: true };
}
