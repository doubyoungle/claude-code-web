import { launchBrowser, fixturePath } from "./browser-fixture.mjs";
import assert from "node:assert/strict";
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const id = "00000000-0000-4000-8000-000000000009",
    cwd = fixturePath("long"),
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
  const composer = page.locator("textarea.chat-input-textarea");
  await composer.focus();
  const cdp = await page.context().newCDPSession(page);
  const settle = () => page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  ));
  await settle();
  const rendersBefore = await page.evaluate(() => window.messageRenders);
  await page.evaluate(() => {
    window.historyChanges = 0;
    const observer = new MutationObserver((records) => {
      window.historyChanges += records.length;
    });
    for (const row of document.querySelectorAll("[data-claude-locator]")) {
      observer.observe(row, { characterData: true, childList: true, attributes: true, subtree: true });
    }
    window.historyRows = Array.from(document.querySelectorAll("[data-claude-locator]"));
  });
  let paints = 0;
  cdp.on("Tracing.dataCollected", ({ value }) => {
    paints += value.filter((event) => event.name === "Paint" && event.ph === "X").length;
  });
  await cdp.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReportEvents" });
  const input = "typing in long conversation";
  await composer.pressSequentially(input, { delay: 25 });
  await settle();
  assert.equal(await composer.inputValue(), input);
  const history = await page.evaluate(() => ({
    mutations: window.historyChanges,
    detached: window.historyRows.filter((row) => !row.isConnected).length,
  }));
  const completed = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.end");
  await completed;
  console.log("Long conversation", { paints, ...history });
  // Only the isolated benchmark builds instrument MessageView.
  if (process.env.CLAUDE_TEST_RENDER_COUNT === "1") {
    assert.ok(rendersBefore >= messages.length, "Missing MessageView instrumentation");
    const rendersAfter = await page.evaluate(() => window.messageRenders);
    console.log("MessageView", { beforeInput: rendersBefore, duringInput: rendersAfter - rendersBefore });
  }
  assert.ok(paints > 0, "Chrome did not report Paint events");
  assert.deepEqual(history, { mutations: 0, detached: 0 });
  await cdp.detach();
  assert.equal(await page.locator("[data-claude-locator]").count(), 1000);
  await page.locator(".session-sidebar .sidebar-new-button").click();
  await last.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("1,000 messages rendered, composer usable, history detached");
} finally {
  await browser.close();
}
