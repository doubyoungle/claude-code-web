import { execFile } from "node:child_process";

function quoteCmdArg(value) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

/** Windows npm installs expose claude.cmd/.bat shims, which CreateProcess cannot run directly. */
export function cliInvocation(executable, args) {
  if (process.platform !== "win32" || !/\.(?:cmd|bat)$/i.test(executable))
    return { file: executable, args, verbatim: false };
  const line = '"' + [executable, ...args].map(quoteCmdArg).join(" ") + '"';
  return {
    file: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", line],
    verbatim: true,
  };
}

// Keep spawn errors, argv, credentials and captured streams out of diagnostics.
export async function cliProcess(executable, args, { cwd, env, timeout, maxBuffer = 1024 * 1024 }) {
  const start = performance.now();
  let launched = false;
  try {
    const call = cliInvocation(executable, args);
    return await new Promise((resolve) => {
      const child = execFile(call.file, call.args, {
        cwd, env, timeout, maxBuffer, killSignal: "SIGKILL", encoding: "utf8",
        windowsVerbatimArguments: call.verbatim,
      }, (error, stdout) => {
        const status = !error ? "ok" : !launched ? "launch" :
          error.killed && error.signal === "SIGKILL" ? "timeout" : "failure";
        resolve({
          status, elapsedMs: Math.round(performance.now() - start),
          exitCode: !error ? 0 : typeof error.code === "number" ? error.code : null,
          stdout: error ? "" : stdout,
        });
      });
      child.once("spawn", () => { launched = true; });
      child.stdin?.end();
    });
  } catch {
    return { status: "launch", elapsedMs: Math.round(performance.now() - start), exitCode: null, stdout: "" };
  }
}

export async function probeVersion(executable, cwd, timeout = 8000, env = process.env) {
  const { stdout, exitCode, elapsedMs, status } = await cliProcess(executable, ["--version"], {
    cwd, env, timeout, maxBuffer: 4096,
  });
  const version = stdout.trim().match(/^(\d{1,5}\.\d{1,5}\.\d{1,5})(?:\s|$)/)?.[1] ?? "";
  const outcome = status !== "ok" || version ? status : stdout.trim() ? "invalid" : "empty";
  const warning = {
    ok: "",
    launch: "CLI 版本探测启动失败",
    empty: "CLI 版本返回为空",
    invalid: "CLI 版本格式无效",
    timeout: "CLI 版本探测超时",
    failure: "CLI 版本探测失败" + (exitCode === null ? "" : "（退出码 " + exitCode + "）"),
  }[outcome];
  return { version, status: outcome, warning, exitCode, elapsedMs };
}
