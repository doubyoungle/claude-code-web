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
  assert.equal(
    await dialog
      .locator("dt")
      .filter({ hasText: /^命令$/ })
      .locator("+ dd pre")
      .textContent(),
    command,
  );
  assert.equal(await page.locator("[data-claude-status=pending]").count(), 1);
  assert.equal(await dialog.locator("dt").filter({ hasText: "后台运行" }).count(), 0);
  await button("允许一次").click();
  const card = page.locator("[data-claude-status=done]");
  await card.waitFor();
  await card.locator("button[aria-expanded=false]").click();
  await card.getByText("WEB_CHECK_42", { exact: true }).waitFor();
  await button("停止").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("Browser approved exact printf, Bash result and expansion passed");
} finally {
  await browser.close();
}
