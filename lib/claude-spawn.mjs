import { spawn } from "node:child_process";
import { cliInvocation, terminateCliChild } from "./claude-probe.mjs";

/** Let the SDK launch Windows .cmd/.bat shims that CreateProcess cannot start directly. */
export function spawnClaudeCodeProcess(options) {
  const call = cliInvocation(options.command, options.args);
  const treeKill = process.platform === "win32" && call.treeKill;
  const child = spawn(call.file, call.args, {
    cwd: options.cwd,
    env: options.env,
    ...(treeKill ? {} : { signal: options.signal }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    windowsVerbatimArguments: call.verbatim,
  });
  if (treeKill) {
    const originalKill = child.kill.bind(child);
    child.kill = () => {
      if (child.exitCode !== null || child.signalCode !== null) return false;
      terminateCliChild(child, true, originalKill);
      return true;
    };
    if (options.signal) {
      const onAbort = () => child.kill("SIGTERM");
      if (options.signal.aborted) onAbort();
      else {
        options.signal.addEventListener("abort", onAbort, { once: true });
        child.once("exit", () => options.signal.removeEventListener("abort", onAbort));
        child.once("error", () => options.signal.removeEventListener("abort", onAbort));
      }
    }
  }
  return child;
}
