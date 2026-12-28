import { execFile, execFileSync } from "node:child_process";

function quoteCmdArg(value) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

/** Windows npm installs expose claude.cmd/.bat shims, which CreateProcess cannot run directly. */
export function cliInvocation(executable, args) {
  if (process.platform !== "win32" || !/\.(?:cmd|bat)$/i.test(executable))
    return { file: executable, args, verbatim: false, treeKill: false };
  const line = '"' + [executable, ...args].map(quoteCmdArg).join(" ") + '"';
  return {
    file: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", line],
    verbatim: true,
    treeKill: true,
  };
}

/** A cmd.exe wrapper does not forward termination to the Node CLI it launched. */
export function terminateCliChild(child, treeKill, kill = (signal) => child.kill(signal)) {
  if (process.platform === "win32" && treeKill && child.pid) {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 5000,
      });
    } catch {
      // The process may already be gone; the direct kill below is the fallback.
    }
  }
  try {
    kill("SIGKILL");
  } catch {
    // Process already exited.
  }
}

export function execCliFile(executable, args, { cwd, env, timeout, maxBuffer }, done) {
  const call = cliInvocation(executable, args);
  let launched = false;
  let timedOut = false;
  let timer = null;
  const child = execFile(
    call.file,
    call.args,
    {
      cwd,
      env,
      maxBuffer,
      encoding: "utf8",
      windowsVerbatimArguments: call.verbatim,
    },
    (error, stdout, stderr) => {
      if (timer) clearTimeout(timer);
      done({ error, stdout, stderr, launched, timedOut });
    },
  );
  child.once("spawn", () => {
    launched = true;
  });
  if (timeout && timeout > 0)
    timer = setTimeout(() => {
      timedOut = true;
      terminateCliChild(child, call.treeKill);
    }, timeout);
  return child;
}

// Keep spawn errors, argv, credentials and captured streams out of diagnostics.
export async function cliProcess(executable, args, { cwd, env, timeout, maxBuffer = 1024 * 1024 }) {
  const start = performance.now();
  try {
    return await new Promise((resolve) => {
      const child = execCliFile(
        executable,
        args,
        { cwd, env, timeout, maxBuffer },
        ({ error, stdout, launched, timedOut }) => {
          const status = !error ? "ok" : timedOut ? "timeout" : !launched ? "launch" : "failure";
          resolve({
            status,
            elapsedMs: Math.round(performance.now() - start),
            exitCode: !error ? 0 : timedOut ? null : typeof error.code === "number" ? error.code : null,
            stdout: error ? "" : stdout,
          });
        },
      );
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
