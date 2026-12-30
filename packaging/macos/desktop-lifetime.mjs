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
await import("./server.js");
