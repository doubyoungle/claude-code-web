import { execFile } from "node:child_process";
import { win32 } from "node:path";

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

/** Keep the wrapper alive until taskkill can enumerate its descendants. */
export function installWindowsCliTermination(child) {
  if (process.platform !== "win32") return () => undefined;
  const directKill = child.kill.bind(child);
  const root = process.env.SystemRoot;
  let terminating;
  const running = () => child.pid && child.exitCode === null && child.signalCode === null;
  child.kill = (signal) => {
    if (signal === 0) return directKill(signal);
    if (!running()) return false;
    if (terminating) return true;
    terminating = new Promise((resolve) => {
      function finished(error) {
        if (error && running()) {
          // The wrapper can exit while taskkill starts. Never signal its PID
          // by number once the ChildProcess handle reports that it exited.
          console.warn("Claude CLI tree termination failed. Stopping the launched process directly.");
          try {
            directKill("SIGKILL");
          } catch {
            // The process may have already exited.
          }
        }
        resolve();
      }
      if (!root || !win32.isAbsolute(root)) {
        finished(true);
        return;
      }
      try {
        execFile(win32.join(root, "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          timeout: 5000,
          maxBuffer: 64 * 1024,
        }, finished);
      } catch (error) {
        finished(error);
      }
    });
    return true;
  };
  return () => terminating;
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
      windowsHide: true,
      windowsVerbatimArguments: call.verbatim,
    },
    (error, stdout, stderr) => {
      if (timer) clearTimeout(timer);
      const failure = timedOut ? new Error("Claude CLI timed out") : error;
      const complete = () => done({ error: failure, stdout, stderr, launched, timedOut });
      const cleanup = waitForTermination();
      if (cleanup) void cleanup.then(complete);
      else complete();
    },
  );
  // execFile calls child.kill for a maxBuffer error too.
  const waitForTermination = installWindowsCliTermination(child);
  child.once("spawn", () => {
    launched = true;
  });
  if (timeout && timeout > 0)
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Closing the pipes still releases the caller if the process has gone.
      }
      // An exited process can still have a descendant holding a pipe open.
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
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
