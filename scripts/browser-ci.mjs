// Run against our own production server only. A busy port must fail the suite.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { assertDesktopStop, stopServer } from "../packaging/macos/check-stop.mjs";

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
let shutdown, desktopBrowser;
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
  // Keep a real subscription and its reconnect loop alive until the packaged
  // server exits. Closing the page first conceals keep-alive shutdown bugs.
  if (resources) {
    const { chromium } = await import("playwright");
    desktopBrowser = await chromium.launch();
    const page = await desktopBrowser.newPage({ locale: "zh-CN" });
    await page.goto("http://127.0.0.1:30142/", { waitUntil: "domcontentloaded" });
    await page.getByLabel("同步在线", { exact: true }).first().waitFor({ state: "attached" });
    console.log("Desktop watch online, keeping the page open through shutdown");
  }
} finally {
  clearTimeout(startup);
  try {
    shutdown = await stopServer(server, exited, 5000);
    if (resources) console.log("Desktop shutdown", shutdown);
  } finally {
    await desktopBrowser?.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
if (resources) assertDesktopStop(shutdown);
