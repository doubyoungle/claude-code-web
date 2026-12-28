// Verify the tray launcher starts the bundled server, and closing/killing the launcher
// stops the server too (job object). Uses fixed port 30142, so stop dev servers first.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

assert.equal(process.platform, "win32", "Windows lifecycle test requires Windows");
const appRoot = resolve(process.argv[2] || "build/windows/work-x64/stage/Claude Code Web");
const exe = join(appRoot, "Claude Code Web.exe");
assert.ok(existsSync(exe), "Missing " + exe);

async function portOpen() {
  const probe = createServer();
  try {
    await new Promise((done, fail) => {
      probe.once("error", fail);
      probe.listen(30142, "127.0.0.1", done);
    });
    return false;
  } catch {
    return true;
  } finally {
    probe.close();
  }
}
assert.equal(await portOpen(), false, "Port 30142 is already in use; stop the dev server first");

const home = mkdtempSync(join(tmpdir(), "claude-desktop-lifecycle-"));
mkdirSync(join(home, "AppData", "Roaming"), { recursive: true });
mkdirSync(join(home, "AppData", "Local"), { recursive: true });
const endpoint = "http://127.0.0.1:30142";
const launcher = spawn(exe, ["--login"], {
  env: {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
  },
  stdio: "ignore",
});
const launcherExited = once(launcher, "exit");
try {
  let response;
  for (let i = 0; i < 160; ++i) {
    if (launcher.exitCode !== null) break;
    response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (response) break;
    await pause(250);
  }
  assert.equal(response?.status, 200, "Launcher did not start the server");
  assert.equal((await fetch(endpoint + "/claude")).status, 200);
  console.log("Launcher started the bundled server on 30142");

  // Kill only the launcher (not /T): the job object must take node.exe with it.
  execFileSync("taskkill", ["/PID", String(launcher.pid), "/F"], { stdio: "ignore", windowsHide: true });
  await launcherExited;
  let closed = false;
  for (let i = 0; i < 40; ++i) {
    if (!(await portOpen())) {
      closed = true;
      break;
    }
    await pause(250);
  }
  assert.equal(closed, true, "Server stayed alive after the launcher exited");
  console.log("Killing the launcher stopped node.exe through the job object");
} finally {
  if (launcher.exitCode === null) {
    try {
      execFileSync("taskkill", ["/PID", String(launcher.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      /* already gone */
    }
    await launcherExited;
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
