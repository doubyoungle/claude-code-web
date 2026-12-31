// Exercise the macOS launcher entry without a UI or a real Claude profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";

const host = "127.0.0.1";
const options = { skip: process.platform === "win32", timeout: 15000 };
const fixture = `
  const http = require("node:http");
  const extra = require("node:net").createServer(socket => {
    socket.on("data", () => socket.end("untouched"));
    console.log("auxiliary");
  });
  const server = http.createServer((req, res) => {
    console.log(req.url);
    if (req.url === "/watch") {
      res.write("online");
      process.once("SIGTERM", () => res.end("finished"));
    } else if (req.url === "/upload") {
      let body = "";
      req.on("data", chunk => body += chunk);
      req.on("end", () => res.end("received-" + body));
    } else {
      res.end("ready");
    }
  });
  server.keepAliveTimeout = 30000;
  server.on("connection", () => console.log("accepted"));
  process.once("SIGTERM", () => {
    server.close(() => process.exit(143));
    console.log("stopping");
  });
  extra.listen(0, "127.0.0.1", () => server.listen(+process.env.PORT, "127.0.0.1",
    () => console.log(extra.address().port)));
`;

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "desktop-stop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  copyFileSync("packaging/macos/desktop-lifetime.mjs", join(root, "desktop-lifetime.mjs"));
  writeFileSync(join(root, "server.js"), fixture);
  const probe = createServer().listen(0, host);
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ["desktop-lifetime.mjs"], {
    cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: { HOME: root, HOSTNAME: host, PORT: String(port), CLAUDE_WEB_DESKTOP: "1",
      CLAUDE_WEB_APP_PID: String(process.pid) },
  });
  const exit = once(child, "exit");
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exit;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => (await lines.next()).value;
  const extra = Number(await next());
  assert.ok(extra > 0);
  async function open(target = port) {
    const socket = connect(target, host);
    sockets.push(socket);
    const data = [];
    socket.on("data", chunk => data.push(chunk));
    const closed = once(socket, "close").then(() => Buffer.concat(data).toString());
    await once(socket, "connect");
    assert.equal(await next(), target === port ? "accepted" : "auxiliary");
    return { socket, closed };
  }
  async function stop() {
    child.kill("SIGTERM");
    assert.equal(await next(), "stopping");
  }
  async function stopped() {
    const result = await Promise.race([exit, pause(3000, "timeout", { ref: false })]);
    assert.deepEqual(result, [143, null], "the server must drain without a forced exit");
  }
  return { open, extra, next, stop, stopped };
}

test("macOS desktop stop releases a browser preconnection with no request", options, async t => {
  const server = await setup(t);
  const preconnect = await server.open();
  await server.stop();
  await server.stopped();
  assert.equal(await preconnect.closed, "");
});

test("macOS desktop stop finishes the watch and retires its keep-alive connection", options, async t => {
  const server = await setup(t);
  const client = await server.open();
  client.socket.write("GET /watch HTTP/1.1\r\nHost: localhost\r\n\r\n");
  assert.equal(await server.next(), "/watch");
  await server.stop();
  await server.stopped();
  assert.match(await client.closed, /online[\s\S]*finished/);
});

test("macOS desktop stop drains pipelined requests and leaves unrelated sockets alone", options, async t => {
  const server = await setup(t);
  const other = await server.open(server.extra);
  const client = await server.open();
  client.socket.write("GET /watch HTTP/1.1\r\nHost: localhost\r\n\r\n" +
    "POST /upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: 6\r\n\r\nabc");
  assert.equal(await server.next(), "/watch");
  assert.equal(await server.next(), "/upload");
  await server.stop();
  other.socket.write("ping");
  assert.equal(await other.closed, "untouched");
  client.socket.write("def");
  await server.stopped();
  assert.match(await client.closed, /finished[\s\S]*received-abcdef/);
});
