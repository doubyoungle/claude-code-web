import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "web-bash-check-")));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.name);
    console.log("Browser error", e.name, e.message.slice(0, 110));
  });
  await page.goto("http://127.0.0.1:30142/claude");
  await page.getByLabel("搜索会话").fill(cwd);
  const path = page.getByLabel("项目绝对路径");
  await path.fill(cwd);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("启用工具").click();
  await button("信任并启用工具").click();
  const command = "printf WEB_CHECK_42";
  await page
    .getByLabel("消息", { exact: true })
    .fill(
      "Use Bash exactly once to run exactly this command: " +
        command +
        " . Do not include the trailing period. Use no other tools, stop on denial. Reply only DONE.",
    );
  await button("发送").click();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor({ timeout: 90000 });
  const first = page.url();
  await button("稍后处理").click();
  await button("新建").click();
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("/tasks");
  await page.getByRole("listbox", { name: "Slash 命令" }).waitFor();
  await input.press("Enter");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from("ATT_OK_347") });
  await page.getByLabel("移除 test.txt").waitFor();
  await input.fill("Reply with only the exact text in the attached document. No tools.");
  await button("发送").click();
  await page.getByText(/后台任务 · 2/).waitFor();
  await page.waitForURL((u) => u.hash.includes("session="));
  console.log("parallel start");
  await page.reload();
  await page.getByText(/后台任务 · 1/).waitFor({ timeout: 90000 });
  await page.getByText("ATT_OK_347", { exact: true }).first().waitFor({ timeout: 10000 });
  await page.getByText(/后台任务 · 1/).waitFor();
  console.log("attachment and reload passed");
  await page.goto(first);
  await page.reload();
  await dialog.waitFor();
  assert.ok((await dialog.textContent()).includes(command));
  await button("停止任务").click();
  await page.getByText(/后台任务 · 0/).waitFor();
  assert.deepEqual(errors, []);
  console.log("approval reattach and stop passed");
} finally {
  await browser.close();
}
