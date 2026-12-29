// Verify the staged Windows app outside the source tree. No Claude session or real user config access.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { verifyDesktopTerminal } from "../check-runtime.mjs";

assert.equal(process.platform, "win32", "Windows smoke test requires Windows");
const appRoot = resolve(process.argv[2] || "build/windows/work-x64/stage/Claude Code Web");
const nodeExe = join(appRoot, "payload", "node", "node.exe");
const runtime = join(appRoot, "payload", "runtime");
assert.ok(existsSync(nodeExe), "Missing " + nodeExe);
assert.ok(existsSync(join(runtime, "server.js")), "Missing bundled server.js");
const host = "127.0.0.1";
const probe = createServer();
probe.listen(0, host);
await once(probe, "listening");
const port = String(probe.address().port);
await new Promise((done) => probe.close(done));
const home = mkdtempSync(join(tmpdir(), "claude-desktop-smoke-"));
mkdirSync(join(home, "AppData", "Roaming"), { recursive: true });
mkdirSync(join(home, "AppData", "Local"), { recursive: true });
const log = join(home, "server-output.txt");
const output = [];
const systemRoot = process.env.SystemRoot || "C:\\Windows";
const system32 = join(systemRoot, "System32");
// Keep Windows runtime discovery consistent with the tray launcher while
// isolating the user profile and excluding provider credentials.
const runtimeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:SystemDrive|ProgramFiles(?:\(x86\))?|ProgramW6432|CommonProgramFiles(?:\(x86\))?|CommonProgramW6432|ProgramData|ALLUSERSPROFILE|PROCESSOR_.*|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|USERNAME|USERDOMAIN|PUBLIC|PSModulePath)$/i.test(key),
));
const child = spawn(nodeExe, ["server.js"], {
  cwd: runtime,
  env: {
    ...runtimeEnv,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    ComSpec: join(system32, "cmd.exe"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    TEMP: home,
    TMP: home,
    PATH: [join(appRoot, "payload", "node"), process.env.PATH, system32].join(";"),
    HOSTNAME: host,
    PORT: port,
    CLAUDE_WEB_DESKTOP: "1",
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
child.stdout.on("data", (chunk) => output.push(chunk.toString()));
child.stderr.on("data", (chunk) => output.push(chunk.toString()));
const exited = once(child, "exit");
try {
  const endpoint = "http://" + host + ":" + port;
  let response;
  for (let i = 0; i < 120; ++i) {
    if (child.exitCode !== null) break;
    response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (response) break;
    await pause(150);
  }
  assert.equal(response?.status, 200);
  const html = await response.text();
  const scripts = new Set();
  const claude = await fetch(endpoint + "/claude");
  assert.equal(claude.status, 200);
  for (const [name, page] of [["index", html], ["claude", await claude.text()]]) {
    const seed = readFileSync(join(runtime, ".next", "server", "app", name + ".html"), "utf8");
    assert.ok(page === seed, name + " served stale HTML after installation");
    const assets = Array.from(page.matchAll(/src="(\/_next\/static\/[^"]+\.js)"/g), match => match[1]);
    assert.ok(assets.length, "No Next.js script tag in " + name);
    for (const asset of assets) scripts.add(asset);
  }
  for (const asset of scripts) {
    const res = await fetch(endpoint + asset);
    assert.equal(res.status, 200, asset);
    const disk = readFileSync(join(runtime, ".next", asset.slice("/_next/".length)));
    assert.ok(disk.equals(Buffer.from(await res.arrayBuffer())), "Stale asset " + asset);
  }
  assert.equal((await fetch(endpoint + "/icon.svg")).status, 200);
  assert.equal((await fetch(endpoint + "/api/claude")).status, 403);
  await verifyDesktopTerminal(endpoint, home);
  console.log("Windows packaged runtime, static assets, routes and API boundary OK");
} catch (error) {
  writeFileSync(log, output.join(""));
  console.error(output.join("").slice(-4000));
  throw error;
} finally {
  if (child.exitCode === null) {
    try {
      execFileSync(join(system32, "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore", windowsHide: true,
      });
    } catch {
      child.kill();
    }
  }
  const watchdog = setTimeout(() => {
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  }, 5000);
  await exited;
  clearTimeout(watchdog);
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
