// Exercise the real local file, Git and PTY endpoints. Never submit a prompt.
import assert from "node:assert/strict";
import { launchBrowser } from "./browser-fixture.mjs";
import { rmSync, mkdtempSync, realpathSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "claude-workspace-")));
const terminalKey =
  "claude:terminals:" + (process.platform === "win32" ? "resolved:" + realpathSync.native(cwd).replace(/\\/g, "/") : cwd);
process.once("exit", () => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd });
git("init", "-q");
writeFileSync(join(cwd, "example.txt"), "original-text\n");
git("add", "example.txt");
git(
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.invalid",
  "commit",
  "--no-gpg-sign",
  "-qm",
  "fixture",
);
writeFileSync(join(cwd, "example.txt"), "original-text\nupdated-text\n");
writeFileSync(join(cwd, "other file.md"), "preview-text\n");
writeFileSync(join(cwd, "denied.html"), "<p>sourceFixture</p><script>window.executed = true</script>");
const browser = await launchBrowser();
const page = await browser.newPage({
  locale: "zh-CN",
  viewport: { width: 1450, height: 900 },
  serviceWorkers: "block",
});
const errors = [];
page.on("console", (m) => {
  if (m.location().url.includes("type=html-preview") && m.text().includes("403")) return;
  if (m.location().url.includes("/api/terminal/") && m.text().includes("404")) return;
  if (m.type() === "error") errors.push(m.text().slice(0, 80));
});
page.on("pageerror", (e) => {
  errors.push(e.name);
  console.log(e.name, e.message.slice(0, 150));
});
page.on("response", (res) => {
  if (res.status() >= 400) console.log(res.status(), new URL(res.url()).pathname);
});
page.setDefaultTimeout(12000);
const panel = page.locator("#file-panel");
const top = (name) => page.locator("main > header").getByRole("button", { name, exact: true });
const button = (name) => page.getByRole("button", { name, exact: true });
try {
  const sent = [];
  // Watch can refresh history as soon as the streamed session gets an ID.
  // Return the same accepted turns and usage even on an immediate refresh.
  const id = "00000000-0000-4000-8000-000000000000";
  const answer = "已检查引用的文件。接下来可以在 Git Diff 中核对修改。";
  const usage = { used: 5800, total: 200000, model: "opus" };
  const messages = [];
  await page.route("**/api/claude/runtime**", (route) =>
    route.fulfill({
      json: {
        models: [{ value: "opus", displayName: "opus", supportedEffortLevels: ["low", "medium"] }],
        sources: { model: "user" },
        warnings: [],
        version: "2.1.358",
        auth: "gateway",
      },
    }),
  );
  // Keep real watch events and verify the installed sync transport. History
  // belongs to our synthetic session, never to the local user's projects.
  await page.route(/\/api\/claude(?:\?.*)?$/, (route) => {
    if (new URL(route.request().url()).searchParams.has("id"))
      return route.fulfill({ json: { messages, usage: sent.length ? usage : undefined } });
    if (route.request().method() === "POST") {
      sent.push(route.request().postDataJSON());
      messages.push({ role: "user", text: sent.at(-1).prompt }, { role: "assistant", text: answer });
      const events = [
        { id, cwd },
        { delta: answer },
        { usage, done: true },
      ];
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: events.map((e) => JSON.stringify(e)).join("\n") + "\n",
      });
    }
    return route.fulfill({
      json: {
        version: "2.1.358",
        defaultCwd: cwd,
        sessions: sent.length ? [{ sessionId: id, cwd, summary: "测试", lastModified: 1000 }] : [],
        models: ["sonnet", "opus", "haiku"],
        defaultModel: "sonnet",
        defaultEffort: "high",
      },
    });
  });
  await page.goto("http://127.0.0.1:30142/claude", { timeout: 90000 });
  await page.locator('[aria-label="同步在线"]').waitFor();
  await button("模型").click();
  await page.getByText("opus", { exact: true }).first().click();
  await page.getByLabel("Effort", { exact: true }).selectOption("medium");
  await button("启用工具").click();
  await button("信任并启用工具").click();
  const modes = page.getByLabel("会话权限模式");
  assert.equal(await modes.inputValue(), "strict");
  await modes.selectOption("acceptEdits");
  page.once("dialog", (d) => d.dismiss());
  await modes.selectOption("bypassPermissions");
  assert.equal(await modes.inputValue(), "acceptEdits");
  await button("Plan Mode").click();
  assert.equal(await modes.inputValue(), "plan");
  await button("Plan Mode").click();
  assert.equal(await modes.inputValue(), "acceptEdits");
  await button("Plan Mode").click();
  assert.equal(await button("Plan Mode").getAttribute("aria-pressed"), "true");
  console.log("Model, effort, plan, watch connected");
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("分析 @other");
  await page.getByLabel("引用文件").getByText("other file.md", { exact: true }).first().waitFor();
  await input.press("Enter");
  assert.equal((await input.inputValue()).trim(), '分析 @"other file.md"');
  console.log("@ file inserted");
  await top("文件").click();
  await panel.getByText("example.txt", { exact: true }).first().click();
  await panel.getByText("updated-text", { exact: true }).first().waitFor();
  console.log("file preview");
  await page.route("**/api/files/**type=html-preview*", (route) =>
    route.fulfill({ status: 403, json: { error: "fixture denied" } }),
  );
  await panel.getByText("denied.html", { exact: true }).first().click();
  await panel.getByText(/HTML 预览失败.*fixture denied/).waitFor();
  await panel.getByText("sourceFixture", { exact: false }).first().waitFor();
  assert.equal(await panel.locator("iframe[srcdoc]").count(), 0);
  console.log("Denied HTML preview returned to source with a reason");
  await top("Git Diff").click();
  await panel.locator(".sidebar-files-scroll").getByText("example.txt", { exact: true }).first().click();
  await panel.getByText("original-text", { exact: false }).first().waitFor();
  await panel.getByLabel("3 个变更文件，新增 3 行，删除 0 行", { exact: true }).waitFor();
  console.log("git diff");
  await panel.getByRole("button", { name: "编辑", exact: true }).click();
  const editor = panel.locator("textarea.file-text-editor");
  await editor.fill("edited-from-diff\nupdated-text\n");
  await panel.getByRole("button", { name: "保存", exact: true }).click();
  await editor.waitFor({ state: "detached" });
  assert.equal(readFileSync(join(cwd, "example.txt"), "utf8"), "edited-from-diff\nupdated-text\n");
  await panel.getByText("edited-from-diff", { exact: false }).first().waitFor();
  await panel.getByLabel("3 个变更文件，新增 4 行，删除 1 行", { exact: true }).waitFor();
  console.log("Git save refreshed both the diff and project line counts");
  await button("发送").click();
  await page.getByText("已检查引用的文件。接下来可以在 Git Diff 中核对修改。").waitFor();
  assert.deepEqual(sent, [
    { cwd, model: "opus", effort: "medium", trusted: true, plan: true, prompt: '分析 @"other file.md"' },
  ]);
  await page.getByText(/上下文 .*2\.9%/).waitFor();
  await page
    .locator("main > header button")
    .first()
    .evaluate((el) => el.blur());
  await page.waitForTimeout(400);
  if (process.env.UI_CAPTURE) await page.screenshot({ path: process.env.UI_CAPTURE });
  await top("终端").click();
  await panel.locator(".terminal-status-dot.is-ready").waitFor({ timeout: 30000 });
  const term = panel.locator(".xterm-helper-textarea").first();
  await term.focus();
  await page.keyboard.type(
    process.platform === "win32" ? "echo verified > ./pty-check.txt" : "printf verified > ./pty-check.txt",
  );
  await page.keyboard.press("Enter");
  for (let i = 0; i < 60 && !existsSync(join(cwd, "pty-check.txt")); i++) await page.waitForTimeout(100);
  assert(existsSync(join(cwd, "pty-check.txt")));
  await top("文件").click();
  await top("终端").click();
  await term.focus();
  await page.keyboard.type("exit");
  await page.keyboard.press("Enter");
  await panel.locator(".terminal-status-dot.is-exited").waitFor();
  await panel.getByTitle("重启终端").click();
  await panel.locator(".terminal-status-dot.is-ready").waitFor();
  const activeTerminalId = await page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key)).tabs[0].id,
    terminalKey,
  );
  let reconnectGets = 0;
  const reconnectRoute = new RegExp(`/api/terminal/${activeTerminalId}(?:\\?|$)`);
  const reconnectHandler = (route) => {
    const method = route.request().method();
    if (method === "POST" && route.request().postDataJSON()?.type === "input") {
      return route.fulfill({ status: 404, json: { error: "Terminal expired or closed" } });
    }
    if (method === "GET") {
      reconnectGets += 1;
      return route.fulfill({ status: 404, json: { error: "Terminal expired or closed" } });
    }
    return route.continue();
  };
  await page.route(reconnectRoute, reconnectHandler);
  await term.focus();
  await page.keyboard.type("reconnect-check");
  await page.keyboard.press("Enter");
  await panel.locator(".terminal-status-dot.is-error").waitFor();
  await panel.getByRole("button", { name: "重新连接终端" }).click();
  await panel.locator(".terminal-status-dot.is-ready").waitFor({ timeout: 30000 });
  assert.equal(reconnectGets, 0);
  await page.unroute(reconnectRoute, reconnectHandler);
  console.log("Terminal reconnect recreated through POST, not a GET 404 loop");
  for (const count of [2, 3]) {
    await panel.getByRole("button", { name: "在此文件夹中新建终端" }).click();
    await page.waitForFunction((n) => document.querySelectorAll(".terminal-status-dot.is-ready").length === n, count);
  }
  const closeTabs = panel.getByTitle("终止终端");
  assert.equal(await closeTabs.count(), 3);
  await closeTabs.evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  await panel.waitFor({ state: "hidden" });
  await page.waitForFunction((key) => JSON.parse(sessionStorage.getItem(key))?.tabs.length === 0, terminalKey);
  console.log("PTY restart, multi-close and last-tab dismissal passed");
  assert.equal(await input.isEditable(), true);
  await modes.selectOption("acceptEdits");
  await page.waitForFunction(
    () => document.querySelector('select[aria-label="Effort"]')?.options.length === 3,
  );
  await page.getByLabel("工具预设").selectOption("readonly");
  await input.fill("test");
  assert.equal(await button("发送").isEnabled(), true);
  await button("发送").click();
  await page.waitForFunction(() => document.querySelector('[aria-label="发送"]'));
  assert.equal(sent.at(-1).permissionMode, "acceptEdits");
  assert.equal(sent.at(-1).plan, undefined);
  assert.equal(sent.at(-1).toolPreset, "readonly");
  console.log("PTY command, cwd, permissions and tab restore");
  assert.deepEqual(errors, []);
} catch (e) {
  console.log("Panel text", (await panel.innerText({ timeout: 1000 }).catch(() => "")).slice(0, 350));

  throw e;
} finally {
  await browser.close();
}
