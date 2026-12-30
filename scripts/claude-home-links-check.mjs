// A desktop can start in the home directory. The catalog below uses an
// isolated stand-in, while validation, permission and file reads are real.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFilePathForApi } from "../lib/file-paths.ts";
import { installTaskWatch, launchBrowser } from "./browser-fixture.mjs";

const home = realpathSync(mkdtempSync(join(tmpdir(), "desk-home-links-")));
const origin = "http://127.0.0.1:30142";
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1450, height: 900 }, serviceWorkers: "block" });
  page.setDefaultTimeout(12000);
  const errors = [], validations = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (req) => {
    if (req.url().endsWith("/api/cwd/validate")) validations.push(req.postDataJSON());
  });
  const file = join(home, "笔记 100%.txt");
  const href = "~/笔记%20100%25.txt#L2";
  writeFileSync(file, "first line\nverified-home-link\nlast line\n");
  writeFileSync(join(home, "pic.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/HH8AAAAASUVORK5CYII=", "base64"));
  writeFileSync(join(home, "preview.md"), "[预览内跳转](" + href + ")\n");
  const sessions = ["aaaa", "bbbb"].map((key, i) => ({
    sessionId: "11111111-1111-4111-8111-11111111" + key,
    summary: "会话-" + i, cwd: home, lastModified: Date.now() - i,
  }));
  const messages = [
    { role: "user", text: "查看主目录链接" },
    { role: "assistant", text: "[主页文件](" + href + ")\n\n[相对文件](./笔记%20100%25.txt)\n\n[预览文档](~/preview.md)\n\n![测试图片](~/pic.png)" },
  ];
  await installTaskWatch(page);
  await page.route("**/api/claude**", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: url.pathname !== "/api/claude" ? { tasks: [] }
      : url.searchParams.has("id") ? { messages }
      : { defaultCwd: home, home, sessions } });
  });
  await page.goto(origin + "/claude#session=" + sessions[0].sessionId, { timeout: 60000 });
  const status = async () => (await page.request.get(origin + "/api/files/" + encodeFilePathForApi(file) +
    "?type=read&sessionId=" + sessions[0].sessionId)).status();
  const panel = page.locator("#file-panel");
  const link = (name) => page.getByRole("link", { name, exact: true });
  await link("主页文件").waitFor();
  await page.getByText(/无法加载媒体/).waitFor();
  assert.equal(await status(), 403);
  await link("主页文件").click();
  const denied = panel.getByText(/当前项目尚未授权/);
  await denied.waitFor();
  await panel.getByRole("button", { name: "重试" }).click();
  await denied.waitFor();
  await page.locator(".session-tree-main").filter({ hasText: "会话-1" }).click();
  await page.waitForFunction(() => document.querySelector("#file-panel").inert);
  await link("相对文件").click();
  await denied.waitFor();
  assert.equal(await status(), 403);
  assert.ok(validations.length >= 3 && validations.every((v) => v.requireAccess === true));
  await panel.getByRole("button", { name: "隐藏面板" }).click();
  await page.locator("main > header").getByRole("button", { name: "文件", exact: true }).click();
  await panel.locator(".sidebar-files-scroll").getByText("preview.md", { exact: true }).waitFor();
  assert.equal(await status(), 200);
  await page.waitForFunction(() => document.querySelector('img[alt="测试图片"]')?.naturalWidth === 1);
  await link("预览文档").click();
  await panel.getByRole("link", { name: "预览内跳转" }).click();
  await panel.getByText("verified-home-link", { exact: true }).first().waitFor();
  assert.ok(page.url().startsWith(origin + "/claude"));
  assert.deepEqual(errors, []);
  console.log("Home links use existing permissions across retries, same-cwd sessions and Markdown preview");
} finally {
  await browser.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
