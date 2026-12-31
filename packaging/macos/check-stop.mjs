import assert from "node:assert/strict";

// Keep the watchdog even on test failure. Check the result outside the caller's
// finally block so a cleanup failure does not obscure a failed browser or PTY check.
export async function stopServer(server, exited, timeoutMs) {
  const start = performance.now();
  const requested = server.exitCode === null && server.signalCode === null && server.kill("SIGTERM");
  const watchdog = setTimeout(() => server.kill("SIGKILL"), timeoutMs);
  try {
    const [code, signal] = await exited;
    return { requested, code, signal, ms: Math.round(performance.now() - start) };
  } finally {
    clearTimeout(watchdog);
  }
}

export function assertDesktopStop(result) {
  // Next exits with 143 after handling SIGTERM. An unhandled signal instead
  // produces a null exit code, even if the process and all its PTYs are gone.
  const { requested, code, signal } = result;
  assert.deepEqual({ requested, code, signal }, { requested: true, code: 143, signal: null },
    "Unexpected desktop exit after " + result.ms + " ms");
}
