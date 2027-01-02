import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

// Only emit bounded classifications. Error messages and server output can contain private paths.
function failureKind(error) {
  if (error?.name === "TimeoutError") return "timeout";
  const code = error?.cause?.code;
  return ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"].includes(code) ? code : "fetch-error";
}

// Snapshot only after a failed probe. Don't include the socket table, other
// processes' PIDs or raw command errors in CI logs.
function listenerStatus(pid, port) {
  if (!pid || !port) return "unknown";
  try {
    const table = execFileSync(join(process.env.SystemRoot, "System32", "netstat.exe"), ["-ano", "-p", "TCP"], {
      encoding: "utf8", windowsHide: true, timeout: 3000, stdio: ["ignore", "pipe", "ignore"],
    });
    for (const row of table.split(/\r?\n/)) {
      const [protocol, local, remote, , owner] = row.trim().split(/\s+/);
      if (protocol === "TCP" && remote === "0.0.0.0:0" && (local === "127.0.0.1:" + port || local === "0.0.0.0:" + port)) {
        return Number(owner) === pid ? "child" : "other";
      }
    }
    return "none";
  } catch {
    return "unknown";
  }
}

export async function waitForWindowsStartup(child, probe, { port, delay = pause } = {}) {
  const start = performance.now();
  let attempts = 0;
  let last = "not-probed";
  while (child.pid != null && child.exitCode === null && child.signalCode === null && attempts < 120) {
    attempts++;
    let response;
    try {
      response = await probe(AbortSignal.timeout(5000));
    } catch (error) {
      last = failureKind(error);
      await delay(150);
      continue;
    }
    if (response.status === 200) return response;
    last = "HTTP " + response.status;
    break;
  }
  const { pid = null, exitCode, signalCode } = child;
  throw new Error("Windows smoke startup failed " + JSON.stringify({
    stage: pid === null ? "spawn" : "GET /", pid, exitCode, signalCode,
    elapsedMs: Math.round(performance.now() - start), attempts, last, listener: listenerStatus(pid, port),
  }));
}
