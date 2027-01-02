// Exercise real ConPTY tasks in the installed or staged desktop package.
// Requires an unused 30142. Only the separately compiled test tray reads commands.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { verifyDesktopTerminal } from "../check-runtime.mjs";
import { terminalHosts } from "./console-hosts.mjs";

assert.equal(process.platform, "win32", "Windows lifecycle test requires Windows");
const appRoot = resolve(process.argv[2] || "build/windows/work-x64/stage/Claude Code Web");
const endpoint = "http://127.0.0.1:30142";
const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const observer = readFileSync(new URL("./verify-tree.ps1", import.meta.url), "utf8");
const longTest = process.argv.includes("--test-menu") && process.env.CCW_WINDOWS_LONG_TEST;
if (longTest) assert.match(longTest, /^(5\.1|7)$/);
async function until(check, reason, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await pause(150);
  } while (Date.now() < deadline);
  throw new Error(reason);
}
async function portFree() {
  const probe = createServer();
  try {
    probe.listen(30142, "127.0.0.1");
    await once(probe, "listening");
    return true;
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    return false;
  } finally {
    if (probe.listening) await new Promise((done) => probe.close(done));
  }
}
function read(path) {
  try { return readFileSync(path, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "EBUSY") return "";
    throw error;
  }
}
function running(child) {
  return child.exitCode === null && child.signalCode === null;
}

async function longChecks(tray, server) {
  // Both checks own distinct workspaces and terminals. Wait for both cleanup
  // paths before testing shutdown on this same production launcher.
  const checks = await Promise.allSettled(["detach", "ui"].map(async (name) => {
    const script = fileURLToPath(new URL("../../scripts/windows-terminal-" + name + "-check.mjs", import.meta.url));
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, CCW_TRAY: String(tray), CCW_SERVER: String(server), CLAUDE_TEST_CHROMIUM: "1" },
      windowsHide: true, stdio: "inherit", timeout: 480000,
    });
    const [code, signal] = await once(child, "exit");
    assert.equal(code, 0, name + " check exited with " + (signal ?? code));
  }));
  const errors = checks.filter((item) => item.status === "rejected").map((item) => item.reason);
  if (errors.length) throw new AggregateError(errors, "Windows PowerShell " + longTest + " checks failed");
  // The next step kills the tray, which would mask hosts left by a normal exit.
  await until(() => !terminalHosts(server).length, "ConPTY host survived terminal cleanup");
  console.log("No headless console hosts left under server", server);
}

async function exercise(actions, control, { shell = longTest, idle = false } = {}) {
  assert.ok(await portFree(), "Port 30142 is already in use");
  const menu = actions.includes("stop");
  const exe = join(appRoot, menu ? "TrayTest.exe" : "Claude Code Web.exe");
  assert.ok(existsSync(exe), "Missing " + exe);
  const home = mkdtempSync(join(tmpdir(), "claude-desktop-lifecycle-"));
  const local = join(home, "AppData", "Local");
  const log = join(local, "Claude Code Web", "Logs", "server.log");
  const command = join(local, "tray-command.txt");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC_|CLAUDE)/i.test(key))),
    HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: local, CLAUDE_CONFIG_DIR: join(home, ".claude"),
  };
  mkdirSync(env.APPDATA, { recursive: true });
  mkdirSync(local, { recursive: true });
  if (shell === "5.1") {
    // CI typically has unpackaged pwsh. Force the Store-only PATH shape
    // for this run. Trying to execute the alias sentinel must fail the test.
    const aliases = join(local, "Microsoft", "WindowsApps");
    mkdirSync(aliases, { recursive: true });
    writeFileSync(join(aliases, "pwsh.exe"), "not a native executable");
    for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
    env.PATH = [aliases, dirname(powershell), join(process.env.SystemRoot, "System32")].join(";");
  }
  const launcher = spawn(exe, ["--login"], { env, stdio: "ignore" });
  try {
    await once(launcher, "spawn");
    for (const action of actions) {
      if (action === "quit") {
        // Wait for the test tray to consume stop before publishing start.
        await until(() => !existsSync(command), "Tray did not finish stopping");
        writeFileSync(command + ".tmp", "start");
        renameSync(command + ".tmp", command);
        await until(() => !existsSync(command), "Tray did not consume start");
      }
      const server = await until(() => {
        assert.ok(running(launcher), "Launcher exited before server was ready");
        return Number(read(log).match(/Verified listener PID (\d+)/)?.[1]);
      }, "Launcher did not verify listener", 40000);
      assert.equal((await fetch(endpoint + "/claude", { signal: AbortSignal.timeout(5000) })).status, 200);
      if (longTest) {
        assert.equal((await fetch(endpoint + "/", { signal: AbortSignal.timeout(5000) })).status, 200);
        if (action === "kill-tray") await longChecks(launcher.pid, server);
      }
      const observe = (script, foreground = 0) => execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...env, CCW_ACTION: action, CCW_TASK: String(foreground),
          CCW_TRAY: String(launcher.pid), CCW_SERVER: String(server) },
        timeout: 45000, windowsHide: true, stdio: "inherit",
      });
      if (idle) {
        observe(readFileSync(new URL("./verify-idle.ps1", import.meta.url), "utf8"));
        await until(portFree, "Idle server did not release 30142");
        assert.ok(running(control), "An unrelated PowerShell was terminated");
        continue;
      }
      await verifyDesktopTerminal(endpoint, home, async (send) => {
        const pidFile = (name) => Number(read(join(home, name + ".txt")).trim());
        async function task(name, setup = "") {
          const version = longTest ? `Set-Content ${name}-ps.txt ($PSVersionTable.PSVersion.ToString()) -Encoding ASCII; ` : "";
          await send(`${setup}${version}powershell.exe -NoProfile -Command 'Set-Content ${name}.txt $PID -Encoding ASCII; Start-Sleep 150'\r`);
          const pid = await until(() => pidFile(name), name + " foreground task did not start");
          if (longTest) {
            const actual = read(join(home, name + "-ps.txt")).trim();
            assert.ok(actual.startsWith(shell + "."), "Expected PowerShell " + shell + ", got " + actual);
            console.log(name, "PowerShell", actual);
          }
          return pid;
        }
        if (action === "kill-tray") {
          // PowerShell may still discard input after the native process exits.
          // Install a prompt hook in the same command as the first task, so
          // only the original shell returning to its prompt signals readiness.
          const interrupted = await task("interrupt",
            "Set-Content shell.txt $PID -Encoding ASCII; function prompt { Set-Content ready.txt $PID -Encoding ASCII; 'PS> ' }; ");
          const shell = pidFile("shell");
          assert.ok(shell && !pidFile("ready"), "Expected an active task before Ctrl+C");
          await send("\x03");
          await until(() => {
            try { process.kill(interrupted, 0); return false; }
            catch (error) { if (error.code !== "ESRCH") throw error; return true; }
          }, "Ctrl+C did not stop the foreground task");
          await until(() => pidFile("ready") === shell, "Original shell did not return to its prompt after Ctrl+C");
        }
        const foreground = await task(action);
        observe(observer, foreground);
      });
      await until(portFree, "Server did not release 30142");
      assert.ok(running(control), "An unrelated PowerShell was terminated");
    }
  } finally {
    if (running(launcher)) launcher.kill();
    await until(() => !running(launcher), "Launcher did not exit");
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
}

const control = spawn(powershell, ["-NoProfile", "-Command", longTest ? "Start-Sleep 1200" : "Start-Sleep 600"], {
  stdio: "ignore", windowsHide: true,
});
try {
  await once(control, "spawn");
  if (longTest) await exercise(["stop", "quit"], control, { idle: true });
  await exercise(["kill-tray"], control);
  await exercise(["kill-server"], control, { shell: "5.1" });
  if (longTest === "7") await exercise(["kill-server"], control);
  if (process.argv.includes("--test-menu")) await exercise(["stop", "quit"], control);
} finally {
  if (running(control)) control.kill();
}
