// Compile and test the launcher with a disposable server and profile.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

assert.equal(process.platform, "win32");
const system = process.env.SystemRoot ?? "C:\\Windows";
const compiler = ["Framework64", "Framework"].map(arch =>
  join(system, "Microsoft.NET", arch, "v4.0.30319", "csc.exe")).find(existsSync);
assert.ok(compiler, "Missing C# compiler");
const taskkill = join(system, "System32", "taskkill.exe");
const root = mkdtempSync(join(tmpdir(), "claude-launcher-check-"));
const profile = join(root, "profile");
const runtime = join(root, "payload", "runtime");
const nodeDir = join(root, "payload", "node");
const logs = join(profile, "Claude Code Web", "Logs", "server.log");
const exe = join(root, "Claude Code Web.exe");
const loginCheck = join(root, "Login Item Check.exe");
const loginWrite = join(root, "login-write");
const origin = "http://127.0.0.1:30142";
const launchers = new Set();
const fixturePids = new Set();
let foreign;

function start() {
  const child = spawn(exe, ["--login"], {
    windowsHide: true,
    stdio: "ignore",
    env: { ...process.env, LOCALAPPDATA: profile, CLAUDE_CONFIG_DIR: join(profile, ".claude") },
  });
  launchers.add(child);
  return child;
}
async function until(fn, reason, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(150);
  }
  throw Error(reason);
}
function read(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}
function kill(pid) {
  execFileSync(taskkill, ["/PID", String(pid), "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 });
}
async function request() {
  try {
    return await (await fetch(origin, { signal: AbortSignal.timeout(750) })).text();
  } catch {
    return "";
  }
}
async function bindForeign() {
  foreign = createServer((_req, res) => res.end("foreign"));
  foreign.listen(30142, "127.0.0.1");
  await once(foreign, "listening");
}
async function releaseForeign() {
  if (!foreign?.listening) return;
  const closed = once(foreign, "close");
  foreign.close();
  foreign.closeAllConnections();
  await closed;
  foreign = undefined;
}
function exited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}
const record = join(runtime, "pids.json");
const go = join(runtime, "listen");
try {
  mkdirSync(runtime, { recursive: true });
  mkdirSync(nodeDir, { recursive: true });
  copyFileSync(process.execPath, join(nodeDir, "node.exe"));
  // A temporary LOCALAPPDATA does not isolate HKCU. Bind both entry points
  // to an in-memory Run key pre-populated with another installation.
  const compileArgs = [
    "/nologo", "/platform:anycpu", "/define:LOGIN_ITEM_TEST",
    "/r:System.dll", "/r:System.Core.dll", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
    fileURLToPath(new URL("./launcher/Program.cs", import.meta.url)),
    fileURLToPath(new URL("./launcher/ProcessJob.cs", import.meta.url)),
    fileURLToPath(new URL("./verify-login.cs", import.meta.url)),
  ];
  const compileOptions = { cwd: dirname(compiler), stdio: "inherit", timeout: 30000, windowsHide: true };
  execFileSync(compiler, ["/target:exe", "/main:ClaudeCodeWeb.LoginRegistryStub", "/out:" + loginCheck, ...compileArgs], compileOptions);
  execFileSync(loginCheck, [], { cwd: root, stdio: "inherit", timeout: 10000, windowsHide: true });
  execFileSync(compiler, ["/target:winexe", "/main:ClaudeCodeWeb.Program", "/out:" + exe, ...compileArgs], compileOptions);
  writeFileSync(join(runtime, "server.js"), `
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const http = require("node:http");
const child = spawn(process.execPath, ["child.js"], {stdio:"ignore", windowsHide:true});
const wait = setInterval(() => {
  if (!fs.existsSync("descendant")) return;
  const descendant = Number(fs.readFileSync("descendant","utf8"));
  if (!descendant) return;
  fs.writeFileSync("pids.json", JSON.stringify([process.pid, child.pid, descendant]));
  if (fs.existsSync("listen")) {
    clearInterval(wait);
    http.createServer((_req,res) => res.end("fixture")).listen(30142,"127.0.0.1");
  }
}, 85);
`);
  writeFileSync(join(runtime, "child.js"), `
const pid = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"],
  {stdio:"ignore",windowsHide:true}).pid;
require("node:fs").writeFileSync("descendant",String(pid));
setInterval(()=>{},1000);
`);
  await bindForeign();
  const refused = start();
  await until(() => exited(refused), "Launcher did not refuse the occupied port");
  assert.equal(await request(), "foreign");
  assert.equal(existsSync(record), false, "Launcher began a server while the port was occupied");
  await releaseForeign();

  const run = start();
  const pids = await until(() => {
    try { return JSON.parse(read(record)); } catch { return undefined; }
  }, "Server did not start its test descendants");
  for (const pid of pids) fixturePids.add(pid);
  assert.equal(new Set(pids).size, 3);
  for (const pid of pids) assert.ok(alive(pid), "Fixture process did not start");
  await bindForeign();
  assert.equal(await request(), "foreign");
  await sleep(1400);
  assert.doesNotMatch(read(logs), /Verified listener PID/, "Foreign HTTP 200 marked the server ready");
  await releaseForeign();
  writeFileSync(go, "1");
  await until(() => read(logs).includes("Verified listener PID " + pids[0]), "Launcher did not verify its own listener");
  assert.equal(await request(), "fixture");

  const duplicate = start();
  await until(() => exited(duplicate), "Second launcher did not exit");
  assert.equal(await request(), "fixture");

  kill(run.pid);
  await until(() => exited(run), "Launcher did not exit after force termination");
  await until(() => pids.every(pid => !alive(pid)), "Server or a descendant outlived the launcher");
  await until(async () => (await request()) === "", "Service kept the port open");

  rmSync(record);
  rmSync(join(runtime, "descendant"));
  const restarted = start();
  const restartedPids = await until(() => {
    try { return JSON.parse(read(record)); } catch { return undefined; }
  }, "Restart did not create its own process tree");
  for (const pid of restartedPids) fixturePids.add(pid);
  await until(() => read(logs).includes("Verified listener PID " + restartedPids[0]), "Restart did not verify its listener");
  assert.equal(await request(), "fixture");
  kill(restartedPids[0]);
  await until(() => restartedPids.every(pid => !alive(pid)), "Descendants survived an unexpected server exit");
  assert.equal(exited(restarted), false, "Tray should stay open after a server crash");
  assert.equal(existsSync(loginWrite), false, "Launcher attempted to change a login item without a menu click");
  console.log("Windows login item checks passed with an in-memory registry.");
  console.log("Windows tray source compiled. Port contention, listener ownership, single instance, child cleanup and restart passed.");
} finally {
  await releaseForeign();
  for (const child of launchers) if (child.pid && !exited(child)) {
    try { kill(child.pid); } catch { /* Exited during cleanup. */ }
  }
  for (const pid of fixturePids) if (alive(pid)) {
    try { kill(pid); } catch { /* Exited during cleanup. */ }
  }
  // taskkill can return before the tray's executable has been released.
  // Let libuv observe process exits before removing the fixture on Windows.
  await until(() => [...launchers].every(child => !child.pid || exited(child)), "Fixture tray still running");
  await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 });
}
