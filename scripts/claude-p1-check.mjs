// Isolated command discovery and first-connect races. Never submit to a real CLI.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const cwd = "/tmp/p1-fixture";
const errors = [];
async function setup() {
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1450, height: 900 } });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  const sent = [];
  await page.route("**/api/cwd/validate", (route) => route.fulfill({ json: { cwd, success: true } }));
  await page.route("**/api/claude**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname !== "/api/claude")
      return route.fulfill({ json: { models: [], sources: {}, warnings: [] } });
    if (req.method() === "POST") {
      sent.push(req.postDataJSON());
      return route.fulfill({ body: '{"delta":"ok"}\n{"done":true}\n', contentType: "application/x-ndjson" });
    }
    return route.fulfill({
      json: { defaultCwd: cwd, sessions: [], models: ["sonnet"], defaultModel: "sonnet" },
    });
  });
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (!String(input).includes("/api/claude/watch")) return original(input, init);
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"ready":true,"tasks":[]}\n'));
              init?.signal?.addEventListener("abort", () => c.close(), { once: true });
            },
          }),
        ),
      );
    };
  });
  return { page, sent };
}

async function commands() {
  const { page, sent } = await setup();
  let refresh = false;
  let release;
  const wait = new Promise((done) => {
    release = done;
  });
  await page.route("**/api/claude/commands", async (route) => {
    await wait;
    if (refresh) return route.abort();
    return route.fulfill({
      json: {
        commands: [
          { name: "reset", source: "custom" },
          { name: "skill:review", source: "skill" },
        ],
      },
    });
  });
  await page.clock.install();
  await page.goto("http://127.0.0.1:30142/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("启用工具").click();
  await button("信任并启用工具").click();
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("/review   pasted args");
  await input.press("Enter");
  assert.equal(await input.inputValue(), "/review   pasted args");
  assert.equal(sent.length, 0);
  await input.fill("/reset");
  await input.press("Enter");
  assert.equal(await input.inputValue(), "/reset");
  assert.equal(sent.length, 0);
  release();
  await page.locator("code").filter({ hasText: "/reset" }).first().waitFor();
  await input.press("Enter");
  await button("发送").waitFor();
  assert.equal(sent[0]?.prompt, "/reset");
  await input.fill("/review");
  const skill = page.locator("code").filter({ hasText: "/skill:review" });
  await skill.waitFor();
  refresh = true;
  await page.clock.fastForward(31000);
  await page.getByText(/命令刷新失败/).waitFor();
  assert.ok(await skill.isVisible());
  await input.fill("/doesnotexist");
  await input.press("Enter");
  assert.equal(await input.inputValue(), "/doesnotexist");
  await input.fill("/compact now");
  await input.press("Enter");
  assert.equal(await button("直接交给 Claude Code").count(), 0);
  await input.fill("/plugin:analyze   input  ");
  await input.press("Enter");
  await button("直接交给 Claude Code").click();
  await button("发送").waitFor();
  assert.equal(sent[1]?.prompt, "/plugin:analyze   input  ");
  assert.equal(sent[1]?.directCliCommand, true);
  refresh = false;
  await input.fill("/review");
  await page.clock.fastForward(4000);
  await page.getByText(/命令刷新失败/).waitFor({ state: "hidden" });
  await input.press("Enter");
  await button("发送").waitFor();
  assert.equal(sent[2]?.prompt, "/skill:review");
  await page.close();
  console.log("Slash cold reset, exact custom, cached refresh, retry and bare skill passed");
}

async function files() {
  const { page } = await setup();
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class extends EventTarget {
      constructor(url) {
        super();
        if (!url.includes("type=watch")) return new Native(url);
        window.fixtureWatch = this;
        this.url = url;
      }
      close() {}
    };
  });
  let version = 1;
  let hold = false;
  const pending = [];
  await page.route("**/api/files/**", async (route) => {
    const url = new URL(route.request().url());
    const type = url.searchParams.get("type");
    if (type === "list") {
      const nested = url.pathname.endsWith("/folder");
      const names = nested
        ? [url.searchParams.has("hidden") ? "latest.txt" : "old.txt"]
        : ["folder", "image.png", "movie.mp4", "book.pdf"];
      if (nested && hold && !url.searchParams.has("hidden"))
        await new Promise((resolve) => pending.push(resolve));
      return route.fulfill({ json: { entries: names.map((name) => ({ name, isDir: name === "folder" })) } });
    }
    if (type === "meta") return route.fulfill({ json: { size: 99, mtime: String(version) } });
    if (type === "read" && url.pathname.endsWith(".png"))
      return route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      });
    return route.fulfill({ contentType: "text/plain", body: "fixture" });
  });
  await page.goto("http://127.0.0.1:30142/");
  await page.locator("main > header").getByRole("button", { name: "文件", exact: true }).click();
  const panel = page.locator("#file-panel");
  const tree = panel.locator(".sidebar-files-scroll");
  await tree.getByText("folder", { exact: true }).click();
  await tree.getByText("old.txt").waitFor();
  hold = true;
  await panel.getByTitle("刷新文件和变更").click();
  for (let i = 0; !pending.length && i < 60; i++) await page.waitForTimeout(50);
  assert.ok(pending.length);
  await panel.getByTitle("显示 Git 忽略项").click();
  await tree.getByText("latest.txt").waitFor();
  pending.forEach((release) => release());
  await page.waitForTimeout(150);
  assert.equal(await tree.getByText("old.txt").count(), 0);
  for (const [file, tag] of [
    ["image.png", "img"],
    ["movie.mp4", "video"],
    ["book.pdf", "iframe"],
  ]) {
    const media = panel.locator(tag + '[src*="' + file + '"]');
    await tree.getByText(file, { exact: true }).click();
    await media.waitFor({ state: "attached" });
    await page.waitForFunction((name) => window.fixtureWatch?.url.includes(name), file);
    const initial = await media.getAttribute("src");
    version++;
    const connect = async () => {
      const fetched = page.waitForResponse((res) => res.url().includes(file + "?type=meta"));
      await page.evaluate(() => window.fixtureWatch.dispatchEvent(new Event("connected")));
      await fetched;
    };
    await connect();
    await page.waitForFunction(
      (src) => !Array.from(document.querySelectorAll("[src]")).some((el) => el.getAttribute("src") === src),
      initial,
    );
    const updated = await media.getAttribute("src");
    assert.notEqual(initial, updated);
    await page.evaluate(() => window.fixtureWatch.dispatchEvent(new Event("error")));
    await connect();
    await page.waitForTimeout(150);
    assert.equal(await media.getAttribute("src"), updated);
  }
  await page.close();
  console.log("Out-of-order hidden listings, image/video/PDF first change and unchanged reconnect passed");
}

try {
  await files();
  await commands();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
