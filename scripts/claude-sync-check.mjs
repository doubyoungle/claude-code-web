import { chromium } from "playwright";
import { claudeEnvironment } from "../lib/claude-env.mjs";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "sync-claude-")));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ locale: "zh-CN", serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 60));
  });
  const cli = async (marker, id) => {
    const { stdout } = await promisify(execFile)(
      "claude",
      [
        "-p",
        "--tools",
        "",
        "--strict-mcp-config",
        "--output-format",
        "json",
        ...(id ? ["--resume", id] : []),
        "Reply with only this marker " + marker,
      ],
      { cwd, env: claudeEnvironment(), timeout: 90000 },
    );
    const result = JSON.parse(stdout);
    assert(result.result.includes(marker));
    return result.session_id;
  };
  await page.goto("http://127.0.0.1:30142/claude");
  await page.locator('[aria-label="同步在线"]').waitFor();
  await page.getByLabel("搜索会话").fill(basename(cwd));
  const first = randomUUID().slice(0, 9),
    second = randomUUID().slice(0, 9);
  const id = await cli(first);
  await page.locator(".session-tree-main").first().click({ timeout: 17000 });
  await page.locator("main").getByText(first, { exact: true }).first().waitFor();
  console.log("External CLI session appeared");
  const draft = page.getByLabel("消息", { exact: true });
  await draft.fill("draft stays here");
  await page.locator('[aria-label="同步在线"]').waitFor();
  assert.equal(await cli(second, id), id);
  await page.locator("main").getByText(second, { exact: true }).first().waitFor({ timeout: 17000 });
  assert.equal(await draft.inputValue(), "draft stays here");
  assert.deepEqual(errors, []);
  console.log("External CLI resumed, history updated automatically, draft preserved, no browser errors");
} finally {
  await browser.close();
}
