// Browser regression test. Intercept every Claude request, including POST.
import assert from "node:assert/strict";
import { launchBrowser, fixturePath } from "./browser-fixture.mjs";

const browser = await launchBrowser();
const id = "00000000-0000-4000-8000-000000000000";
const cwd = fixturePath("claude-ui-test");
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(10000);
  const requests = [];
  let sessions = [{ sessionId: id, summary: "模拟对话", cwd, lastModified: Date.now() }];
  const fork = id.slice(0, -1) + "1";
  const errors = [];
  const compact =
    'Compacted PostCompact [if [ -x "$HOME/hook" ]; then echo **ok** 2>&1; fi] completed successfully: {}';
  const literal = "Diagnostic: [log](https://example.invalid) **error**";
  const usage = "  Estimated cost:        $0.0000\n  Model:                 **opus**\n";
  const long = "  Literal [link](https://example.invalid)\n".repeat(40);
  const failure = "SessionStart [example] failed: " + "x".repeat(1300);
  const dsmlLeak = [
    "",
    "",
    '<\uFF5CDSML\uFF5C invoke name="Read">',
    '<\uFF5CDSML\uFF5C parameter name="file_path">a.txt</\uFF5CDSML\uFF5C parameter>',
    '</\uFF5CDSML\uFF5C invoke>',
    '</\uFF5CDSML\uFF5C calls>',
  ].join("\n");
  page.on("pageerror", (e) => errors.push(e.name));
  // A finite route.fulfill body disconnects useClaudeSync immediately. Keep
  // this synthetic watch open until the caller aborts, including after resume.
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (resource, init) => {
      const url = new URL(resource instanceof Request ? resource.url : resource, location.href);
      if (url.pathname !== "/api/claude/watch") return original(resource, init);
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"ready":true,"tasks":[]}\n'));
          init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
        },
      });
      return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } });
    };
  });
  await page.route("**/api/claude**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/claude/runtime")
      return route.fulfill({
        json: { models: [], sources: {}, warnings: [], version: "test", auth: "gateway" },
      });
    if (!["/api/claude", "/api/claude/session"].includes(url.pathname)) return route.fulfill({ json: {} });
    if (req.method() === "POST") {
      if (req.url().endsWith("/session")) {
        const body = req.postDataJSON();
        if (body.action === "rename") sessions[0].summary = body.title;
        if (body.action === "export") return route.fulfill({ body: "mock" });
        if (body.action === "fork") sessions.push({ ...sessions[0], sessionId: fork, summary: "新分支" });
        if (body.action === "delete") {
          assert.equal(body.confirmId, fork);
          sessions = sessions.filter((t) => t.sessionId !== body.id);
        }
        return route.fulfill({ json: { id: body.action === "fork" ? fork : body.id } });
      }
      requests.push(req.postDataJSON());
      const events = [
        { id, cwd },
        { delta: literal, commandOutput: true, commandError: true },
        { delta: "## Streamed Context", commandOutput: true, commandName: "context" },
        { delta: "回复" },
        { delta: "成功" },
        { delta: dsmlLeak.slice(0, 23) },
        { delta: dsmlLeak.slice(23) },
        { done: true, id },
      ];
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: events.map((e) => JSON.stringify(e)).join("\n") + "\n",
      });
    }
    if (new URL(req.url()).searchParams.has("id")) {
      return route.fulfill({
        json: {
          messages: [
            { role: "user", text: "上次提问" },
            { role: "assistant", text: dsmlLeak },
            { role: "assistant", text: compact, commandOutput: true },
            {
              role: "assistant",
              text: "SessionStart [example] completed successfully: {}\n",
              commandOutput: true,
            },
            { role: "assistant", text: failure, commandOutput: true },
            { role: "assistant", text: usage, commandOutput: true, commandName: "usage" },
            {
              role: "assistant",
              text: "## Context Usage\n\n**Model:** opus",
              commandOutput: true,
              commandName: "context",
            },
            { role: "assistant", text: long, commandOutput: true, commandName: "demo" },
            {
              role: "assistant",
              text: "",
              tool: {
                id: "edit1",
                name: "Edit",
                input: { file_path: "src/app.ts", old_string: "let n = 1;", new_string: "let n = 2;" },
                output: "Updated",
                status: "done",
              },
            },
          ],
        },
      });
    }
    return route.fulfill({
      json: {
        version: "test",
        defaultCwd: cwd,
        sessions,
      },
    });
  });
  const origin = "http://127.0.0.1:30142";
  await page.goto(origin + "/claude");
  await page.getByLabel("搜索会话").waitFor();
  assert.equal(page.url(), origin + "/claude");
  await page.goto(origin + "/");
  await page.getByLabel("搜索会话").fill("claude-ui-test");
  assert.equal(page.url(), origin + "/");
  await page.locator(".session-tree-main").click();
  await page.getByText("上次提问").waitFor();
  const dsmlNotice = "模型返回了无法解析的 DSML 工具调用（Read），这些调用没有执行。请重试，或切换模型。";
  await page.getByText(dsmlNotice, { exact: true }).waitFor();
  assert.equal((await page.locator(".chat-transcript").innerText()).includes("<｜DSML｜"), false);
  await page.getByLabel("同步在线", { exact: true }).waitFor();
  const summary = page.getByText("上下文已压缩 · PostCompact 执行成功", { exact: true });
  await summary.waitFor();
  const output = page.getByText(compact, { exact: true }).first();
  assert.equal(await output.isVisible(), false);
  await summary.click();
  await output.waitFor();
  assert.equal(await output.locator("strong,a").count(), 0);
  await page.getByText("SessionStart 执行成功", { exact: true }).waitFor();
  await page.getByText(failure, { exact: true }).waitFor();
  const columns = page.locator("pre").filter({ hasText: "Estimated cost:" });
  assert.equal(await columns.textContent(), usage);
  assert.equal(await columns.locator("strong").count(), 0);
  await page.getByRole("heading", { name: "Context Usage" }).first().waitFor();
  await page.locator("strong").filter({ hasText: "Model:" }).first().waitFor();
  const longSummary = page.locator("summary").filter({ hasText: "/demo 输出" });
  const longText = page.locator("pre").filter({ hasText: "Literal [link]" });
  assert.equal(await longText.isVisible(), false);
  // Exercise the existing copy action without changing the user's clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.lastCopied = text;
        },
      },
    });
  });
  async function checkOriginal(expected) {
    const summary = page.getByText("查看模型原文", { exact: true }).last();
    const details = summary.locator("..");
    await summary.click();
    assert.equal(await details.locator("pre").textContent(), expected);
    await details.getByRole("button", { name: "复制原文" }).click();
    assert.equal(await page.evaluate(() => window.lastCopied), expected);
    await summary.click();
  }
  await checkOriginal(dsmlLeak);
  await longSummary.hover();
  await longSummary.locator('xpath=ancestor::*[@data-message-role="assistant"]').getByRole("button").click();
  assert.equal(await page.evaluate(() => window.lastCopied), long);
  await longSummary.click();
  await longText.waitFor();
  assert.equal(await longText.textContent(), long);
  assert.equal(await longText.locator("a").count(), 0);
  await longSummary.click();
  console.log("Hook folding, literal columns, context Markdown, long output and full copy passed");
  await page.locator("[data-claude-status=done] button[aria-expanded]").click();
  await page.getByText("Updated", { exact: true }).waitFor();
  await page.locator("textarea").fill("继续");
  await page.locator("textarea").press("Enter");
  await page.getByText("回复成功", { exact: true }).waitFor();
  assert.equal((await page.locator(".chat-transcript").innerText()).includes("<｜DSML｜"), false);
  await checkOriginal("回复成功" + dsmlLeak);
  console.log("History and split DSML deltas keep readable notices and literal original copies");
  await page.getByRole("heading", { name: "Streamed Context", exact: true }).first().waitFor();
  const errorText = page.getByText(literal, { exact: true }).first();
  await errorText.waitFor();
  assert.equal(await errorText.getAttribute("data-command-error"), "true");
  assert.equal(await errorText.locator("a,strong").count(), 0);
  assert.deepEqual(requests, [{ id, cwd, trusted: false, prompt: "继续" }]);
  const row = page.locator(".session-tree-main");
  const option = async (label, locator = row) => {
    await locator.click({ button: "right" });
    await page.getByText(label, { exact: true }).click();
  };
  await option("重命名");
  await page.getByLabel("会话名称").fill("已改名");
  await page.getByText("保存", { exact: true }).click();
  await row.filter({ hasText: "已改名" }).waitFor();
  for (const [label, ext] of [
    ["导出 Markdown", ".md"],
    ["导出 JSON", ".json"],
  ]) {
    const download = page.waitForEvent("download");
    await option(label);
    assert.ok((await download).suggestedFilename().endsWith(ext));
  }
  await option("创建分支");
  await page.waitForURL((u) => u.hash.includes(fork));
  await option("删除会话…", row.filter({ hasText: "新分支" }));
  await page.getByText("确认删除", { exact: true }).click();
  await page.waitForURL((u) => !u.hash);
  await row.filter({ hasText: "新分支" }).waitFor({ state: "hidden" });
  await row.click();
  await page.getByText("上次提问").waitFor();
  for (const type of ["paste", "drop"]) {
    await page.locator("textarea").evaluate((el, type) => {
      const data = new DataTransfer();
      const bytes = Uint8Array.from(
        atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/HH8AAAAASUVORK5CYII="),
        (c) => c.charCodeAt(0),
      );
      data.items.add(new File([bytes], type + ".png", { type: "image/png" }));
      el.dispatchEvent(
        type === "paste"
          ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
          : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
      );
    }, type);
    await page.getByLabel("移除 " + type + ".png").waitFor();
  }
  await page.getByLabel("移除 paste.png").click();
  async function attach(files) {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "添加附件" }).click();
    await (await chooser).setFiles(files);
  }
  await attach([
    { name: "说明.txt", mimeType: "text/plain", buffer: Buffer.from("中文附件") },
    { name: "guide.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF") },
  ]);
  await page.getByLabel("移除 说明.txt").waitFor();
  await page.getByLabel("移除 guide.pdf").waitFor();
  await attach(Array.from({ length: 11 }, (_, i) => ({
    name: "overflow-" + i + ".txt", mimeType: "text/plain", buffer: Buffer.from("test"),
  })));
  const limit = page.getByRole("alert").filter({ hasText: "单次最多发送 10 个附件" });
  await limit.getByLabel("关闭").click();
  await page.getByLabel("发送", { exact: true }).click();
  await page.getByText("回复成功").first().waitFor();
  const files = requests.at(-1).attachments;
  assert.deepEqual(files.map((file) => [file.name, file.mimeType]), [
    ["drop.png", "image/png"], ["说明.txt", "text/plain"], ["guide.pdf", "application/pdf"],
  ]);
  assert.equal(Buffer.from(files[1].data, "base64").toString(), "中文附件");
  console.log("Session actions, downloads, paste, drop, mixed file picker and attachment limit passed");
  if (process.env.UI_CAPTURE) await page.screenshot({ path: process.env.UI_CAPTURE });
  assert.deepEqual(errors, []);
  await page.getByRole("button", { name: "启用工具", exact: true }).click();
  await page.getByRole("button", { name: "信任并启用工具", exact: true }).click();
  await page.reload();
  await page.getByText("上次提问").waitFor();
  assert.equal(page.url(), origin + "/#session=" + id);
  await page.getByRole("button", { name: "启用工具", exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 840 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByText("新建", { exact: true }).click();
  await page.setViewportSize({ width: 390, height: 840 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
  console.log("Mock session search, resume, streamed text, new chat and mobile width passed");
} finally {
  await browser.close();
}
