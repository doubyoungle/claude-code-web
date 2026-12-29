// Run explicitly against an isolated Windows desktop build on 30142. Uses the real
// two-minute lease. No mocked timers, browser visibility changes or model requests.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

assert.equal(process.platform, "win32", "Requires a running Windows desktop build");
// The standalone check keeps its original five groups. The staged CI run also
// owns the launcher and can wait through a second lease in the same process.
const longTest = process.env.CCW_WINDOWS_LONG_TEST;
if (longTest) assert.match(longTest, /^(5\.1|7)$/);
const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "ccw-detach-")));
const results = join(cwd, "results.log");
const api = "http://127.0.0.1:30142/api";
const names = ["idle", "external", "builtin", "loop", "subscribed"];
if (longTest) names.push("renewal", "write", "pulse", "reconnect");
const terminals = names.map((name) => ({
  name, id: randomBytes(16).toString("hex"),
}));
const [idle, external, , , control, renewal, write, pulse, reconnect] = terminals;
const detached = terminals.filter((t) => t !== control);
const tasks = terminals.slice(1, 5);
const initialTasks = longTest ? [...tasks, renewal] : tasks;
const secondExpiry = [renewal, write, pulse];

function log(event, data) {
  const line = [new Date().toISOString(), event, JSON.stringify(data)].join(" ");
  console.log(line);
  if (event !== "passed") appendFileSync(results, line + "\n");
}

function marker(name) {
  try {
    return Number(readFileSync(join(cwd, name + ".txt"), "ascii").trim());
  } catch (error) {
    // A marker may not yet exist or may still be open by Set-Content.
    if (error.code === "ENOENT" || error.code === "EBUSY") return 0;
    throw error;
  }
}

async function until(check, description) {
  const deadline = performance.now() + 15000;
  while (!(await check())) {
    assert.ok(performance.now() < deadline, "Timed out waiting for " + description);
    await delay(100);
  }
}

// Wait for every pending reconnect before finally closes the sockets, even
// when an unrelated snapshot or input fails while a reconnect is in flight.
async function together(operations) {
  const results = await Promise.allSettled(operations);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

async function post(path, body) {
  const response = await fetch(api + path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

const send = (t, data) => post("/terminal/" + t.id, { type: "input", data });
async function status(t, method = "GET") {
  const response = await fetch(api + "/terminal/" + t.id + "?" + new URLSearchParams({ cwd }), {
    method, signal: AbortSignal.timeout(8000),
  });
  await response.json();
  return response.status;
}

// A dedicated socket per listener lets us detach terminals without touching
// the control. Reset output on reconnect to prove that the server replayed it.
async function listen(t, replay = false) {
  const response = await new Promise((resolve, reject) => {
    const req = get(api + "/terminal/events?t=" + t.id, { agent: false }, resolve);
    req.setTimeout(60000, () => req.destroy(new Error("SSE timeout"))).on("error", reject);
  });
  t.response = response;
  t.socket = response.socket;
  assert.equal(response.statusCode, 200);
  log(replay ? "replay" : "subscribe", { name: t.name, port: t.socket.localPort });
  t.output = "";
  let pending = "";
  response.setEncoding("utf8");
  response.on("data", (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const frame = JSON.parse(line.slice(6));
      if (frame.id !== t.id) t.error = "wrong terminal";
      else if (frame.type === "missing" && replay) t.missing = true;
      else if (frame.type !== "output") t.error = frame.type;
      else {
        const chunk = t.output.slice(-3) + frame.data;
        t.output += frame.data;
        // ConPTY may query the cursor position during startup.
        if (!replay && chunk.includes("\x1b[6n")) send(t, "\x1b[1;1R").catch(() => { t.error = "cursor"; });
      }
    }
  });
}

async function disconnect(t) {
  assert.ok(!t.socket.destroyed && !t.error);
  const closed = new Promise((resolve) => t.socket.once("close", resolve));
  t.response.destroy();
  await closed;
}

const exec = promisify(execFile);
async function queryWindows(command) {
  const shell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await exec(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
    windowsHide: true, encoding: "utf8", timeout: 10000,
  });
  return stdout;
}

async function verifySockets(connected) {
  const ports = await queryWindows("[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpConnections() | " +
    "Where-Object { $_.LocalEndPoint.Port -eq 30142 -and $_.State -eq 'Established' } | ForEach-Object { $_.RemoteEndPoint.Port }");
  const established = new Set(ports.trim().split(/\s+/).map(Number));
  const attached = terminals.filter((t) => established.has(t.port));
  log("established", attached.map((t) => [t.name, t.port]));
  assert.deepEqual(attached.map((t) => t.name), connected ? names : [control.name]);
}

// Compare creation timestamps as well as PIDs so a reused Windows PID cannot
// satisfy the survival check or make an already retired shell look alive.
async function processes() {
  const query = "Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate -ErrorAction Stop | " +
    "Select-Object Name,ProcessId,ParentProcessId,@{n='born';e={if ($_.CreationDate) { $_.CreationDate.ToString('o') }}} | ConvertTo-Json -Compress";
  const rows = JSON.parse(await queryWindows(query));
  return new Map(rows.map((row) => [row.ProcessId, row]));
}

function alive(table, process) {
  const current = table.get(process.ProcessId);
  if (current) assert.ok(current.born, "Missing creation time for PID " + process.ProcessId);
  return current?.born === process.born;
}

function identify(table, t) {
  t.shell = table.get(t.pid);
  assert.match(t.shell.Name, /^(powershell|pwsh)\.exe$/i);
  t.guard = table.get(t.shell.ParentProcessId);
  assert.match(t.guard.Name, /^TerminalHost\.exe$/i);
  assert.ok(t.guard.born && t.shell.born && t.guard.born <= t.shell.born);
  if (longTest) {
    assert.match(t.shell.Name, longTest === "7" ? /^pwsh\.exe$/i : /^powershell\.exe$/i);
    assert.ok(t.version.startsWith(longTest + "."), "Unexpected PowerShell " + t.version);
    const server = table.get(t.guard.ParentProcessId);
    const tray = table.get(server.ParentProcessId);
    assert.equal(server.ProcessId, Number(process.env.CCW_SERVER));
    assert.equal(tray.ProcessId, Number(process.env.CCW_TRAY));
    assert.match(server.Name, /^node\.exe$/i);
    assert.match(tray.Name, /^Claude Code Web\.exe$/i);
    assert.ok(tray.born && server.born && tray.born <= server.born && server.born <= t.guard.born);
    if (t === idle) log("desktop", { tray, server });
  }
  const children = [...table.values()].filter((p) => p.ParentProcessId === t.pid && p.born >= t.shell.born &&
    !/^(conhost|OpenConsole)\.exe$/i.test(p.Name));
  assert.deepEqual(children.map((p) => p.ProcessId), t === external ? [t.task] : [], t.name);
  if (t === external) {
    t.child = children[0];
    assert.match(t.child.Name, /^powershell\.exe$/i);
  } else if (initialTasks.includes(t)) assert.equal(t.task, t.pid);
  log(t.name, { guard: t.guard.ProcessId, guardBorn: t.guard.born, shell: t.pid, version: t.version,
    born: t.shell.born, task: t.task, taskBorn: t.child?.born });
}

async function runTask(t, wait) {
  const command = `Set-Content ${t.name}-start.txt $PID -Encoding ASCII; ${wait}` +
    `Set-Content ${t.name}-done.txt $PID -Encoding ASCII; Write-Output FINISHED-$PID`;
  await send(t, (t === external
    ? `powershell.exe -NoProfile -Command '${command}'; Write-Output EXIT-$LASTEXITCODE`
    : command) + "\r");
}

async function lateInput(start) {
  // An immediate pulse distinguishes a fresh lease from a command that merely
  // looks busy at the old deadline. Only reconnect opens another SSE socket.
  const targets = [write, pulse, reconnect];
  await delay(Math.max(0, 117000 - (performance.now() - start)));
  await together(targets.map(async (t) => {
    if (t === reconnect) await listen(t, true);
    await runTask(t, t === pulse ? "" : "Start-Sleep 25; ");
    t.task = t.pid;
    log("late input", { name: t.name, ms: Math.round(performance.now() - start), pid: t.pid });
  }));
  await until(() => targets.every((t) => marker(t.name + "-start") === t.pid) &&
    marker("pulse-done") === pulse.pid, "late commands and immediate pulse");
  const ms = performance.now() - start;
  assert.ok(ms < 120000, "Commands missed the original deadline at " + ms + " ms");
  log("pulse finished", { ms: Math.round(ms) });
}

async function check() {
  await post("/cwd/validate", { cwd });
  for (const t of terminals) {
    assert.equal((await post("/terminal", { cwd, id: t.id, cols: 320, rows: 50 })).id, t.id);
    t.created = true;
    await listen(t);
    t.port = t.socket.localPort;
    await until(() => t.output.includes(">"), t.name + " prompt");
    await delay(200);
    // A profile can change the initial location. Never write markers outside the fixture.
    await send(t, `if ($PWD.ProviderPath -eq '${cwd.replaceAll("'", "''")}') { Write-Output ("READY-" + $PID + "-" + $PSVersionTable.PSVersion) }\r`);
    const ready = /READY-(\d+)-(\d+\.\d+\.\d+)/;
    await until(() => ready.test(t.output), t.name + " cwd, PID and version");
    const [, pid, version] = t.output.match(ready);
    t.pid = Number(pid);
    t.version = version;
  }
  if (longTest) await verifySockets(true);
  for (const t of initialTasks) {
    await runTask(t, t.name === "loop"
      ? "1..30 | ForEach-Object { Start-Sleep 5; Set-Content progress.txt $_ -Encoding ASCII }; "
      : "Start-Sleep -Seconds 150; ");
  }
  await until(() => initialTasks.every((t) => marker(t.name + "-start")), "all tasks to start");
  const initial = await processes();
  for (const t of terminals) {
    t.task = marker(t.name + "-start");
    identify(initial, t);
  }
  await Promise.all(detached.map(disconnect));
  const start = performance.now();
  log("disconnected", detached.map((t) => t.name));
  if (longTest) await verifySockets(false);
  const failures = [];
  async function sampleAt(seconds) {
    await delay(Math.max(0, seconds * 1000 - (performance.now() - start)));
    // Capture markers before CIM, which can take seconds. Never block input
    // at +117s on a slower host while waiting for the +115s process snapshot.
    const finished = terminals.map((t) => marker(t.name + "-done"));
    const [table, statuses] = await Promise.all([processes(), Promise.all(terminals.map((t) => status(t)))]);
    const sample = {};
    for (const [index, t] of terminals.entries()) {
      const expected = t === idle ? seconds < 120 : seconds < 255 || !secondExpiry.includes(t);
      const http = statuses[index];
      const shell = alive(table, t.shell), guard = alive(table, t.guard);
      const done = finished[index];
      sample[t.name] = { http, shell, guard, done };
      if (http !== (expected ? 200 : 404) || shell !== expected || guard !== expected ||
          done !== (seconds >= (t === pulse ? 130 : 155) ? t.task : 0)) failures.push(t.name + " at " + seconds);
    }
    const child = alive(table, external.child);
    const progress = marker("progress");
    log("sample", { seconds, ms: Math.round(performance.now() - start), ...sample, child, progress });
    if (child !== (seconds < 155) || control.socket.destroyed) failures.push("control or child at " + seconds);
  }
  await together([sampleAt(115), longTest && lateInput(start)]);
  await sampleAt(130);
  await sampleAt(155);
  assert.ok(performance.now() - start >= 155000);
  for (const t of terminals.slice(0, 4)) await listen(t, true);
  await until(() => idle.missing && tasks.every((t) => t.missing || t.output.includes("FINISHED-" + t.task)), "replay");
  log("result", { name: idle.name, missing: idle.missing });
  for (const t of tasks) {
    if (!t.missing) {
      await send(t, "Write-Output RESUMED-$PID\r");
      await until(() => t.output.includes("RESUMED-" + t.pid), t.name + " original shell");
    }
    log("result", { name: t.name, missing: !!t.missing, finished: t.output.includes("FINISHED-" + t.task),
      resumed: t.output.includes("RESUMED-" + t.pid) });
    if (t.missing || t.error || t.socket.destroyed) failures.push(t.name + " stream");
  }
  assert.equal(marker("progress"), 30);
  assert.ok(external.output.includes("EXIT-0"));
  if (longTest) {
    await sampleAt(230);
    await sampleAt(255);
    for (const t of secondExpiry) await listen(t, true);
    await until(() => secondExpiry.every((t) => t.missing), "second retirement");
    assert.ok(!reconnect.error && !reconnect.missing && !reconnect.socket.destroyed);
    assert.ok(reconnect.output.includes("FINISHED-" + reconnect.pid));
    await send(reconnect, "Write-Output RESUMED-$PID\r");
    await until(() => reconnect.output.includes("RESUMED-" + reconnect.pid), "reconnected original shell");
    log("second lease", { missing: secondExpiry.map((t) => t.name), resumed: reconnect.pid });
  }
  assert.deepEqual(failures, []);
}

log("fixture", basename(cwd));
let checked = false;
try {
  await check();
  checked = true;
} finally {
  for (const t of terminals) t.response?.destroy();
  const cleanup = await Promise.allSettled(terminals.filter((t) => t.created).map(async (t) => {
    assert.equal(await status(t, "DELETE"), 200);
    assert.equal(await status(t), 404);
  }));
  const failures = cleanup.filter((result) => result.status === "rejected");
  if (failures.length) {
    const error = new AggregateError(failures.map((result) => result.reason), "Check fixture cleanup");
    if (checked) throw error;
    console.error(error); // Preserve the original check failure.
  }
}
// DELETE/404 confirms registry removal, but ConPTY may still hold the cwd.
const original = terminals.flatMap((t) => [t.guard, t.shell]).concat(external.child);
await until(async () => {
  const table = await processes();
  return original.every((p) => !alive(table, p));
}, "the original guards, shells and foreground task to exit");

const evidence = readFileSync(results);
try {
  rmSync(cwd, { recursive: true, maxRetries: 10, retryDelay: 150 });
} catch (error) {
  // Recursive removal may have deleted the log before hitting a locked file.
  try { writeFileSync(results, evidence, { flag: "wx" }); }
  catch (restore) { if (restore.code !== "EEXIST") console.error(restore); }
  throw error;
}
log("passed", terminals.map((t) => t.name));
