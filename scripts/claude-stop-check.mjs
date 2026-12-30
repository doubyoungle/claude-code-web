// Interactive stop and navigation races. No model, credentials or live sessions.
import assert from "node:assert/strict";
import { launchBrowser, fixturePath } from "./browser-fixture.mjs";

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.addInitScript((cwd) => {
    const a = "11111111-1111-4111-8111-111111111111";
    const b = "22222222-2222-4222-8222-222222222222";
    const task = { id: b, runId: "original-run", cwd, status: "running", summary: "Beta", started: 1 };
    const sessions = [a, b].map((sessionId) => ({
      sessionId, cwd, summary: sessionId === a ? "Alpha" : "Beta", lastModified: Date.now(),
    }));
    const fixture = window.fixture = { actions: [], reads: 0 };
    const original = window.fetch;
    window.fetch = async (input, options = {}) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (!url.pathname.startsWith("/api/claude")) return original(input, options);
      if (url.pathname === "/api/claude/watch") {
        return new Response(new ReadableStream({
          start(controller) {
            fixture.send = (event) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
            fixture.send({ ready: true, tasks: [] });
            options.signal.addEventListener("abort", () => controller.close());
          },
        }));
      }
      if (url.pathname === "/api/claude/tasks") {
        const body = JSON.parse(options.body);
        if (body.action === "status") return Response.json({ status: "unknown" });
        fixture.actions.push(body);
        if (body.action === "cancel") {
          if (fixture.fail) throw Error("offline");
          return new Promise((resolve) => {
            fixture.accept = () => resolve(Response.json({ accepted: true }));
          });
        }
        return Response.json({ tasks: [{ ...task, status: "stopped", ended: 2 }] });
      }
      if (url.pathname !== "/api/claude") return Response.json({});
      if (options.method === "POST") {
        fixture.key = options.headers["x-claude-request"];
        return new Promise((resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(options.signal.reason));
          fixture.finish = () => resolve(Response.json({ task }, { status: 202 }));
        });
      }
      const id = url.searchParams.get("id");
      if (id === a) return new Promise((resolve) => {
        fixture.failAlpha = () => resolve(Response.json({ error: "STALE_ALPHA" }, { status: 409 }));
      });
      if (id === b) {
        fixture.reads++;
        if (fixture.delayRead) {
          fixture.delayRead = false;
          return new Promise((resolve) => {
            fixture.release = () => resolve(Response.json({ messages: [{ role: "user", text: "STALE_HISTORY" }] }));
          });
        }
        return Response.json({ messages: [{ role: "user", uuid: "33333333-3333-4333-8333-333333333333", text: "history-" + fixture.reads }] });
      }
      return Response.json({
        version: "fixture", defaultCwd: cwd, sessions, models: ["sonnet"], defaultModel: "sonnet", tasks: [],
      });
    };
  }, fixturePath("claude-stop"));
  await page.goto("http://127.0.0.1:30142/claude", { timeout: 90000 });
  const input = page.getByLabel("消息", { exact: true });
  const stop = page.getByRole("button", { name: "停止", exact: true });
  const send = page.getByRole("button", { name: "发送", exact: true });
  await page.locator('button[title="Alpha"]').click();
  await page.waitForFunction(() => !!window.fixture.failAlpha);
  await page.locator('button[title="Beta"]').click();
  await page.getByText("history-2", { exact: true }).first().waitFor(); // initial load and watch reconciliation
  await page.evaluate(() => window.fixture.failAlpha());
  await input.fill("CLI draft");
  await page.evaluate(() => window.fixture.send({ cliBusy: true }));
  await page.locator('button[aria-label="发送"]:disabled').waitFor();
  const fork = page.locator('button[data-action="fork"]').first();
  assert(await fork.isDisabled());
  await page.locator('button[title="Beta"]').click({ button: "right" });
  for (const name of ["重命名", "删除会话", "创建分支"]) {
    assert(await page.getByRole("menuitem", { name: new RegExp(name) }).isDisabled(), name);
  }
  assert(await page.getByRole("menuitem", { name: "导出 JSON" }).isEnabled());
  await page.keyboard.press("Escape");
  await input.press("Enter");
  assert.equal(await input.inputValue(), "CLI draft");
  assert.equal(await page.evaluate(() => window.fixture.key), undefined);
  await page.evaluate(() => window.fixture.send({ cliBusy: false }));
  await page.locator('button[aria-label="发送"]:enabled').waitFor();
  assert(await fork.isEnabled());
  console.log("External CLI blocks changes, permits export, preserves drafts and restores controls after exit");
  await page.evaluate(() => {
    window.fixture.delayRead = true;
    window.fixture.send({ list: true, history: true });
  });
  await page.waitForFunction(() => !!window.fixture.release);
  await input.fill("test pending");
  await send.click();
  await stop.click();
  await page.waitForFunction(() => !!window.fixture.accept);
  assert.equal(await stop.isDisabled(), true);
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.fixture.release();
    window.fixture.finish(); // stale running 202 before the cancel acknowledgement
    window.fixture.accept();
  });
  await send.waitFor();
  await page.getByText("history-4", { exact: true }).first().waitFor();
  const { actions, key, reads } = await page.evaluate(() => {
    const { actions, key, reads } = window.fixture;
    return { actions, key, reads };
  });
  assert.equal(reads, 4);
  assert.deepEqual(actions, [{ action: "cancel", requestId: key }]);
  assert.equal(await input.inputValue(), "test pending");
  assert.doesNotMatch(await page.locator("body").innerText(), /STALE_|已结束或已更换/);
  console.log("Late navigation failure, busy history retry, delayed 202 and repeated stop passed");

  await page.evaluate(() => { window.fixture.fail = true; });
  await send.click();
  await stop.click();
  await page.getByText("停止请求未确认，等待任务响应").first().waitFor();
  await page.evaluate(() => window.fixture.finish());
  await send.waitFor();
  const fallback = await page.evaluate(() => window.fixture.actions);
  assert.equal(fallback.length, 3);
  assert.equal(fallback[2].action, "stop");
  assert.equal(fallback[2].runId, "original-run");
  assert.doesNotMatch(await page.locator("body").innerText(), /停止请求未确认|已结束或已更换/);
  console.log("Unconfirmed cancel falls back to the exact run passed");

  await input.fill("stop offline");
  await send.click();
  await stop.click();
  await page.getByText("停止请求未确认，等待任务响应").first().waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await send.waitFor();
  await page.evaluate(() => {
    window.fixture.fail = false;
    window.dispatchEvent(new Event("online"));
  });
  await page.waitForFunction(() => window.fixture.actions.length === 5);
  await page.evaluate(() => window.fixture.accept());
  const offline = await page.evaluate(() => window.fixture.actions.slice(-2));
  assert.deepEqual(offline[0], offline[1]);
  assert.equal(offline[0].action, "cancel");
  assert.deepEqual(errors, []);
  console.log("Offline stop intent retries by request ID on reconnect");
} finally {
  await browser.close();
}
