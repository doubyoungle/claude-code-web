import { subscribe } from "node:diagnostics_channel";

// Loaded only by the macOS launcher. macOS reparents an orphan to launchd,
// including when the launcher exits before the server has finished loading.
const launcher = Number(process.env.CLAUDE_WEB_APP_PID);
delete process.env.CLAUDE_WEB_APP_PID;
if (!Number.isSafeInteger(launcher) || launcher <= 1 || process.ppid !== launcher) {
  process.exit(1);
}
const watch = setInterval(() => {
  if (process.ppid === launcher) return;
  clearInterval(watch);
  // Signal only this server, even if another process has reused the app PID.
  // Keep the launcher's shutdown deadline when it is no longer there to enforce it.
  setTimeout(() => process.exit(1), 8000).unref();
  process.kill(process.pid, "SIGTERM");
}, 1000);
watch.unref();

// Next closes the listener and waits for HTTP connections to drain. That
// misses browser preconnects and connections that become idle *after* close()
// when a watch ends. A tab can otherwise keep polling on the same socket.
const port = Number(process.env.PORT);
const requests = new Map();
let armed = false;
let stopping = false;

function retireIdle(socket) {
  if (requests.get(socket) === 0 && !socket.destroyed) socket.destroySoon();
}

function stop() {
  stopping = true;
  for (const socket of requests.keys()) retireIdle(socket);
}

subscribe("net.server.socket", ({ socket }) => {
  if (socket.localAddress !== "127.0.0.1" || socket.localPort !== port) return;
  // Keep default signal handling during startup, including a lost bind race.
  if (!armed) {
    armed = true;
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  }
  requests.set(socket, 0);
  socket.once("close", () => requests.delete(socket));
  if (stopping) retireIdle(socket);
});

// Multiple requests may already be in flight on one HTTP/1.1 connection.
// Flush the last response before retiring it, including a pending upload.
subscribe("http.server.request.start", ({ socket }) => {
  if (requests.has(socket)) requests.set(socket, requests.get(socket) + 1);
});
subscribe("http.server.response.finish", ({ socket }) => {
  if (!requests.has(socket)) return;
  requests.set(socket, requests.get(socket) - 1);
  if (stopping) queueMicrotask(() => retireIdle(socket));
});

await import("./server.js");
