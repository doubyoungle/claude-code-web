// Use an isolated browser context and a synthetic transcript. No model requests.
import assert from "node:assert/strict";
import { launchBrowser, fixturePath, installTaskWatch } from "./browser-fixture.mjs";
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 820 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const id = "00000000-0000-4000-8000-000000000001";
  const cwd = fixturePath("navigation-test");
  const messages = Array.from({ length: 18 }, (_, i) => [
    { role: "user", text: "问题 " + i },
    {
      role: "assistant",
      text: "",
      tool: {
        id: "read-" + i,
        name: "Read",
        status: "done",
        input: { file_path: "fixture.ts" },
        output: "example",
      },
    },
    {
      role: "assistant",
      text: "## 答案 " + i + "\n\n" + "测试文本。\n\n".repeat(6) + "### 详情 " + i + "\n\n补充信息",
    },
  ]).flat();
  await installTaskWatch(page);
  await page.route("**/api/claude**", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: url.searchParams.has("id")
        ? { messages }
        : {
            defaultCwd: cwd,
            sessions: [{ sessionId: id, cwd, summary: "导航测试", lastModified: Date.now() }],
          },
    });
  });
  await page.goto("http://127.0.0.1:30142/claude#session=" + id, { timeout: 60000 });
  const node = (i) => page.locator('[data-minimap-node-index="' + i + '"]');
  const point = async (i) => {
    const box = await node(i).boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const aligned = async (target) => {
    await page.waitForFunction(
      (el) => {
        const scroller = el.closest(".chat-transcript").parentElement;
        return (
          Math.abs(
            el.getBoundingClientRect().top -
              scroller.getBoundingClientRect().top -
              scroller.clientHeight * 0.3,
          ) < 4
        );
      },
      await target.elementHandle(),
    );
  };
  const row = (i) => page.locator(".chat-transcript > div").nth(i);
  await node(17).waitFor({ state: "attached" });
  await page.waitForTimeout(400);
  // Hover in the empty rail below the final node. The preview should open
  // with the current reading turn visible, even when the preview scrolls.
  await page.setViewportSize({ width: 1280, height: 1000 });
  const lock = page.locator("[data-minimap-lock]");
  await page.waitForFunction(() => {
    const last = document.querySelector('[data-minimap-node-index="17"]');
    const control = document.querySelector("[data-minimap-lock]");
    return last && control && control.getBoundingClientRect().top - last.getBoundingClientRect().bottom > 10;
  });
  const [railX] = await point(17);
  await page.mouse.move(railX, (await lock.boundingBox()).y - 8);
  const preview = page.locator("[data-minimap-preview-box]");
  const current = preview.locator("[data-located]");
  await current.waitFor();
  const index = await page.locator("[data-minimap-node-active]").getAttribute("data-minimap-node-index");
  assert(Number(index) > 0);
  assert.equal(await current.getAttribute("data-turn-index"), index);
  await page.waitForFunction(() => {
    const list = document.querySelector("[data-minimap-preview-box]");
    const turn = list?.querySelector("[data-located]")?.getBoundingClientRect();
    const bounds = list?.getBoundingClientRect();
    return turn && turn.top >= bounds.top - 1 && turn.bottom <= bounds.bottom + 1;
  });
  await page.mouse.move(0, 0);
  await preview.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.waitForTimeout(300);
  console.log("Reading turn visible in minimap preview");
  const rail = await node(0).evaluate((n) => [
    n.parentElement.clientHeight,
    n.parentElement.parentElement.clientHeight,
  ]);
  console.log("Navigation height / available height", rail);
  assert(rail[0] > 0 && rail[0] === rail[1]);
  await page.mouse.click(...(await point(5)));
  await aligned(row(15));
  console.log("Rail click passed");
  await page.mouse.move(...(await point(8)));
  await page.locator('[data-minimap-preview-assistant="8-0"]').click();
  await aligned(row(26));
  await page.locator('[data-minimap-preview-index="7"]').getByText("详情 7", { exact: true }).click();
  await aligned(row(23).locator("h3"));
  console.log("Answer and heading jumps passed");
  await page.mouse.move(...(await point(4)));
  await page.mouse.down();
  await page.mouse.move(...(await point(11)), { steps: 8 });
  await page.mouse.up();
  await aligned(row(33));
  console.log("Rail drag passed");
  await page.setViewportSize({ width: 1080, height: 620 });
  await page.waitForFunction(
    () => document.querySelector("[data-minimap-node-index]")?.parentElement.clientHeight < 610,
  );
  await page.waitForTimeout(300);
  await page.mouse.click(...(await point(9)));
  await aligned(row(27));
  console.log("Resized rail passed");
  await page.setViewportSize({ width: 390, height: 840 });
  await page.locator("[data-mobile-toolbar-minimap]").click();
  await page
    .locator('#chat-minimap-panel [data-turn-index="6"]')
    .getByText("问题 6", { exact: true })
    .click();
  await aligned(row(18));
  assert.equal(await page.locator("#chat-minimap-panel").count(), 0);
  console.log("Phone jump passed");

  const bottom = page.getByTitle("回到底部", { exact: true });
  const atEnd = () => page.waitForFunction(() => {
    const el = document.querySelector(".chat-transcript").parentElement;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  });
  await page.evaluate(({ id, cwd }) => {
    const task = { id, cwd, runId: "run", started: 1, status: "running", summary: "导航测试" };
    const live = { id, runId: task.runId };
    window.sendTaskEvent({ tasks: [task], live: { ...live, turn: [
      { role: "user", text: "问题 18" }, { role: "assistant", text: "stream-ready" },
    ] } });
    window.pulse = (text, approval) => window.sendTaskEvent({
      tasks: [task],
      live: { ...live, turn: [], approval },
      patch: { runId: task.runId, changes: [], append: [1, "\n\n" + text] },
    });
  }, { id, cwd });
  await page.getByText("stream-ready", { exact: true }).waitFor();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 820 });
    if (width === 390) await page.locator("[data-mobile-toolbar-minimap]").waitFor();
    else await node(18).waitFor({ state: "attached" });
    // Reflow of a long transcript on resize can put the tail many lines away.
    await page.locator(".chat-transcript").evaluate((el) => {
      el.parentElement.scrollTop = el.parentElement.scrollHeight;
    });
    await atEnd();
    await bottom.waitFor({ state: "hidden" });
    await page.mouse.move(0, 0);
    if (width === 1280) {
      // A short final turn clamps to the tail. Interrupt a second jump
      // before it finishes and manually return, without the latest button.
      await page.mouse.click(...(await point(18)));
      await page.mouse.move(0, 0);
      await bottom.waitFor({ state: "hidden" });
      // Some Windows hosts finish smooth scrolling in a single frame. For
      // this jump only, hold the animation 160px from the tail until the
      // real wheel arrives. A new scrollTo must cancel the pending frame.
      await page.locator(".chat-transcript").evaluate((list) => {
        const el = list.parentElement;
        const scrollTo = el.scrollTo.bind(el);
        const holdEnd = (event) => event.stopImmediatePropagation();
        el.addEventListener("scrollend", holdEnd, true);
        el.scrollTo = (options) => {
          if (options.behavior !== "smooth") return scrollTo(options);
          scrollTo({ top: el.scrollTop - 160, behavior: "instant" });
          let pending = true;
          el.scrollTo = (...args) => {
            pending = false;
            scrollTo(...args);
          };
          el.addEventListener("wheel", () => requestAnimationFrame(() => {
            delete el.scrollTo;
            el.removeEventListener("scrollend", holdEnd, true);
            if (pending) scrollTo({ top: options.top, behavior: "instant" });
            window.jumpResumed = true;
          }), { once: true });
        };
      });
      await page.mouse.click(...(await point(3)));
      await page.mouse.move(0, 0);
      await bottom.waitFor();
      await page.mouse.move(900, 420);
      await page.mouse.wheel(0, 50);
      await page.waitForFunction(() => window.jumpResumed);
      await page.locator(".chat-transcript").evaluate((el) => {
        const { scrollHeight, scrollTop, clientHeight } = el.parentElement;
        const distance = scrollHeight - clientHeight - scrollTop;
        if (distance < 80 || distance > 162) throw Error("wheel did not interrupt jump: " + distance);
      });
      await page.mouse.wheel(0, 20000);
      await atEnd();
      await bottom.waitFor({ state: "hidden" });
      await page.evaluate(() => window.pulse("after-interrupt"));
      await page.getByText("after-interrupt", { exact: true }).waitFor();
      await atEnd();
    }
    if (width === 390) await page.locator("[data-mobile-toolbar-minimap]").click();
    // Deliver the first update on the first upward frame, inside the old 80px tolerance.
    await page.evaluate((width) => {
      const el = document.querySelector(".chat-transcript").parentElement;
      const start = el.scrollTop;
      function onScroll() {
        if (el.scrollTop >= start) return;
        el.removeEventListener("scroll", onScroll);
        let count = 0;
        function send() {
          window.pulse("append-" + width + "-" + ++count);
          if (count < 14) setTimeout(send, 70);
        }
        send();
      }
      el.addEventListener("scroll", onScroll);
    }, width);
    if (width === 390) {
      await page.locator('#chat-minimap-panel [data-turn-index="6"]').getByText("问题 6", { exact: true }).click();
    } else {
      await page.mouse.click(...(await point(6)));
      await page.mouse.move(0, 0);
    }
    await page.getByText("append-" + width + "-14", { exact: true }).waitFor();
    await aligned(row(18));
    if (width === 1280) {
      const tool = row(19).locator("[data-claude-status] button[aria-expanded]").first();
      await tool.click();
      await page.evaluate((cwd) => window.pulse("approval-test", {
        requestId: "test", cwd, tool: { id: "approval", name: "Bash", input: { command: "pwd" }, status: "pending" },
      }), cwd);
      await page.getByRole("button", { name: "稍后处理" }).click();
      await aligned(row(18));
      await tool.click();
    }
    await bottom.click();
    await atEnd();
    await page.evaluate((width) => window.pulse("follow-" + width), width);
    await page.getByText("follow-" + width, { exact: true }).waitFor();
    await atEnd();
    console.log("Streaming jump and re-attach passed", width);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
