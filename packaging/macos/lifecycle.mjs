// Requires macOS and npm run build. No installed application, user settings or fixed port.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";

assert.equal(process.platform, "darwin");
assert(existsSync(".next/BUILD_ID"), "Run npm run build first");
const host = "127.0.0.1";
const root = realpathSync(mkdtempSync(join(tmpdir(), "desktop-lifecycle-")));
const runtime = join(root, "runtime");
const test = join(root, "test");
const log = join(root, "test.log");
let driver;
let exited;
try {
  mkdirSync(runtime);
  mkdirSync(join(root, "bin"));
  symlinkSync(process.execPath, join(root, "bin/node"));
  symlinkSync(resolve("node_modules"), join(runtime, "node_modules"));
  execFileSync("rsync", ["-a", "--exclude=cache", "--exclude=dev", ".next/", join(runtime, ".next/")]);
  const serverFile = join(runtime, "server.js");
  copyFileSync("packaging/macos/desktop-lifetime.mjs", join(runtime, "desktop-lifetime.mjs"));
  const nextServer = `
    require("next/dist/server/lib/start-server").startServer({
      dir: __dirname, hostname: process.env.HOSTNAME, port: Number(process.env.PORT),
      isDev: false, allowRetry: false
    });
  `;
  execFileSync("swiftc", ["-D", "LIFECYCLE_TEST", "packaging/macos/main.swift", "packaging/macos/lifecycle.swift", "-o", test]);
  const listener = createServer((socket) => socket.end());
  listener.listen(0, host);
  await once(listener, "listening");
  const port = listener.address().port;
  const endpoint = "http://" + host + ":" + port;
  driver = spawn(test, [root, String(port)], {
    env: { HOME: root, SHELL: "/bin/sh", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", CLAUDE_CONFIG_DIR: join(root, ".claude") },
    stdio: ["pipe", "pipe", "inherit"],
  });
  exited = once(driver, "exit");
  const lines = createInterface({ input: driver.stdout })[Symbol.asyncIterator]();
  async function command(line) {
    driver.stdin.write(line + "\n");
    return Promise.race([
      lines.next().then((item) => item.value),
      pause(15000, null, { ref: false }).then(() => { throw Error("Timeout: " + line); }),
    ]);
  }
  try {
    for (const address of [host, "0.0.0.0"]) {
      if (!listener.listening) {
        listener.listen(port, address);
        await once(listener, "listening");
      }
      assert.equal(await command("start"), "refused");
      assert(listener.listening);
      await new Promise((done) => listener.close(done));
    }
  } finally {
    listener.close();
  }
  // Simulate a bind race: a different server responds 200 after the probe
  // passed but before the child (a deliberately idle fixture) bound anything.
  writeFileSync(serverFile, 'require("node:fs").writeFileSync("waiting",""); setInterval(()=>{}, 1000);');
  const rival = httpServer((_, response) => response.end("not this instance"));
  try {
    driver.stdin.write("start\n");
    for (let i = 0; i < 100 && !existsSync(join(runtime, "waiting")); i++) await pause(25);
    assert(existsSync(join(runtime, "waiting")));
    rival.listen(port, host);
    await once(rival, "listening");
    await pause(1300);
    assert.equal(await command("stop"), "stopped");
    assert(rival.listening);
    console.log("Explicit, wildcard and bind-race listeners were not adopted or terminated");
  } finally {
    rival.closeAllConnections();
    await new Promise((done) => rival.close(done));
  }
  writeFileSync(serverFile, nextServer);
  const post = async (path, body) => {
    const response = await fetch(endpoint + path, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const watched = join(root, "watched.txt");
  writeFileSync(watched, "fixture");
  const fileUrl = "/api/files/" + watched.split("/").filter(Boolean).map(encodeURIComponent).join("/") + "?type=watch";
  for (let i = 1; i <= 11; i++) {
    const crash = i === 11;
    // Self-expire the test child if the launcher-loss guard regresses.
    if (crash) writeFileSync(serverFile, nextServer + "\nsetTimeout(() => process.exit(90), 15000).unref();");
    const ready = await command("start");
    assert.match(ready, /^ready \d+$/);
    const pid = Number(ready.split(" ")[1]);
    await post("/api/cwd/validate", { cwd: root });
    const watches = await Promise.all(["/api/claude/watch", fileUrl].map(async (path) => {
      const res = await fetch(endpoint + path, {
        headers: { "x-claude-web": "1" }, signal: AbortSignal.timeout(13000),
      });
      assert.equal(res.status, 200, path);
      const reader = res.body.getReader();
      assert.equal((await reader.read()).done, false);
      return reader;
    }));
    const { id } = await post("/api/terminal", { cwd: root });
    const stream = await fetch(endpoint + "/api/terminal/events?t=" + id, { signal: AbortSignal.timeout(13000) });
    assert.equal(stream.status, 200);
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    await post("/api/terminal/" + id, { type: "input", data: "echo pty=$$\r" });
    let text = "";
    while (!/pty=\d+/.test(text)) {
      const next = await reader.read();
      assert(!next.done);
      text += next.value;
    }
    const pty = Number(text.match(/pty=(\d+)/)[1]);
    const before = Date.now();
    if (crash) {
      driver.kill("SIGKILL");
      await exited;
      for (let n = 0; n < 165; n++) {
        try { process.kill(pid, 0); } catch (error) {
          assert.equal(error.code, "ESRCH");
          break;
        }
        await pause(100);
      }
      assert.ok(Date.now() - before < 10000, "Server outlived the launcher shutdown deadline");
    } else assert.equal(await command("stop"), "stopped");
    for (const watch of watches) await watch.cancel().catch(() => {});
    await reader.cancel().catch(() => {});
    for (const child of [pid, pty]) assert.throws(() => process.kill(child, 0), { code: "ESRCH" });
    console.log(crash ? "Launcher crash" : "Cycle " + i, "stopped in", Date.now() - before, "ms, server and PTY exited");
  }
} catch (error) {
  if (existsSync(log)) console.error(readFileSync(log, "utf8").slice(-1600));
  throw error;
} finally {
  driver?.stdin.end();
  await exited;
  rmSync(root, { recursive: true, force: true });
}
