// Verify the packaged runtime outside the source tree. No Claude session or configuration access.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { verifyDesktopTerminal } from "../check-runtime.mjs";
import { assertDesktopStop, stopServer } from "./check-stop.mjs";

const resources = resolve(process.argv[2], "Contents/Resources");
const host = "127.0.0.1";
const probe = createServer();
probe.listen(0, host);
await once(probe, "listening");
const port = String(probe.address().port);
await new Promise((done) => probe.close(done));
const home = mkdtempSync(join(tmpdir(), "desktop-smoke-"));
const processHandle = spawn(join(resources, "bin/node"), ["desktop-lifetime.mjs"], {
  cwd: join(resources, "runtime"),
  env: {
    HOME: home,
    PATH: join(resources, "bin") + ":/usr/bin:/bin:/usr/sbin:/sbin",
    HOSTNAME: host,
    PORT: port,
    CLAUDE_WEB_DESKTOP: "1",
    CLAUDE_WEB_APP_PID: String(process.pid),
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: "inherit",
});
const exited = once(processHandle, "exit");
let shutdown, idle, idleClosed, closedByServer;
try {
  const endpoint = "http://" + host + ":" + port;
  let response;
  for (let i = 0; i < 100; ++i) {
    if (processHandle.exitCode !== null) break;
    response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (response) break;
    await pause(150);
  }
  assert.equal(response?.status, 200);
  const html = await response.text();
  assert(html.includes("<title>Douby Desk</title>"), "Unexpected product title");
  const script = html.match(/src="(\/_next\/static\/[^"]+\.js[^"]*)"/)?.[1];
  assert.ok(script);
  for (const path of [script, "/claude", "/icon.svg"]) {
    assert.equal((await fetch(endpoint + path)).status, 200, path);
  }
  assert.equal((await fetch(endpoint + "/api/claude")).status, 403);
  assert.equal((await fetch(endpoint + "/_next/image?url=%2Ficon.svg&w=64&q=75")).status, 404);
  // A browser can preconnect without sending HTTP headers. Keep the socket
  // open through a real request so the server has time to accept it.
  idle = createConnection({ host, port: Number(port) });
  idleClosed = new Promise((resolve) => idle.once("close", () => resolve(true)));
  idle.on("error", () => {}); // A reset during shutdown also closes a preconnection.
  await once(idle, "connect");
  idle.resume();
  await verifyDesktopTerminal(endpoint, home);
  assert.ok(!idle.destroyed && !idle.bytesRead && !idle.bytesWritten, "Expected an open, unused preconnection");
} finally {
  try {
    shutdown = await stopServer(processHandle, exited, 5000);
    if (idleClosed) closedByServer = await Promise.race([idleClosed, pause(1000, false, { ref: false })]);
    console.log("Desktop shutdown", { ...shutdown, closedByServer });
  } finally {
    idle?.destroy();
    rmSync(home, { recursive: true, force: true });
  }
}
assertDesktopStop(shutdown);
assert.ok(closedByServer, "Unused preconnection survived desktop exit");
console.log("Desktop runtime, static assets, both routes and API boundary OK");
