// A desktop can start in the home directory. The catalog below uses an
// isolated stand-in. Validation, permission and file reads are real except
// for the already-loaded image used as a no-reload control.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFilePathForApi } from "../lib/file-paths.ts";
import { installTaskWatch, launchBrowser } from "./browser-fixture.mjs";

const home = realpathSync(mkdtempSync(join(tmpdir(), "desk-home-links-")));
// A typed project may use a different spelling than ~/ on an insensitive Mac.
// Only use the alias if the native filesystem confirms it is the same entry.
let cwd = home;
if (process.platform === "darwin") {
  const alias = home.replace(/desk-home-links-([^/]+)$/, "Desk-Home-Links-$1");
  try {
    if (realpathSync.native(alias) === realpathSync.native(home)) cwd = alias;
  } catch { /* A case-sensitive volume correctly rejects the other spelling. */ }
}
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
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/HH8AAAAASUVORK5CYII=", "base64");
  for (const name of ["pic.png", "late.png"]) writeFileSync(join(home, name), png);
  writeFileSync(join(home, "preview.md"), "[预览内跳转](" + href + ")\n");
  const sessions = ["aaaa", "bbbb"].map((key, i) => ({
    sessionId: "11111111-1111-4111-8111-11111111" + key,
    summary: "会话-" + i, cwd, lastModified: Date.now() - i,
  }));
  const messages = [
    { role: "user", text: "查看主目录链接" },
    { role: "assistant", text: "[主页文件](" + href + ")\n\n[相对文件](./笔记%20100%25.txt)\n\n[预览文档](~/preview.md)\n\n![测试图片](~/pic.png)" },
  ];
  const second = [...messages, {
    role: "assistant",
    text: "![延迟图片](~/late.png) ![已加载](~/ready.png)",
  }];
  let delayedReads = 0, readyReads = 0;
  const delayed = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route("**/api/files/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("type") === "read") {
      if (url.pathname.endsWith("/late.png") && ++delayedReads === 1) {
        const response = await route.fetch();
        delayed.resolve(response.status());
        await release.promise;
        return route.fulfill({ response });
      }
      if (url.pathname.endsWith("/ready.png")) {
        readyReads++;
        return route.fulfill({ body: png, contentType: "image/png" });
      }
    }
    return route.continue();
  });
  await installTaskWatch(page);
  await page.route("**/api/claude**", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: url.pathname !== "/api/claude" ? { tasks: [] }
      : url.searchParams.has("id") ? { messages: url.searchParams.get("id") === sessions[1].sessionId ? second : messages }
      : { defaultCwd: cwd, home, sessions } });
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
  assert.match(await denied.innerText(), /关闭此面板.*对话顶部/);
  await panel.getByRole("button", { name: "重试" }).click();
  await denied.waitFor();
  await page.locator(".session-tree-main").filter({ hasText: "会话-1" }).click();
  await page.waitForFunction(() => document.querySelector("#file-panel").inert);
  await page.waitForFunction(() => document.querySelector('img[alt="已加载"]')?.naturalWidth === 1);
  const readyImage = await page.locator('img[alt="已加载"]').elementHandle();
  assert.equal(await Promise.race([delayed.promise, page.waitForTimeout(5000)]), 403);
  await link("相对文件").click();
  await denied.waitFor();
  assert.equal(await status(), 403);
  assert.ok(validations.length >= 3 && validations.every((v) => v.requireAccess === true));
  await panel.getByRole("button", { name: "隐藏面板" }).click();
  await page.locator("main > header").getByRole("button", { name: "文件", exact: true }).click();
  await panel.locator(".sidebar-files-scroll").getByText("preview.md", { exact: true }).waitFor();
  assert.equal(await status(), 200);
  await page.waitForFunction(() => document.querySelector('img[alt="测试图片"]')?.naturalWidth === 1);
  // Deliver the old 403 only once the previously refused image has recovered.
  release.resolve();
  await page.waitForFunction(() => document.querySelector('img[alt="延迟图片"]')?.naturalWidth === 1);
  assert.equal(delayedReads, 2);
  assert.equal(readyReads, 1);
  assert.ok(await readyImage.evaluate((img) => img.isConnected && img.naturalWidth === 1));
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
