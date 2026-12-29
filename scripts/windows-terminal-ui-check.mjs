// W09/W10 against the isolated production tray started by lifecycle.mjs.
// The file panel keeps the SSE connection. The separate detach test closes it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fixturePath, launchBrowser } from "./browser-fixture.mjs";

assert.equal(process.platform, "win32");
const version = process.env.CCW_WINDOWS_LONG_TEST;
assert.match(version, /^(5\.1|7)$/);
const server = Number(process.env.CCW_SERVER);
const tray = Number(process.env.CCW_TRAY);
assert.ok(Number.isSafeInteger(server) && server > 0 && Number.isSafeInteger(tray) && tray > 0);
const base = "http://127.0.0.1:30142";

// Compare process birth times as well as PIDs. Never signal a PID from the UI.
function snapshot() {
  const shell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const query = "Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate -ErrorAction Stop | " +
    "Select-Object Name,ProcessId,ParentProcessId,@{n='born';e={if ($_.CreationDate) { $_.CreationDate.ToString('o') }}} | ConvertTo-Json -Compress";
  const rows = JSON.parse(execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", query], {
    timeout: 15000, windowsHide: true, encoding: "utf8",
  }));
  return new Map(rows.map((row) => [row.ProcessId, row]));
}

const initial = snapshot();
assert.match(initial.get(tray)?.Name, /^Claude Code Web\.exe$/i);
assert.match(initial.get(server)?.Name, /^node\.exe$/i);
assert.equal(initial.get(server).ParentProcessId, tray);
const root = realpathSync.native(mkdtempSync(fixturePath("ccw-ui-")));
const a = join(root, "项目 甲"), b = join(root, "项目 乙");
const terminals = new Map();
const browser = await launchBrowser();
const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1800, height: 1050 }, serviceWorkers: "block" });
const top = (name) => page.locator("main > header").getByRole("button", { name, exact: true });
const panel = page.locator("#file-panel");
const terminal = panel.locator(".terminal-panel:visible");
const screen = terminal.locator(".xterm-rows");
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

async function read(pattern) {
  const deadline = performance.now() + 30000;
  do {
    const text = (await screen.textContent()).replace(/\s/g, "");
    const match = text.match(pattern);
    if (match) return match;
    await delay(100);
  } while (performance.now() < deadline);
  throw Error("Missing terminal output " + pattern);
}

async function input(line) {
  await terminal.locator(".terminal-status-dot.is-ready").waitFor();
  await terminal.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(line);
  await page.keyboard.press("Enter");
}

async function project(cwd) {
  await page.getByLabel("项目绝对路径").fill(cwd);
  await top("终端").click();
  await terminal.locator(".terminal-status-dot.is-ready").waitFor();
  // Tabs use forward slashes on Windows. Compare the native absolute paths.
  assert.equal(normalize(await terminal.locator(".terminal-panel-path").getAttribute("title")), cwd);
}

async function identify(label, cwd) {
  await read(/PS.*>/);
  await input('Write-Output ((Get-Location).Path + "-" + [char]0x4e2d + [char]0x6587 + " OK-' + label + '-" + $PID + "-" + $PSVersionTable.PSVersion)');
  const [output, pid, ps] = await read(new RegExp("中文OK-" + label + "-(\\d+)-(\\d+\\.\\d+\\.\\d+)"));
  const text = (await screen.textContent()).replace(/\s/g, "");
  assert.ok(text.includes(cwd.replace(/\s/g, "") + "-" + output), "Wrong working directory");
  assert.ok(ps.startsWith(version + "."));
  const table = snapshot();
  const shell = table.get(Number(pid));
  const guard = table.get(shell.ParentProcessId);
  assert.match(shell.Name, version === "7" ? /^pwsh\.exe$/i : /^powershell\.exe$/i);
  assert.match(guard.Name, /^TerminalHost\.exe$/i);
  assert.equal(guard.ParentProcessId, server);
  assert.deepEqual(table.get(server), initial.get(server));
  assert.deepEqual(table.get(tray), initial.get(tray));
  assert.ok(shell.born && guard.born && shell.born >= guard.born);
  console.log("W09", label, ps, { guard, shell });
  return shell;
}

async function foreground(label, shell) {
  await input("powershell.exe -NoProfile -Command 'Write-Output (''" + label + "-''+$PID+''-started''); Start-Sleep 150; Write-Output (''finished-''+$PID)'");
  const [, pid] = await read(new RegExp(label + "-(\\d+)-started"));
  const child = snapshot().get(Number(pid));
  assert.match(child.Name, /^powershell\.exe$/i);
  assert.equal(child.ParentProcessId, shell.ProcessId);
  assert.ok(child.born && child.born >= shell.born);
  console.log("W10", label, child);
  return child;
}

try {
  mkdirSync(a);
  mkdirSync(b);
  await page.route(/\/api\/claude(?:\?.*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.abort();
    return route.fulfill({ json: { defaultCwd: a, sessions: [], models: ["sonnet"], defaultModel: "sonnet" } });
  });
  await page.route("**/api/claude/runtime**", (route) => route.fulfill({
    json: { models: [{ value: "sonnet", displayName: "sonnet" }], sources: {}, warnings: [], auth: "gateway" },
  }));
  await page.route("**/api/terminal", (route) => {
    const { id, cwd } = route.request().postDataJSON();
    if (typeof cwd !== "string" || ![a, b].includes(normalize(cwd)) || !/^[a-f0-9]{32}$/.test(id)) return route.abort();
    terminals.set(id, cwd);
    return route.continue();
  });
  await page.goto(base + "/claude");
  await page.locator('[aria-label="同步在线"]').waitFor();
  await project(a);
  const first = await identify("first", a);
  await terminal.getByTitle("在此文件夹中新建终端").click();
  await page.waitForFunction(() => document.querySelectorAll(".terminal-status-dot.is-ready").length === 2);
  const second = await identify("second", a);
  assert.notEqual(first.ProcessId, second.ProcessId);
  await top("终端").click();
  await project(b);
  await identify("other", b);
  await top("终端").click();
  await project(a);
  await read(new RegExp("中文OK-second-" + second.ProcessId + "-"));
  const tabs = panel.getByRole("tab");
  assert.equal(await tabs.count(), 2);
  await tabs.first().click();
  await read(new RegExp("中文OK-first-" + first.ProcessId + "-"));
  assert.deepEqual(await identify("restored", a), first);
  await input("exit");
  await terminal.locator(".terminal-status-dot.is-exited").waitFor();
  await terminal.getByTitle("重启终端").click();
  const shell = await identify("restart", a);
  assert.notDeepEqual(shell, first);
  assert.equal(terminals.size, 4);

  const task = await foreground("long", shell);
  await top("文件").click();
  await terminal.waitFor({ state: "hidden" });
  const start = performance.now();
  await delay(125000);
  assert.deepEqual(snapshot().get(task.ProcessId), task);
  console.log("W10 running at ms", Math.round(performance.now() - start));
  await delay(Math.max(0, 155000 - (performance.now() - start)));
  await top("终端").click();
  await read(new RegExp("finished-" + task.ProcessId + "(?!\\d)"));
  assert.notDeepEqual(snapshot().get(task.ProcessId), task);
  assert.equal(await tabs.count(), 2);
  const interrupt = await foreground("interrupt", shell);
  await terminal.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("Control+c");
  await read(new RegExp("interrupt-" + interrupt.ProcessId + ".*PS.*>"));
  assert.notDeepEqual(snapshot().get(interrupt.ProcessId), interrupt);
  assert.deepEqual(await identify("resumed", a), shell);
  assert.deepEqual(errors, []);
  console.log("W09/W10 passed on PowerShell", version);
} catch (error) {
  console.error("Terminal panel", (await panel.innerText({ timeout: 1000 }).catch(() => "")).slice(-1200));
  throw error;
} finally {
  await browser.close();
  for (const [id, cwd] of terminals) {
    const response = await fetch(base + "/api/terminal/" + id + "?" + new URLSearchParams({ cwd }), {
      method: "DELETE", signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200);
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
