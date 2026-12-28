// Browser regression check for batch 2: chat file links, Windows backslash
// Markdown links, copied resume command, Windows @ mentions and path display.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "claude-batch2-")));
process.once("exit", () => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
mkdirSync(join(cwd, "sub"));
mkdirSync(join(cwd, "my dir"));
writeFileSync(join(cwd, "sub", "note.txt"), "chat link content\n");
writeFileSync(join(cwd, "my file.txt"), "spaced file content\n");
writeFileSync(join(cwd, "my dir", "with space.txt"), "quoted mention content\n");
writeFileSync(
  join(cwd, "sub", "pic.png"),
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/HH8AAAAASUVORK5CYII=", "base64"),
);

const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const windows = process.platform === "win32";
const other = realpathSync(mkdtempSync(join(tmpdir(), windows ? "claude-other-" : "claude-other\\literal-")));
process.once("exit", () => rmSync(other, { recursive: true, force: true, maxRetries: 3 }));
writeFileSync(join(other, "other.txt"), "other project\n");
const quotedFile = 'literal "quote"\\tail.txt';
if (!windows) writeFileSync(join(cwd, quotedFile), "literal name\n");
const spacedPath = join(cwd, "my file.txt");
const history = [
  { role: "user", text: "看看这些文件" },
  {
    role: "assistant",
    text: `[相对链接](sub/note.txt)\n\n[反斜杠链接](<${spacedPath}>)\n\n![图片](sub/pic.png)`,
  },
];
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1450, height: 900 }, serviceWorkers: "block" });
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
page.setDefaultTimeout(12000);
try {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { window.lastCopied = text; } },
    });
    const originalFetch = window.fetch;
    window.fetch = async (resource, init) => {
      const url = new URL(resource instanceof Request ? resource.url : resource, location.href);
      if (url.pathname !== "/api/claude/watch") return originalFetch(resource, init);
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"ready":true,"tasks":[]}\n'));
          init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
        },
      });
      return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } });
    };
  });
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
  await page.route(/\/api\/claude(?:\?.*)?$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.searchParams.has("id")) {
      const messages = url.searchParams.get("id") === otherId ? [{ role: "user", text: "第二项目消息" }] : history;
      return route.fulfill({ json: { messages } });
    }
    if (request.method() === "POST")
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: JSON.stringify({ id, cwd, delta: "完成", usage: { used: 1, total: 100, model: "opus" }, done: true }) + "\n",
      });
    return route.fulfill({
      json: {
        version: "2.1.358",
        defaultCwd: cwd,
        sessions: [
          { sessionId: id, summary: "链接测试会话", cwd, lastModified: Date.now() },
          { sessionId: otherId, summary: "第二项目会话", cwd: other, lastModified: Date.now() - 10000 },
        ],
        models: ["sonnet", "opus"],
        defaultModel: "sonnet",
        defaultEffort: "high",
        tasks: [],
        uiState: { pinned: [], archived: [] },
      },
    });
  });

  await page.goto("http://127.0.0.1:30142/claude", { timeout: 90000 });
  await page.locator('[aria-label="同步在线"]').waitFor();
  for (const project of [cwd, other]) {
    const group = page.locator(".session-tree-group-name").filter({ hasText: basename(project) });
    assert.equal(await group.textContent(), basename(project));
  }
  await page.locator(".session-tree-main").filter({ hasText: "链接测试会话" }).click();
  await page.getByText("看看这些文件").waitFor();
  await page.getByRole("link", { name: "相对链接" }).waitFor();

  const panel = page.locator("#file-panel");
  // Hold the panel's directory validation until the user has changed projects.
  const validation = Promise.withResolvers();
  await page.route("**/api/cwd/validate", (route) => validation.resolve(route), { times: 1 });
  const pending = page.waitForRequest("**/api/cwd/validate");
  await page.getByRole("link", { name: "相对链接" }).click();
  await pending;
  await page.locator(".session-tree-main").filter({ hasText: "第二项目会话" }).click();
  await page.getByText("第二项目消息", { exact: true }).first().waitFor();
  await (await validation.promise).fulfill({ json: { success: true, cwd } });
  await page.locator("main > header").getByRole("button", { name: "文件", exact: true }).click();
  await panel.locator(".sidebar-files-scroll").getByText("other.txt", { exact: true }).waitFor();
  assert.equal(await panel.getByText("note.txt", { exact: true }).count(), 0);
  await switchProject("链接测试会话", "看看这些文件", "my file.txt");
  assert.equal(await panel.getByText("chat link content", { exact: true }).count(), 0);
  console.log("Switching projects cancels a file link awaiting directory validation");

  // Relative Markdown link opens the file inside the app viewer.
  await page.getByRole("link", { name: "相对链接" }).click();
  await panel.getByText("chat link content").first().waitFor();
  // Backslash Windows path (or native path) in Markdown also opens in the viewer.
  await page.getByRole("link", { name: "反斜杠链接" }).click();
  await panel.getByText("spaced file content").first().waitFor();
  // Relative Markdown image is served through the file API with the session cwd.
  const imageSrc = await page.locator('img[alt="图片"]').getAttribute("src");
  assert.ok(imageSrc?.startsWith("/api/files/"), imageSrc ?? "missing src");
  assert.ok(imageSrc.includes("type=read"), imageSrc);

  // Copied resume command matches the browser's platform.
  await page.getByRole("button", { name: "复制续聊命令" }).click();
  const copied = await page.evaluate(() => window.lastCopied);
  const expected = windows
    ? `Set-Location -LiteralPath '${cwd}'; claude --resume '${id}'`
    : `cd -- ${cwd} && claude --resume ${id}`;
  assert.equal(copied, expected);

  // Windows backslash @ path browsing and quoted insertion keep single backslashes.
  if (windows) {
    const input = page.getByLabel("消息", { exact: true });
    await input.fill("@.\\sub\\");
    const option = page.getByRole("option").filter({ hasText: "note.txt" });
    await option.first().waitFor();
    await option.first().click();
    assert.equal(await input.inputValue(), "@.\\sub\\note.txt ");

    await input.fill('@".\\my dir\\');
    const spaced = page.getByRole("option").filter({ hasText: "with space.txt" });
    await spaced.first().waitFor();
    await spaced.first().click();
    const value = await input.inputValue();
    assert.equal(value, '@".\\my dir\\with space.txt" ');
    assert.equal(value.includes("\\\\"), false);
  } else {
    const input = page.getByLabel("消息", { exact: true });
    await input.fill("@literal");
    await page.getByRole("option").filter({ hasText: "literal" }).first().click();
    assert.equal(await input.inputValue(), "@" + JSON.stringify(quotedFile) + " ");
    await input.fill("");
  }
  // A consumed click must not replay when the file panel remounts in B or back in A.
  async function switchProject(summary, message, entry) {
    await page.locator(".session-tree-main").filter({ hasText: summary }).click();
    await page.getByText(message, { exact: true }).first().waitFor();
    if (await panel.evaluate((el) => el.inert)) {
      await page.locator("main > header").getByRole("button", { name: "文件", exact: true }).click();
    }
    await panel.locator(".sidebar-files-scroll").getByText(entry, { exact: true }).first().waitFor();
    assert.equal(await panel.getByText("spaced file content", { exact: true }).count(), 0);
  }
  await switchProject("第二项目会话", "第二项目消息", "other.txt");
  assert.equal(await panel.getByText("my file.txt", { exact: true }).count(), 0);
  await switchProject("链接测试会话", "看看这些文件", "my file.txt");
  await page.getByRole("link", { name: "相对链接" }).click();
  await panel.getByText("chat link content").first().waitFor();
  console.log("File link consumed once across A/B/A, new click still opens");
  assert.deepEqual(pageErrors, []);
  console.log("Chat file links, backslash Markdown, resume command, Windows @ paths and project names passed");
} finally {
  await browser.close();
}
