import { spawn } from "node:child_process";
import { cliInvocation } from "./claude-probe.mjs";

/** Let the SDK launch Windows .cmd/.bat shims that CreateProcess cannot start directly. */
export function spawnClaudeCodeProcess(options) {
  const call = cliInvocation(options.command, options.args);
  return spawn(call.file, call.args, {
    cwd: options.cwd,
    env: options.env,
    signal: options.signal,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    windowsVerbatimArguments: call.verbatim,
  });
}
