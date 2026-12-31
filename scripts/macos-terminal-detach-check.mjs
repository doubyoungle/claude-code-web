// After npm run build, or with --app <path to staged macOS app>, with 30142 free.
// Real macOS zsh, a dedicated socket per subscription and two 120-second leases.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertDesktopStop, stopServer } from "../packaging/macos/check-stop.mjs";

assert.equal(process.platform, "darwin", "Requires macOS");
const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 2 && args[0] === "--app" && args[1]), "Expected [--app <path>]");
const resources = args.length ? resolve(args[1], "Contents/Resources") : null;
const base = "http://127.0.0.1:30142";
const home = realpathSync.native(mkdtempSync(join(tmpdir(), "ccw-detach-")));
const cwd = join(home, "终端 验收");
mkdirSync(cwd);
appendFileSync(join(home, ".zshrc"), [
  "PROMPT='云端[%?] ◇ '",
  "function long_widget {",
  "  zmodload zsh/zselect",
  "  print -r -- $$ >| widget.start",
  "  zselect -t 15000",
  "  print -r -- $$ >| widget.done",
  "  zle -M 完成-$$-𠮷🚀",
  "}",
  "zle -N long_widget",
  "bindkey '^X^G' long_widget",
  "",
].join("\n"));
const node = resources ? join(resources, "bin/node") : process.execPath;
const entry = resources ? ["desktop-lifetime.mjs"] : ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "30142"];
const server = spawn(node, entry, {
  cwd: resources ? join(resources, "runtime") : process.cwd(),
  env: {
    HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), NEXT_TELEMETRY_DISABLED: "1",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/zsh", LANG: "en_US.UTF-8",
    ...(resources && {
      HOSTNAME: "127.0.0.1", PORT: "30142", CLAUDE_WEB_DESKTOP: "1", CLAUDE_WEB_APP_PID: String(process.pid),
    }),
  },
  stdio: "ignore",
});
const exited = once(server, "exit");
const zselect = "zmodload zsh/zselect && zselect -t 15000";
const terms = Object.entries({
  idle: "", read: "read -t 150 reply", zselect, external: "/bin/sleep 150", second: zselect,
  loop: "zmodload zsh/zselect; for i in {1..30}; do zselect -t 500; print -r -- $i >| loop.count; done",
  widget: "", helper: "", late: "", reconnect: "", control: zselect,
}).map(([name, command]) => ({ name, command }));
const [idle, read, select, external, second, loop, widget, helper, late, reconnect, control] = terms;
const detached = terms.filter((t) => t !== control);
const tracked = new Map();

function log(event, data) {
  const line = [new Date().toISOString(), event, JSON.stringify(data)].join(" ");
  console.log(line);
  appendFileSync(join(home, "results.log"), line + "\n");
}

async function until(check, description) {
  const deadline = performance.now() + 15000;
  while (!(await check())) {
    assert.equal(server.exitCode, null, "Next exited. Check the build and port 30142");
    assert.ok(performance.now() < deadline, "Timed out waiting for " + description);
    await delay(100);
  }
}

function inspect(pid) {
  const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "lstart=,pgid=,tpgid="], {
    encoding: "utf8", timeout: 5000,
  });
  if (result.status === 1 && !result.stdout.trim()) return null;
  assert.equal(result.status, 0, "ps failed");
  const [, born, group, foreground] = result.stdout.trim().match(/^(.+?)\s+(\d+)\s+(-?\d+)$/);
  return { born, group: Number(group), foreground: Number(foreground) };
}

function marker(t) {
  try {
    return Number(readFileSync(join(cwd, t.name + ".done"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
}

function request(path, method = "GET", body) {
  assert.ok(server.exitCode === null && server.signalCode === null, "Server exited");
  return fetch(base + "/api/" + path, {
    method, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

async function post(path, body) {
  const response = await request(path, "POST", body);
  assert.equal(response.status, 200, path);
  return response.json();
}

const send = (t, data) => post("terminal/" + t.id, { type: "input", data });
async function status(t, method) {
  const response = await request("terminal/" + t.id + "?" + new URLSearchParams({ cwd }), method);
  await response.json();
  return response.status;
}

async function listen(t, replay = false) {
  const after = replay ? ":" + t.offset : "";
  const res = await new Promise((resolve, reject) => {
    const req = get(base + "/api/terminal/events?t=" + t.id + after, { agent: false }, resolve);
    req.setTimeout(60000, () => req.destroy(new Error("SSE timeout"))).on("error", reject);
  });
  t.response = res;
  t.socket = res.socket;
  assert.equal(res.statusCode, 200);
  t.output = "";
  let pending = "";
  res.setEncoding("utf8");
  res.on("data", (data) => {
    const lines = (pending + data).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const frame = JSON.parse(line.slice(6));
      if (frame.id !== t.id) t.error = "wrong terminal";
      else if (frame.type === "missing" && replay) t.missing = true;
      else if (frame.type !== "output") t.error = frame.type;
      else {
        if (replay && frame.reset) t.error = "offset reset";
        t.output += frame.data;
        t.offset = frame.offset;
      }
    }
  });
}

async function disconnect(t) {
  assert.ok(!t.error && !t.socket.destroyed);
  const closed = once(t.socket, "close");
  t.response.destroy();
  await closed;
}

function connectedPorts() {
  const table = execFileSync("/usr/sbin/lsof", [
    "-nP", "-a", "-p", String(server.pid), "-iTCP:30142", "-sTCP:ESTABLISHED",
  ], { encoding: "utf8" });
  return Array.from(table.matchAll(/->127\.0\.0\.1:(\d+)/g), (m) => Number(m[1]));
}

async function check() {
  await until(async () => (await fetch(base, { signal: AbortSignal.timeout(3000) }).catch(() => null))?.ok, "Next startup");
  const owner = execFileSync("/usr/sbin/lsof", ["-nP", "-tiTCP:30142", "-sTCP:LISTEN"], { encoding: "utf8" });
  assert.equal(owner.trim(), String(server.pid), "Port 30142 must belong to this test server");
  await post("cwd/validate", { cwd });
  for (const t of terms) {
    t.id = (await post("terminal", { cwd, cols: 240, rows: 30 })).id;
    await listen(t);
    t.port = t.socket.localPort;
    await send(t, '[[ "$PWD" = "$HOME/终端 验收" ]] && print -r -- 中文终端-$$\r');
    await until(() => /中文终端-\d+/.test(t.output) && t.output.includes("云端["), t.name + " shell");
    t.pid = Number(t.output.match(/中文终端-(\d+)/)[1]);
    tracked.set(t.pid, inspect(t.pid).born);
  }
  await send(helper, "/bin/sleep 190 & print -r -- HELPER-${!}-$$\r");
  await until(() => /HELPER-\d+-\d+/.test(helper.output), "background helper");
  const background = Number(helper.output.match(/HELPER-(\d+)-/)[1]);
  tracked.set(background, inspect(background).born);
  await send(widget, "\x18\x07");
  await until(() => {
    try { return Number(readFileSync(join(cwd, "widget.start"), "utf8")) === widget.pid; }
    catch { return false; }
  }, "ZLE key binding");
  for (const t of terms.filter((t) => t.command)) {
    await send(t, `print -r -- START-$$; ${t.command}; print -r -- $$ > ${t.name}.done; print -r -- 完成-$$-𠮷🚀\r`);
  }
  await until(() => terms.every((t) => !t.command || t.output.includes("START-" + t.pid)), "all commands");
  await until(() => inspect(external.pid).foreground !== external.pid, "sleep foreground group");
  const before = connectedPorts();
  for (const { name, pid, port } of terms) {
    const ps = inspect(pid);
    log("before", { name, port, pid, ...ps });
    assert.ok(before.includes(port));
    assert.equal(ps.group, pid);
    if (pid === external.pid) tracked.set(ps.foreground, inspect(ps.foreground).born);
    else assert.equal(ps.foreground, pid);
  }
  await Promise.all(detached.map(disconnect));
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const at = (seconds) => delay(Math.max(0, seconds * 1000 - elapsed()));
  await until(() => {
    const ports = connectedPorts();
    return ports.includes(control.port) && detached.every((t) => !ports.includes(t.port));
  }, "all detached SSE sockets gone");
  log("detached", { ms: elapsed(), closed: detached.map((t) => t.port), kept: control.port });

  const failures = [];
  for (const seconds of [115, 130, 155]) {
    await at(seconds);
    for (const t of terms) {
      const http = await status(t), ps = inspect(t.pid), done = marker(t);
      log("sample", { ms: elapsed(), name: t.name, pid: t.pid, http, ps, done });
      const alive = (t !== idle && t !== helper) || seconds < 120;
      const completed = (t.command || t === widget || t === late) && seconds === 155;
      if (http !== (alive ? 200 : 404) || (alive ? ps?.born !== tracked.get(t.pid) : ps !== null) ||
          done !== (completed ? t.pid : 0)) failures.push(t.name + " at " + seconds);
    }
    assert.ok(!control.socket.destroyed && !control.error);
    if (seconds === 115) {
      await at(117);
      await listen(reconnect, true);
      await send(late, "read -t 18 answer; print -r -- $$ > late.done\r");
      await send(reconnect, "print -r -- 临界重连-$$\r");
      await until(() => reconnect.output.includes("临界重连-" + reconnect.pid), "near-expiry reconnect");
      assert.ok(elapsed() < 120000 && !reconnect.error);
      log("renewed", { ms: elapsed(), input: late.pid, reconnected: reconnect.pid });
      await until(() => !inspect(idle.pid) && !inspect(helper.pid), "idle shells released");
      log("reclaimed", { ms: elapsed(), idle: idle.pid, helper: helper.pid, background, helperChild: inspect(background) });
      assert.ok(elapsed() >= 119900 && !inspect(background));
    }
  }
  assert.deepEqual(failures, []);
  assert.equal(Number(readFileSync(join(cwd, "loop.count"), "utf8")), 30);
  await listen(idle, true);
  await until(() => idle.missing, "expired terminal missing");
  for (const t of [read, select, external, loop, widget, control]) {
    const after = t.offset;
    if (t !== control) await listen(t, true);
    await until(() => t.output.includes(`完成-${t.pid}-𠮷🚀`), t.name + " Unicode completion");
    assert.ok(!t.error && (t === control || t.offset > after));
    assert.ok(t.output.isWellFormed(), t.name + " replay split a Unicode character");
    if (t !== control) assert.equal(after + t.output.length, t.offset, t.name + " cumulative UTF-16 offset");
    log(t === control ? "live" : "replay", { name: t.name, pid: t.pid, after, offset: t.offset });
    await send(t, "print -r -- 继续-$$\r");
    await until(() => t.output.includes("继续-" + t.pid), t.name + " original shell");
  }
  await send(external, "/bin/sleep 150\r");
  await until(() => inspect(external.pid).foreground !== external.pid, "interruptible process");
  const child = inspect(external.pid).foreground;
  tracked.set(child, inspect(child).born);
  await send(external, "\x03");
  await until(() => !inspect(child), "Ctrl+C child exit");
  await send(external, "print -r -- 打断后-$$\r");
  await until(() => external.output.includes("打断后-" + external.pid), "Ctrl+C original shell");
  log("interrupt", { pid: external.pid, child });
  await at(232);
  for (const t of [late, second]) {
    assert.equal(inspect(t.pid)?.born, tracked.get(t.pid));
    await until(() => !inspect(t.pid), "second lease " + t.name);
    const http = await status(t), done = marker(t);
    log("second lease", { ms: elapsed(), name: t.name, pid: t.pid, http, done });
    assert.ok(http === 404 && done === t.pid);
  }
  for (const t of [reconnect, control]) {
    assert.ok(!t.socket.destroyed && !t.error);
    assert.equal(inspect(t.pid)?.born, tracked.get(t.pid));
  }
}

log("fixture", basename(home));
let cleanup, residual, shutdown;
try {
  await check();
} finally {
  for (const t of terms) t.response?.destroy();
  cleanup = await Promise.allSettled(terms.filter((t) => t.id).map((t) => status(t, "DELETE")));
  shutdown = await stopServer(server, exited, 9000);
  if (resources) log("shutdown", shutdown);
  residual = [...tracked].filter(([pid, born]) => inspect(pid)?.born === born);
  log("cleanup", { residual });
}
assert.deepEqual(residual, []);
assert.ok(cleanup.every((item) => item.value === 200), "Terminal cleanup failed");
if (resources) assertDesktopStop(shutdown);
log("passed", terms.map((t) => t.name));
rmSync(home, { recursive: true, force: true });
