// Run against our own production server only. A busy port must fail the suite.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
if (args.length && (process.platform !== "darwin" || args.length !== 2 || args[0] !== "--app" || !args[1])) {
  throw Error("Expected no arguments or --app <macOS app path>");
}
const resources = args.length ? resolve(args[1], "Contents/Resources") : null;
const command = resources ? join(resources, "bin/node") : process.execPath;
const entry = resources ? ["desktop-lifetime.mjs"]
  : [createRequire(import.meta.url).resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", "30142"];
const home = await mkdtemp(join(tmpdir(), "claude-browser-"));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC_|CLAUDE)/i.test(key))),
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, "roaming"),
  LOCALAPPDATA: join(home, "local"),
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
  ...(resources && {
    HOSTNAME: "127.0.0.1", PORT: "30142", CLAUDE_WEB_DESKTOP: "1", CLAUDE_WEB_APP_PID: String(process.pid),
  }),
};
const server = spawn(command, entry, {
  cwd: resources ? join(resources, "runtime") : process.cwd(),
  env, stdio: ["ignore", "pipe", "inherit"],
});
const exited = once(server, "exit");
const lines = createInterface({ input: server.stdout });
const startup = setTimeout(() => server.kill(), 60000);
try {
  await new Promise((resolve, reject) => {
    lines.on("line", (line) => {
      console.log(line);
      if (/Ready in/i.test(line)) resolve();
    });
    exited.then(() => reject(new Error("Next exited during startup")), reject);
  });
  clearTimeout(startup);
  for (const name of ["ui", "message-actions", "search-settings", "workspace", "directory", "permission-ui", "batch2", "home-links", "navigation", "turn-end", "long", "send-recovery", "p1", "stop"]) {
    console.log("Browser check", name);
    const check = spawn(process.execPath, [`scripts/claude-${name}-check.mjs`], {
      env: { ...process.env, CLAUDE_TEST_CHROMIUM: "1" }, stdio: "inherit", timeout: 180000,
    });
    const [code, signal] = await once(check, "exit");
    if (code !== 0 || server.exitCode !== null || server.signalCode) throw new Error(`${name} failed (${signal ?? code})`);
  }
} finally {
  clearTimeout(startup);
  server.kill();
  const force = setTimeout(() => server.kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(force);
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
}
