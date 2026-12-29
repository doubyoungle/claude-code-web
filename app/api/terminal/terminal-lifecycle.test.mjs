import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createJiti } from "jiti";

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
        try {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        } catch {
          // Already exited.
        }
      }
    });
    const busy = spawn(
      process.execPath,
      [
        "-e",
        'const {spawn}=require("child_process"); spawn(process.execPath,["-e","setTimeout(()=>{},30000)"],{stdio:"ignore"}); console.log("ready"); setTimeout(()=>{},30000);',
      ],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    children.push(busy);
    await new Promise((resolve, reject) => {
      let output = "";
      busy.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("ready")) resolve();
      });
      busy.once("exit", () => reject(new Error("busy fixture exited")));
    });
    assert.equal(await observe(busy.pid), true);

    assert.equal(await observe(busy.pid, true), false, "idle shell under a guard");
    const guard = spawn(process.execPath, ["-e",
      'require("child_process").spawn(process.execPath,["-e",process.argv[1]],{stdio:"ignore"});',
      'require("child_process").spawn(process.execPath,["-e","setTimeout(()=>{},30000)"],{stdio:"ignore"});',
    ], { stdio: "ignore", windowsHide: true });
    children.push(guard);
    await pause(500);
    assert.equal(await observe(guard.pid, true), true, "task under a guarded shell");

    const idle = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    children.push(idle);
    await pause(100);
    assert.equal(await observe(idle.pid), false);
  },
);
