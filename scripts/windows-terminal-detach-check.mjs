// Run explicitly against an isolated Windows desktop build on 30142. Uses the real
// two-minute lease. No mocked timers, browser visibility changes or model requests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "win32", "Requires a running Windows desktop build");
const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "ccw-detach-")));
const results = join(cwd, "results.log");
const api = "http://127.0.0.1:30142/api";
const terminals = ["idle", "external", "builtin", "loop", "subscribed"].map((name) => ({
  name, id: randomBytes(16).toString("hex"),
}));
const [idle, external, , , control] = terminals;
const detached = terminals.slice(0, -1);
const tasks = terminals.slice(1);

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
  while (!check()) {
    assert.ok(performance.now() < deadline, "Timed out waiting for " + description);
    await delay(100);
  }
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

// A dedicated socket per listener lets us detach four terminals without touching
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

// Compare creation timestamps as well as PIDs so a reused Windows PID cannot
// satisfy the survival check or make an already retired shell look alive.
function processes() {
  const shell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const query = "Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate -ErrorAction Stop | " +
    "Where-Object CreationDate | Select-Object Name,ProcessId,ParentProcessId,@{n='born';e={$_.CreationDate.ToString('o')}} | ConvertTo-Json -Compress";
  const rows = JSON.parse(execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", query], {
    windowsHide: true, encoding: "utf8", timeout: 10000,
  }));
  return new Map(rows.map((row) => [row.ProcessId, row]));
}

function identify(table, t) {
  t.shell = table.get(t.pid);
  assert.match(t.shell.Name, /^(powershell|pwsh)\.exe$/i);
  t.guard = table.get(t.shell.ParentProcessId);
  assert.match(t.guard.Name, /^TerminalHost\.exe$/i);
  assert.ok(t.guard.born <= t.shell.born);
  const children = [...table.values()].filter((p) => p.ParentProcessId === t.pid && p.born >= t.shell.born &&
    !/^(conhost|OpenConsole)\.exe$/i.test(p.Name));
  assert.deepEqual(children.map((p) => p.ProcessId), t === external ? [t.task] : [], t.name);
  if (t === external) {
    t.child = children[0];
    assert.match(t.child.Name, /^powershell\.exe$/i);
  } else if (t !== idle) assert.equal(t.task, t.pid);
  log(t.name, { guard: t.guard.ProcessId, shell: t.pid, born: t.shell.born, task: t.task });
}

async function check() {
  await post("/cwd/validate", { cwd });
  for (const t of terminals) {
    assert.equal((await post("/terminal", { cwd, id: t.id, cols: 320, rows: 50 })).id, t.id);
    t.created = true;
    await listen(t);
    await until(() => t.output.includes(">"), t.name + " prompt");
    await delay(200);
    // A profile can change the initial location. Never write markers outside the fixture.
    await send(t, `if ($PWD.ProviderPath -eq '${cwd.replaceAll("'", "''")}') { Write-Output READY-$PID }\r`);
    await until(() => /READY-\d+/.test(t.output), t.name + " cwd and PID");
    t.pid = Number(t.output.match(/READY-(\d+)/)[1]);
  }
  for (const t of tasks) {
    const wait = t.name === "loop"
      ? "1..30 | ForEach-Object { Start-Sleep 5; Set-Content progress.txt $_ -Encoding ASCII }"
      : "Start-Sleep -Seconds 150";
    const command = `Set-Content ${t.name}-start.txt $PID -Encoding ASCII; ${wait}; ` +
      `Set-Content ${t.name}-done.txt $PID -Encoding ASCII; Write-Output FINISHED-$PID`;
    await send(t, (t === external
      ? `powershell.exe -NoProfile -Command '${command}'; Write-Output EXIT-$LASTEXITCODE`
      : command) + "\r");
  }
  await until(() => tasks.every((t) => marker(t.name + "-start")), "all tasks to start");
  const initial = processes();
  for (const t of terminals) {
    t.task = marker(t.name + "-start");
    identify(initial, t);
  }
  await Promise.all(detached.map(disconnect));
  const start = performance.now();
  log("disconnected", detached.map((t) => t.name));
  const failures = [];
  for (const seconds of [115, 130, 155]) {
    await delay(Math.max(0, seconds * 1000 - (performance.now() - start)));
    const table = processes();
    const alive = (p) => table.get(p.ProcessId)?.born === p.born;
    const sample = {};
    for (const t of terminals) {
      const expected = t !== idle || seconds < 120;
      const http = await status(t);
      const shell = alive(t.shell), guard = alive(t.guard);
      const done = marker(t.name + "-done");
      sample[t.name] = { http, shell, guard, done };
      if (http !== (expected ? 200 : 404) || shell !== expected || guard !== expected ||
          done !== (seconds === 155 ? t.task : 0)) failures.push(t.name + " at " + seconds);
    }
    const child = alive(external.child);
    const progress = marker("progress");
    log("sample", { ms: Math.round(performance.now() - start), ...sample, child, progress });
    if (child !== (seconds < 155) || control.socket.destroyed) failures.push("control or child at " + seconds);
  }
  assert.ok(performance.now() - start >= 155000);
  for (const t of detached) await listen(t, true);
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
await until(() => {
  const table = processes();
  return original.every((p) => table.get(p.ProcessId)?.born !== p.born);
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
