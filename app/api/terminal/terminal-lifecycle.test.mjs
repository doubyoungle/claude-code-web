import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createJiti } from "jiti";
import { terminalHosts } from "../../../packaging/windows/console-hosts.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const manager = await jiti.import("../../../lib/terminal-manager.ts");
const { expireTerminal, terminalChecks, TERMINAL_RECONNECT_MS } = manager;

function fakeRecord(pid) {
  const record = {
    pty: { pid, kill: () => record.killed++ },
    cwd: process.cwd(),
    listeners: new Set(),
    backlog: "",
    offset: 0,
    exited: false,
    exitCode: null,
    cleanupTimer: null,
    cleanupAt: null,
    killed: 0,
  };
  return record;
}

test("a detached terminal with a live child is kept and rearmed; an idle one closes", async (t) => {
  const oldMap = globalThis.__claudeWebTerminals;
  const oldCheck = terminalChecks.runsForegroundProgram;
  const map = (globalThis.__claudeWebTerminals = new Map());
  let busy = true;
  const checked = [];
  terminalChecks.runsForegroundProgram = async (pid) => {
    checked.push(pid);
    return busy;
  };
  const id = "1".repeat(32);
  const record = fakeRecord(4242);
  map.set(id, record);
  t.after(() => {
    clearTimeout(record.cleanupTimer);
    for (const item of map.values()) clearTimeout(item.cleanupTimer);
    terminalChecks.runsForegroundProgram = oldCheck;
    globalThis.__claudeWebTerminals = oldMap;
  });

  await expireTerminal(id, record);
  assert.deepEqual(checked, [4242]);
  assert.equal(map.has(id), true);
  assert.equal(record.killed, 0);
  assert.ok(record.cleanupTimer);
  assert.ok(record.cleanupAt >= Date.now() + TERMINAL_RECONNECT_MS - 1000);

  clearTimeout(record.cleanupTimer);
  busy = undefined;
  await expireTerminal(id, record);
  assert.equal(record.killed, 0);
  assert.ok(record.cleanupTimer, "an inconclusive probe defers cleanup");

  clearTimeout(record.cleanupTimer);
  record.cleanupTimer = null;
  record.cleanupAt = null;
  busy = false;
  await expireTerminal(id, record);
  assert.equal(record.killed, 1);
  assert.equal(map.has(id), false);
});

test("detached PowerShell input invalidates an idle result obtained before the command", async (t) => {
  const previous = globalThis.__claudeWebTerminals;
  const id = randomUUID();
  const record = fakeRecord(4242);
  record.guarded = true;
  record.powerShellIdleId = randomUUID();
  record.pty.write = t.mock.fn();
  globalThis.__claudeWebTerminals = new Map([[id, record]]);
  t.after(() => {
    clearTimeout(record.cleanupTimer);
    globalThis.__claudeWebTerminals = previous;
  });
  const probe = t.mock.method(terminalChecks, "runsForegroundProgram", async () => false);
  const expiring = expireTerminal(id, record);
  assert.equal(manager.writeTerminal(id, "Start-Sleep 150\r"), true);
  await expiring;
  assert.deepEqual(probe.mock.calls[0].arguments, [4242, true, record.powerShellIdleId]);
  assert.equal(record.killed, 0);
  assert.ok(record.cleanupTimer);
  assert.equal(TERMINAL_RECONNECT_MS, 120_000);
});

test("a newer zsh expiry supersedes a delayed idle result even after the next timer fires", async (t) => {
  const previous = globalThis.__claudeWebTerminals;
  const id = randomUUID(), record = fakeRecord(4242);
  record.zshPrompt = { confirmIdle: async () => true, beforeInput: t.mock.fn(), dispose: t.mock.fn() };
  record.pty.write = t.mock.fn();
  globalThis.__claudeWebTerminals = new Map([[id, record]]);
  t.after(() => {
    clearTimeout(record.cleanupTimer);
    globalThis.__claudeWebTerminals = previous;
  });
  const checks = [];
  t.mock.method(terminalChecks, "runsForegroundProgram", () => new Promise((resolve) => checks.push(resolve)));
  const first = expireTerminal(id, record);
  manager.writeTerminal(id, "read -t 150 reply\r");
  assert.ok(record.cleanupTimer);
  clearTimeout(record.cleanupTimer);
  const second = expireTerminal(id, record);
  checks[0](false);
  await first;
  assert.equal(record.killed, 0);
  checks[1](true);
  await second;
  assert.ok(record.cleanupTimer);
  assert.equal(record.killed, 0);
});

test("a ZLE reply cannot close a renewed, resubscribed or replaced terminal", async (t) => {
  const previous = globalThis.__claudeWebTerminals;
  const map = (globalThis.__claudeWebTerminals = new Map());
  t.after(() => { globalThis.__claudeWebTerminals = previous; });
  t.mock.method(terminalChecks, "runsForegroundProgram", async () => false);
  for (const action of ["input", "reconnect", "replace"]) {
    const id = randomUUID(), record = fakeRecord(4242);
    const start = Promise.withResolvers(), reply = Promise.withResolvers();
    record.zshPrompt = {
      confirmIdle() { start.resolve(); return reply.promise; },
      beforeInput: t.mock.fn(), dispose: t.mock.fn(),
    };
    record.pty.write = t.mock.fn();
    map.set(id, record);
    const expiring = expireTerminal(id, record);
    await start.promise;
    if (action === "input") manager.writeTerminal(id, "\x18\x07");
    if (action === "reconnect") manager.subscribeTerminal(id, () => {});
    if (action === "replace") map.set(id, fakeRecord(4243));
    reply.resolve(true);
    await expiring;
    clearTimeout(record.cleanupTimer);
    assert.equal(record.killed, 0, action);
    assert.equal(map.get(id)?.killed, 0, action);
  }
});

test("Windows process probe distinguishes a confirmed idle shell from a failure", async () => {
  const { runsWindowsChildProcess } = manager;
  assert.equal(await runsWindowsChildProcess(4242, async (_file, args) => {
    const script = args.at(-1);
    assert.match(script, /Get-Children 4242/);
    assert.match(script, /Get-CimInstance.*-ErrorAction Stop/);
    assert.match(script, /Get-WmiObject.*-ErrorAction Stop/);
    return "1\r\n";
  }), true);
  assert.equal(await runsWindowsChildProcess(4242, async (_file, args) => {
    assert.match(args.at(-1), /Count -ne 1/);
    assert.ok(args.at(-1).includes("Get-Children ($commands[0].ProcessId)"));
    return "0";
  }, true), false);
  assert.equal(await runsWindowsChildProcess(4242, async () => "0\r\n"), false);
  assert.equal(await runsWindowsChildProcess(4242, async () => ""), undefined);
  assert.equal(await runsWindowsChildProcess(4242, async () => { throw Error("query timed out"); }), undefined);
  const idleId = randomUUID();
  assert.equal(await runsWindowsChildProcess(4242, async (_file, args) => {
    const script = args.at(-1);
    assert.ok(script.includes("Local\\ClaudeCodeWeb-" + idleId));
    assert.match(script, /if \(\$commands\).*OpenExisting.*WaitOne\(0\).*catch \{ exit 2 \}/);
    return "1";
  }, true, idleId), true);
  assert.equal(await runsWindowsChildProcess(4242, async () => "0", true, "bad'id"), undefined);
});

async function powerShellFixture(t, beforeStartup = "") {
  const home = await mkdtemp(join(tmpdir(), "ccw-ps-idle-"));
  let id;
  t.after(async () => {
    // Even when an assertion fails, release the shell's cwd before removing it.
    if (id) manager.killTerminal(id);
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  });
  const pty = createRequire(import.meta.url)("node-pty");
  const start = pty.spawn;
  // Exercise the production startup and expiry paths without loading a developer's profile.
  t.mock.method(pty, "spawn", (file, args, options) => {
    assert.match(file, /(?:powershell|pwsh)\.exe$/i);
    if (beforeStartup) {
      assert.equal(args.at(-2), "-Command");
      args = [...args.slice(0, -1), beforeStartup + "\n" + args.at(-1)];
    }
    return start(file, ["-NoProfile", ...args], {
      ...options,
      env: { ...options.env, USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home },
    });
  });
  id = manager.createTerminal(home, 160, 30);
  const record = globalThis.__claudeWebTerminals.get(id);
  const subscribe = () => manager.subscribeTerminal(id, (event) => {
    if (event.type === "output" && event.data.includes("\x1b[6n")) manager.writeTerminal(id, "\x1b[1;1R");
  });
  async function waitFor(pattern, from = 0) {
    const deadline = Date.now() + 15000;
    while (!pattern.test(record.backlog.slice(from))) {
      assert.ok(!record.exited && Date.now() < deadline, "Expected " + pattern);
      await pause(50);
    }
    return record.backlog.slice(from);
  }
  return { id, record, subscribe, waitFor };
}

test("PowerShell exit drains the tail, preserves replay and releases the console while Node stays alive", {
  skip: process.platform !== "win32",
  timeout: 60000,
}, async (t) => {
  const resources = () => process.getActiveResourcesInfo().filter((name) => name === "MessagePort" || name === "PipeWrap").length;
  const before = resources();
  const { id, record, subscribe, waitFor } = await powerShellFixture(t);
  const stream = subscribe();
  await waitFor(/>(?: |\x1b\[1C)/);
  const pid = record.pty.pid;
  const hosts = terminalHosts(process.pid);
  assert.equal(hosts.length, 1, "Expected one live pseudoconsole");
  stream.unsubscribe();
  const offset = record.offset;
  assert.ok(manager.writeTerminal(id, "Write-Output ('LAST-'+$PID); exit 23\r"));
  const deadline = Date.now() + 15000;
  while (!record.exited && Date.now() < deadline) await pause(50);
  const replay = manager.subscribeTerminal(id, () => {}, offset);
  assert.equal(replay.exited, true);
  assert.equal(replay.exitCode, 23);
  assert.ok(replay.output.data.includes("LAST-" + pid));
  replay.unsubscribe();
  assert.equal(manager.killTerminal(id), true);
  assert.equal(manager.killTerminal(id), false);
  // node-pty drains its output worker on a timer.
  while (resources() > before && Date.now() < deadline) await pause(100);
  assert.deepEqual(terminalHosts(process.pid), []);
  assert.ok(resources() <= before, "ConPTY worker or pipe still active");
});

test("a PowerShell cmdlet with no child survives expiry, then Ctrl+C makes the shell reclaimable", {
  skip: process.platform !== "win32",
  timeout: 60000,
}, async (t) => {
  const { id, record, subscribe, waitFor } = await powerShellFixture(t);
  async function expire() {
    clearTimeout(record.cleanupTimer);
    await expireTerminal(id, record);
  }
  const first = subscribe();
  // ConPTY may encode the trailing space as a one-column cursor advance.
  await waitFor(/>(?: |\x1b\[1C)/);
  await pause(250);
  manager.writeTerminal(id, "function prompt { 'PROMPT-'+$PID+' ' }; Write-Output ('RUNNING-'+$PID); Start-Sleep 90\r");
  await waitFor(/RUNNING-\d+/);
  first.unsubscribe();
  const pid = record.pty.pid;
  assert.equal(await manager.runsWindowsChildProcess(pid, undefined, false, randomUUID()), undefined);
  await expire();
  assert.ok(manager.hasTerminal(id) && record.cleanupTimer);
  const again = subscribe();
  manager.writeTerminal(id, "\x03");
  await waitFor(new RegExp("PROMPT-" + pid));
  manager.writeTerminal(id, "Write-Output ('AFTER-'+$PID)\r");
  await waitFor(new RegExp("AFTER-" + pid + "[\\s\\S]*PROMPT-" + pid));
  again.unsubscribe();
  await expire();
  assert.equal(manager.hasTerminal(id), false);
});

test("PowerShell preserves command status for the prompt, the original reader and the next command", {
  skip: process.platform !== "win32",
  timeout: 60000,
}, async (t) => {
  // Install a profile-like reader before the production startup script wraps it.
  // Capture $? as its very first statement, just as PSReadLine does.
  const { id, record, subscribe, waitFor } = await powerShellFixture(t, `
    function global:prompt { 'PROMPT-' + $PID + '-' + $? + ' ' }
    function global:PSConsoleHostReadLine {
      $global:readStatus = $?
      $global:readExit = $LASTEXITCODE
      $Host.UI.ReadLine()
    }
  `);
  subscribe();
  await waitFor(/PROMPT-\d+-(True|False)/);
  const pid = record.pty.pid;
  const prompt = new RegExp("PROMPT-" + pid + "-(True|False)");
  async function run(line) {
    const from = record.backlog.length;
    assert.ok(manager.writeTerminal(id, line + "\r"));
    return waitFor(prompt, from);
  }
  for (const [command, status, code] of [
    ["cmd.exe /d /c exit 0", "True", 0],
    ["Write-Error 'expected' -ErrorAction SilentlyContinue", "False", 0],
    ["cmd.exe /d /c exit 7", "False", 7],
  ]) {
    assert.match(await run(command), new RegExp("PROMPT-" + pid + "-" + status));
    const result = await run('Write-Output "CHECK-$PID-$readStatus-$?-$readExit-$LASTEXITCODE"');
    assert.match(result, new RegExp("CHECK-" + [pid, status, status, code, code].join("-")));
  }
});

test(
  "Windows terminal busy check finds a live child process and ignores an idle process",
  { skip: process.platform !== "win32" },
  async (t) => {
    // A cold CIM provider may time out under parallel CI load. Like the
    // reaper, retry only an inconclusive observation, never a wrong result.
    async function observe(pid, guarded = false) {
      const first = await terminalChecks.runsForegroundProgram(pid, guarded);
      return first ?? terminalChecks.runsForegroundProgram(pid, guarded);
    }
    const children = [];
    t.after(() => {
      for (const child of children) {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
        try {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        } catch {
          // Already exited.
        }
      }
    });
    // Forward stdout through each parent so only the innermost process can
    // signal readiness. Windows may take seconds to start a grandchild.
    async function startTree(role) {
      const child = spawn(process.execPath, ["scripts/windows-terminal-process-fixture.mjs", role], {
        stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      });
      children.push(child);
      await new Promise((resolve, reject) => {
        let output = "";
        child.stdout.on("data", (chunk) => {
          output += chunk;
          if (output.includes("ready")) resolve();
        });
        child.once("error", reject);
        child.once("exit", () => reject(new Error("Process tree exited before readiness")));
      });
      return child;
    }
    const busy = await startTree("shell");
    assert.equal(await observe(busy.pid), true);

    assert.equal(await observe(busy.pid, true), false, "idle shell under a guard");
    const guard = await startTree("guard");
    assert.equal(await observe(guard.pid, true), true, "task under a guarded shell");

    const idle = await startTree("leaf");
    assert.equal(await observe(idle.pid), false);
  },
);
