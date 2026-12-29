import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cliProcess } from "../../../lib/claude-probe.mjs";
import { spawnClaudeCodeProcess } from "../../../lib/claude-spawn.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function waitForPid(file, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const value = Number(readFileSync(file, "utf8").trim());
      if (Number.isInteger(value) && value > 0) return value;
    }
    await sleep(25);
  }
  throw new Error("grandchild pid file was not written");
}

async function waitUntilDead(pid, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!alive(pid)) return;
    await sleep(50);
  }
  throw new Error(`grandchild ${pid} is still alive`);
}

function forceKill(pid) {
  if (!pid || !alive(pid)) return;
  try {
    if (process.platform === "win32")
      execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGKILL");
  } catch {}
}

test("a CLI deadline releases inherited POSIX stdout after its launcher exits", {
  skip: process.platform === "win32",
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "claude-orphan-pipe-"));
  const pidFile = join(dir, "child.pid");
  t.after(() => {
    if (existsSync(pidFile)) forceKill(Number(readFileSync(pidFile, "utf8")));
    rmSync(dir, { recursive: true, force: true });
  });
  const launcher = join(dir, "launcher.cjs");
  writeFileSync(launcher, `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 12000)"], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    fs.writeFileSync(process.argv[2], String(child.pid));
    child.unref();
  `);
  const result = await cliProcess(process.execPath, [launcher, pidFile], {
    cwd: dir,
    env: process.env,
    timeout: 1500,
  });
  assert.ok(existsSync(pidFile));
  assert.equal(result.status, "timeout");
  assert.ok(result.elapsedMs < 8000, `deadline settled after ${result.elapsedMs} ms`);
});

test("an already-aborted SDK spawn does not start a process", () => {
  assert.throws(() => spawnClaudeCodeProcess({
    command: process.execPath,
    args: ["-e", "process.exit(0)"],
    env: process.env,
    signal: AbortSignal.abort(),
  }), { name: "AbortError" });
});

test("Windows .cmd CLI timeout and abort terminate the real grandchild process", {
  skip: process.platform !== "win32",
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "claude-cmd-tree-"));
  const grand = join(dir, "grand.cjs");
  const cmd = join(dir, "fixture.cmd");
  writeFileSync(
    grand,
    `const fs = require("node:fs");\n` +
      `fs.writeFileSync(process.argv[2], String(process.pid));\n` +
      `setInterval(() => {}, 1000);\n`,
  );
  writeFileSync(cmd, `@echo off\r\nnode "${grand}" %*\r\n`);
  const pids = [];
  t.after(() => {
    for (const file of ["timeout.pid", "abort.pid", "kill.pid", "overflow.pid"]) {
      const pidFile = join(dir, file);
      if (existsSync(pidFile)) pids.push(Number(readFileSync(pidFile, "utf8")));
    }
    for (const pid of pids) forceKill(pid);
    rmSync(dir, { recursive: true, force: true });
  });

  const timeoutPidFile = join(dir, "timeout.pid");
  const timedOut = await cliProcess(cmd, [timeoutPidFile], {
    cwd: dir,
    env: process.env,
    timeout: 900,
    maxBuffer: 1024 * 1024,
  });
  assert.equal(timedOut.status, "timeout");
  const timeoutPid = await waitForPid(timeoutPidFile);
  pids.push(timeoutPid);
  await waitUntilDead(timeoutPid);

  const abortPidFile = join(dir, "abort.pid");
  const abort = new AbortController();
  const child = spawnClaudeCodeProcess({
    command: cmd,
    args: [abortPidFile],
    cwd: dir,
    env: process.env,
    signal: abort.signal,
  });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  const abortPid = await waitForPid(abortPidFile);
  pids.push(abortPid);
  assert.equal(alive(abortPid), true);
  abort.abort();
  const [exit] = await Promise.all([exited, waitUntilDead(abortPid)]);
  assert.ok(exit.code !== null || exit.signal !== null);

  const killPidFile = join(dir, "kill.pid");
  const second = spawnClaudeCodeProcess({
    command: cmd,
    args: [killPidFile],
    cwd: dir,
    env: process.env,
    signal: new AbortController().signal,
  });
  const exitedAgain = new Promise((resolve) =>
    second.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const killPid = await waitForPid(killPidFile);
  pids.push(killPid);
  assert.equal(alive(killPid), true);
  second.kill("SIGTERM");
  const [exitAgain] = await Promise.all([exitedAgain, waitUntilDead(killPid)]);
  assert.ok(exitAgain.code !== null || exitAgain.signal !== null);

  const overflowPidFile = join(dir, "overflow.pid");
  writeFileSync(grand,
    "require('node:fs').writeFileSync(process.argv[2], String(process.pid));\n" +
    "process.stdout.write('x'.repeat(65536));\n" +
    "setInterval(() => {}, 1000);\n",
  );
  const overflow = await cliProcess(cmd, [overflowPidFile], {
    cwd: dir,
    env: process.env,
    timeout: 5000,
    maxBuffer: 1024,
  });
  assert.equal(overflow.status, "failure");
  await waitUntilDead(await waitForPid(overflowPidFile));
});
