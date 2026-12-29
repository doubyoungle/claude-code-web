import { claudeEnvironment, claudeExecutable } from "../lib/claude-env.mjs";
import { cliProcess, probeVersion } from "../lib/claude-probe.mjs";
import { spawnClaudeCodeProcess } from "../lib/claude-spawn.mjs";

// Control exactly what reaches the console. In particular never print an
// execFile exception (Node embeds the whole command and stderr in it).
export async function checkedCli(cwd, { versionTimeout = 8000, turnTimeout = 90000 } = {}) {
  let cli, env;
  try {
    cli = claudeExecutable();
    env = claudeEnvironment();
  } catch {
    throw Error("CLI setup failed. Check executable and authentication settings.");
  }
  const record = (stage, { status, exitCode, elapsedMs, version }) => {
    console.log(JSON.stringify({ stage, status, exitCode, elapsedMs, version }));
    if (status !== "ok") throw Error("CLI " + stage + " " + status);
  };
  record("version", await probeVersion(cli, cwd, versionTimeout, env));
  async function run(args) {
    const result = await cliProcess(cli, args, { cwd, env, timeout: turnTimeout });
    record("turn", result);
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw Error("CLI turn returned invalid JSON");
    }
  }
  return {
    run,
    sdkOptions: { cwd, env, pathToClaudeCodeExecutable: cli, spawnClaudeCodeProcess },
  };
}
