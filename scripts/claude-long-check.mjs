import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const id = "00000000-0000-4000-8000-000000000009",
    cwd = "/tmp/long",
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const messages = Array.from({ length: 1000 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    text: "Message " + i + " " + "hello ".repeat(24),
    uuid: "fixture-" + i,
  }));
  await page.route("**/api/claude**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/watch")) return route.fulfill({ body: '{"ready":true}\n' });
    return route.fulfill({
      json: url.searchParams.has("id")
        ? { messages }
        : {
            defaultCwd: cwd,
            sessions: [{ sessionId: id, cwd, summary: "stress", lastModified: Date.now() }],
          },
    });
  });
  await page.goto("http://127.0.0.1:30142/#session=" + id);
  const last = page.locator('[data-claude-locator="message:fixture-999"]');
  await last.waitFor();
  await page.locator("textarea.chat-input-textarea").pressSequentially("typing in long conversation");
  assert.equal(await page.locator("[data-claude-locator]").count(), 1000);
  await page.locator(".session-sidebar .sidebar-new-button").click();
  await last.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("1,000 messages rendered, composer usable, history detached");
} finally {
  await browser.close();
}
