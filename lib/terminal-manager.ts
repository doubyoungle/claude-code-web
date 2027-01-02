import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { readFile } from "fs/promises";
import { basename, win32 } from "node:path";
import { homedir } from "os";
import type { IPty } from "node-pty";
import { refusal } from "./errors";
import { samePath } from "./paths";
import { sliceUtf16 } from "./utf16.mjs";
import { sanitizeProjectCommandEnvironment } from "./project-command-env";
import { resolveWindowsExecutable, windowsEnvironmentValue } from "./claude-env.mjs";
import { windowsTerminalCwd } from "./terminal-cwd";
import { prepareZshPrompt } from "./terminal-zsh";

export type TerminalEvent =
  | { type: "output"; data: string; offset: number; reset?: boolean }
  | { type: "exit"; exitCode: number }
  | { type: "closed" };

type TerminalListener = (event: TerminalEvent) => void;

interface TerminalRecord {
  pty: IPty;
  guarded: boolean;
  powerShellIdleId?: string;
  zshPrompt?: ReturnType<typeof prepareZshPrompt>;
  cleanupProbe?: symbol;
  cwd: string;
  /** The directory that this shell opened, before aliases can be retargeted. */
  windowsCwd?: string;
  listeners: Set<TerminalListener>;
  /** The newest output, up to twice MAX_BACKLOG; a new stream replays the last MAX_BACKLOG of it. */
  backlog: string;
  offset: number;
  exited: boolean;
  exitCode: number | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  /**
   * For the debug panel: when `cleanupTimer` removes the shell; null while no cleanup is armed
   * (a stream is attached). A record created before a hot reload has none.
   */
  cleanupAt?: number | null;
}

declare global {
  var __claudeWebTerminals: Map<string, TerminalRecord> | undefined;
}

// ponytail: bounded replay; use terminal serialization if full-screen snapshots become necessary.
const MAX_BACKLOG = 128 * 1024;
export const TERMINAL_RECONNECT_MS = 120_000;

/**
 * Whether the shell is running a program in the foreground: a pty's foreground process group
 * (tpgid) is the shell's own at a prompt, and the command's while one runs. The shell's children
 * are no measure of that on Unix: a prompt theme may keep a helper running beside an idle prompt
 * (powerlevel10k's gitstatusd, zsh-async workers), and such a shell would never be closed. So a
 * background or stopped job does not count either. Linux has tpgid in /proc; macOS has `ps`.
 *
 * Windows has neither tpgid nor POSIX process groups. There a live child process of the shell
 * (other than the console host) means a command or dev server is still running; keep the shell.
 * For PowerShell, no children alone cannot distinguish a cmdlet from an idle prompt.
 */
type ForegroundState = boolean | undefined;

// PowerShell can run a whole pipeline without spawning a child. Signal only
// while the interactive host is reading the next top-level command. Keeping
// this out of the PTY means neither a custom prompt nor output like "PS >"
// can make a running command look idle. The kernel object dies with the shell.
// Set() must stay in the condition. As a standalone statement it overwrites
// the previous command's `$?` before PSReadLine or a custom reader can see it.
function powerShellStartup(id: string): string {
  return `& {
    if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { return }
    $ccwReadLine = $function:PSConsoleHostReadLine
    if (!$ccwReadLine) { $ccwReadLine = { $Host.UI.ReadLine() } }
    $ccwIdle = [Threading.EventWaitHandle]::new($false, 'ManualReset', 'Local\\ClaudeCodeWeb-${id}')
    $function:global:PSConsoleHostReadLine = {
      try {
        if ($NestedPromptLevel -or $ccwIdle.Set()) {
          & $ccwReadLine @args
        }
      } finally {
        [void]$ccwIdle.Reset()
      }
    }.GetNewClosure()
  }`;
}

export async function runsWindowsChildProcess(
  shellPid: number,
  run: (file: string, args: string[]) => Promise<string> = (file, args) => new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 4096 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  }),
  guarded = false,
  powerShellIdleId?: string,
): Promise<ForegroundState> {
  if (!Number.isSafeInteger(shellPid) || shellPid <= 0) return undefined;
  if (powerShellIdleId !== undefined && !/^[0-9a-f-]{36}$/.test(powerShellIdleId)) return undefined;
  const powershell =
    resolveWindowsExecutable("powershell.exe", process.env) ||
    `${process.env.SystemRoot || "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  const script =
    "function Get-Children([int]$parent) { $filter = 'ParentProcessId=' + $parent; " +
    "try { $children = Get-CimInstance Win32_Process -Filter $filter -ErrorAction Stop } " +
    "catch { try { $children = Get-WmiObject Win32_Process -Filter $filter -ErrorAction Stop } catch { exit 2 } }; " +
    "$children | Where-Object { $_.Name -notmatch '^(?:conhost|OpenConsole)\\.exe$' } }; " +
    " $commands = @(Get-Children " + shellPid + "); " +
    // With a desktop guard, the shell itself is not a foreground task.
    (guarded ? "if ($commands.Count -ne 1) { exit 2 }; $commands = @(Get-Children ($commands[0].ProcessId)); " : "") +
    "if ($commands) { [Console]::Out.Write('1'); exit 0 }; " +
    // A missing signal (e.g. a restricted host) is inconclusive, never idle.
    (powerShellIdleId
      ? "try { $idle = [Threading.EventWaitHandle]::OpenExisting('Local\\ClaudeCodeWeb-" + powerShellIdleId + "'); " +
        "if (!$idle.WaitOne(0)) { [Console]::Out.Write('1'); exit 0 } } catch { exit 2 }; "
      : "") +
    "[Console]::Out.Write('0')";
  try {
    const stdout = (await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", script])).trim();
    if (stdout === "1") return true;
    if (stdout === "0") return false;
  } catch {
    // Access denied, unavailable providers and timeouts are inconclusive.
  }
  return undefined;
}

async function runsForegroundProgram(shellPid: number, guarded = false, powerShellIdleId?: string): Promise<ForegroundState> {
  if (process.platform === "win32") return runsWindowsChildProcess(shellPid, undefined, guarded, powerShellIdleId);
  // A pty's shell leads its session, so its process group has its pid.
  const foreign = (tpgid: number) => tpgid > 0 && tpgid !== shellPid;
  try {
    // "pid (comm) state ppid pgrp session tty_nr tpgid …", and comm may hold spaces and brackets.
    const stat = await readFile(`/proc/${shellPid}/stat`, "utf8");
    return foreign(Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[5]));
  } catch {
    // Not Linux.
  }
  return new Promise((resolve) => {
    execFile(process.platform === "darwin" ? "/bin/ps" : "ps", ["-o", "tpgid=", "-p", String(shellPid)],
      { timeout: 5000 }, (error, stdout) => {
        const group = Number(stdout.trim());
        if (process.platform === "darwin" && (error || !Number.isSafeInteger(group) || group <= 0)) {
          resolve(undefined);
        } else resolve(!error && foreign(group));
      });
  });
}

/** Replaceable in tests. */
export const terminalChecks = { runsForegroundProgram };

function registry(): Map<string, TerminalRecord> {
  if (!globalThis.__claudeWebTerminals) {
    globalThis.__claudeWebTerminals = new Map();
    const shutdown = () => {
      for (const id of globalThis.__claudeWebTerminals!.keys()) killTerminal(id, true);
    };
    process.once("exit", shutdown);
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
  return globalThis.__claudeWebTerminals;
}

/**
 * A new terminal's environment: the server's own, without the host runtime
 * variables agent bash drops (ADR 0001: the PORT Next.js writes, NODE_ENV,
 * NEXT_*, the web login password), as a UTF-8 color terminal.
 */
export function shellEnvironment(
  processEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  const sanitized = sanitizeProjectCommandEnvironment(processEnv, platform);
  for (const [key, value] of Object.entries(sanitized)) {
    if (value !== undefined) env[key] = value;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  // Windows shells (Git Bash / MSYS2, cmd, PowerShell) otherwise inherit the
  // system ANSI codepage (e.g. GBK on zh-CN) and mangle non-ASCII filenames.
  if (!processEnv.LANG && !processEnv.LC_ALL && !processEnv.LC_CTYPE) env.LANG = "C.UTF-8";
  return env;
}

function resolveWindowsPowerShell(env: NodeJS.ProcessEnv = process.env): { shell: string } {
  // Store activation can place pwsh outside TerminalHost's job on Windows 10.
  // Search for an unpackaged pwsh first, then Windows PowerShell. Keep the
  // original PATH for commands inside the shell and for Claude itself.
  if (env.CLAUDE_WEB_DESKTOP === "1") {
    const PATH = (windowsEnvironmentValue(env, "PATH") ?? "").split(";")
      .filter((dir: string) => !/(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(dir.trim().replace(/^"|"$/g, "")))
      .join(";");
    env = { ...env, PATH };
  }
  for (const name of ["pwsh.exe", "powershell.exe"]) {
    const found = resolveWindowsExecutable(name, env);
    if (found) return { shell: found };
  }
  throw new Error("PowerShell was not found");
}

export function terminalShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  powerShell: () => { shell: string } = () => resolveWindowsPowerShell(env),
): { file: string; args: string[] } {
  if (platform !== "win32") return { file: env.SHELL || "/bin/sh", args: ["-l"] };
  try {
    return { file: powerShell().shell, args: [] };
  } catch {
    return { file: env.ComSpec ?? "cmd.exe", args: [] };
  }
}

function emit(record: TerminalRecord, event: TerminalEvent): void {
  for (const listener of record.listeners) listener(event);
}

function scheduleCleanup(id: string, record: TerminalRecord): void {
  if (record.cleanupTimer || record.listeners.size || registry().get(id) !== record) return;
  record.cleanupAt = Date.now() + TERMINAL_RECONNECT_MS;
  record.cleanupTimer = setTimeout(() => void expireTerminal(id, record), TERMINAL_RECONNECT_MS);
  record.cleanupTimer.unref?.();
}

/**
 * No stream for TERMINAL_RECONNECT_MS. A shell at its prompt is closed; one still running a
 * program in the foreground (a dev server, a build) is kept, and looked at again after the same time.
 */
export async function expireTerminal(id: string, record: TerminalRecord): Promise<void> {
  record.cleanupTimer = null;
  record.cleanupAt = null;
  const probe = Symbol();
  record.cleanupProbe = probe;
  let busy = !record.exited &&
    (await terminalChecks.runsForegroundProgram(record.pty.pid, record.guarded, record.powerShellIdleId)) !== false;
  // Both ps and the ZLE reply can race input, resubscription, or a newer lease.
  const superseded = () => record.cleanupProbe !== probe || record.listeners.size > 0 ||
    record.cleanupTimer !== null || registry().get(id) !== record;
  if (superseded()) return;
  if (!busy && !record.exited && record.zshPrompt) {
    busy = !(await record.zshPrompt.confirmIdle(record.pty.pid));
    if (superseded()) return;
  }
  if (busy) scheduleCleanup(id, record);
  else killTerminal(id);
}

function dimension(value: number, fallback: number): number {
  return Math.min(1000, Math.max(2, Number.isFinite(value) ? Math.floor(value) : fallback));
}

// node-pty 1.2.0-beta.15 does not dispose these on a natural Windows exit
// (microsoft/node-pty#965). The output socket has drained by onExit. Release
// only this PTY's JS resources; never signal a possibly recycled shell PID.
function disposeWindowsPty(pty: IPty): void {
  const { _agent } = pty as IPty & {
    _agent?: {
      inSocket?: { destroy(): void };
      _conoutSocketWorker?: { dispose(): void };
    };
  };
  _agent?.inSocket?.destroy();
  _agent?._conoutSocketWorker?.dispose();
}

export function createTerminal(cwd: string, cols: number, rows: number, id: string = randomUUID()): string {
  const existing = registry().get(id);
  if (existing) {
    if (!terminalCwdMatches(id, cwd)) throw refusal("Terminal belongs to a different workspace", 409);
    return id;
  }
  let spawn: typeof import("node-pty").spawn;
  try {
    // Load inside creation so native module failures reach the API's JSON error handler.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ({ spawn } = require("node-pty") as typeof import("node-pty"));
  } catch (error) {
    throw new Error(
      `Cannot load the node-pty native terminal module for ${process.platform}-${process.arch}. ` +
        "The binary may be missing or incompatible. In the Douby Desk installation directory " +
        "(the npx cache directory when using npx), run: npm rebuild node-pty --build-from-source --ignore-scripts=false --foreground-scripts. " +
        "On Debian/Ubuntu, install build tools first: sudo apt-get install -y python3 build-essential. " +
        `Then restart Douby Desk. Original error: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const guarded = process.platform === "win32" && process.env.CLAUDE_WEB_DESKTOP === "1";
  const shell = terminalShell();
  const command = guarded
    ? { file: win32.join(win32.dirname(process.execPath), "TerminalHost.exe"), args: [String(process.pid), shell.file] }
    : shell;
  let powerShellIdleId: string | undefined;
  if (process.platform === "win32" && /^(?:pwsh|powershell)\.exe$/i.test(win32.basename(shell.file))) {
    powerShellIdleId = randomUUID();
    if (!guarded) command.args.push("-NoExit", "-Command");
    command.args.push(powerShellStartup(powerShellIdleId));
  }
  const windowsCwd = windowsTerminalCwd(cwd);
  const env = shellEnvironment();
  const zshPrompt = process.platform === "darwin" && basename(shell.file) === "zsh"
    ? prepareZshPrompt(env) : undefined;
  let pty: IPty;
  try {
    pty = spawn(command.file, command.args, {
      name: "xterm-256color",
      cols: dimension(cols, 80),
      rows: dimension(rows, 24),
      cwd: windowsCwd || cwd || homedir(),
      env,
      // Only the bundled ConPTY releases its keep-alive reference when the
      // shell connects. The system backend can orphan conhost until Node exits.
      ...(process.platform === "win32" ? { useConptyDll: true } : {}),
    });
  } catch (error) {
    zshPrompt?.dispose();
    throw error;
  }
  const record: TerminalRecord = {
    pty,
    guarded,
    powerShellIdleId,
    zshPrompt,
    cwd,
    windowsCwd,
    listeners: new Set(),
    backlog: "",
    offset: 0,
    exited: false,
    exitCode: null,
    cleanupTimer: null,
    cleanupAt: null,
  };
  registry().set(id, record);
  // Includes creations whose response or initial SSE connection never arrives.
  scheduleCleanup(id, record);

  pty.onData((data) => {
    record.backlog += data;
    // Cut back once it has doubled, not on every chunk: each cut copies the whole replay.
    if (record.backlog.length > 2 * MAX_BACKLOG)
      record.backlog = sliceUtf16(record.backlog, record.backlog.length - MAX_BACKLOG);
    record.offset += data.length;
    emit(record, { type: "output", data, offset: record.offset });
  });
  pty.onExit(({ exitCode }) => {
    if (process.platform === "win32") disposeWindowsPty(pty);
    zshPrompt?.dispose();
    if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
    record.cleanupTimer = null;
    record.cleanupAt = null;
    record.exited = true;
    record.exitCode = exitCode;
    emit(record, { type: "exit", exitCode });
    scheduleCleanup(id, record);
  });
  return id;
}

export function hasTerminal(id: string): boolean {
  return registry().has(id);
}

export function getTerminalCwd(id: string): string | undefined {
  return registry().get(id)?.cwd;
}

export function terminalCwdMatches(id: string, cwd: string): boolean {
  const record = registry().get(id);
  if (!record) return false;
  // Windows realpath gives the actual case. Comparing it directly keeps
  // distinct directories on a case-sensitive NTFS subtree separate.
  const original = record.windowsCwd ?? windowsTerminalCwd(record.cwd);
  return original ? original === windowsTerminalCwd(cwd) : samePath(record.cwd, cwd);
}

/**
 * Counts for the debug panel. Reads the map as it is: `registry()` would create it and install
 * the process handlers, and nothing here touches a timer or a stream. A record from before a hot
 * reload has no `cleanupAt` and adds no deadline.
 */
export interface TerminalStats {
  count: number;
  listeners: number;
  detached: number;
  exited: number;
  nextCleanupAt: number | null;
}

export function getTerminalStats(now = Date.now()): TerminalStats {
  const stats: TerminalStats = { count: 0, listeners: 0, detached: 0, exited: 0, nextCleanupAt: null };
  const terminals = globalThis.__claudeWebTerminals;
  if (!(terminals instanceof Map)) return stats;
  for (const record of terminals.values()) {
    const listeners = record.listeners?.size ?? 0;
    stats.count += 1;
    stats.listeners += listeners;
    if (listeners === 0) stats.detached += 1;
    if (record.exited) stats.exited += 1;
    const cleanupAt = record.cleanupAt;
    if (typeof cleanupAt !== "number") continue;
    // A deadline already passed fires on the next turn of the loop.
    const due = Math.max(cleanupAt, now);
    if (stats.nextCleanupAt === null || due < stats.nextCleanupAt) stats.nextCleanupAt = due;
  }
  return stats;
}

export function subscribeTerminal(
  id: string,
  listener: TerminalListener,
  after?: number,
): {
  output: Extract<TerminalEvent, { type: "output" }>;
  exited: boolean;
  exitCode: number | null;
  unsubscribe: () => void;
} | null {
  const record = registry().get(id);
  if (!record) return null;
  record.listeners.add(listener);
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
  record.cleanupTimer = null;
  record.cleanupAt = null;
  const backlog = sliceUtf16(record.backlog, record.backlog.length - MAX_BACKLOG);
  const start = record.offset - backlog.length;
  const reset = after === undefined || after < start || after > record.offset;
  return {
    output: {
      type: "output",
      data: reset ? backlog : sliceUtf16(backlog, after - start),
      offset: record.offset,
      reset,
    },
    exited: record.exited,
    exitCode: record.exitCode,
    unsubscribe: () => {
      record.listeners.delete(listener);
      scheduleCleanup(id, record);
    },
  };
}

export function writeTerminal(id: string, data: string): boolean {
  const record = registry().get(id);
  if (!record || record.exited) return false;
  record.zshPrompt?.beforeInput(record.pty.pid, data);
  record.pty.write(data);
  // Invalidate an in-flight idle observation if input raced the last SSE close.
  if ((record.powerShellIdleId || record.zshPrompt) && data && !record.listeners.size) {
    if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
    record.cleanupTimer = null;
    scheduleCleanup(id, record);
  }
  return true;
}

export function resizeTerminal(id: string, cols: number, rows: number): boolean {
  const record = registry().get(id);
  if (!record || record.exited) return false;
  record.pty.resize(dimension(cols, 80), dimension(rows, 24));
  return true;
}

export function killTerminal(id: string, force = false): boolean {
  const record = registry().get(id);
  if (!record) return false;
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
  record.cleanupAt = null;
  registry().delete(id);
  record.zshPrompt?.dispose();
  if (!record.exited) {
    // node-pty on Windows throws for any signal, possibly later in a deferred
    // callback, and its plain kill() already ends the console's processes.
    if (process.platform === "win32") {
      record.pty.kill();
    } else {
      record.pty.kill(force ? "SIGKILL" : undefined);
    }
    // A shell may trap SIGHUP; explicit close and lease expiry must still finish.
    if (!force && process.platform !== "win32") {
      record.cleanupTimer = setTimeout(() => {
        if (!record.exited) record.pty.kill("SIGKILL");
      }, 2000);
      record.cleanupTimer.unref?.();
    }
  }
  emit(record, { type: "closed" });
  record.listeners.clear();
  return true;
}
