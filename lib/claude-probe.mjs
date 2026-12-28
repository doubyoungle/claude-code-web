import { execFile } from "node:child_process";

// Keep spawn errors, argv, credentials and captured streams out of diagnostics.
export async function cliProcess(executable, args, { cwd, env, timeout, maxBuffer = 1024 * 1024 }) {
  const start = performance.now();
  let launched = false;
  try {
    return await new Promise((resolve) => {
      const child = execFile(executable, args, {
        cwd, env, timeout, maxBuffer, killSignal: "SIGKILL", encoding: "utf8",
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
