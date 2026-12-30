// Exercise the real picker and both consumers with delayed, synthetic directory responses.
import assert from "node:assert/strict";
import { launchBrowser, fixturePath, installTaskWatch } from "./browser-fixture.mjs";

const browser = await launchBrowser();
const id = "b82880ab-4319-4695-a3d9-074650f71c90";
const [a, b, c, realC] = ["alpha", "beta", "中文别名", "canonical"].map((s) => fixturePath("picker", s));
try {
  for (const relocate of [false, true]) {
    const page = await browser.newPage({ locale: "zh-CN", serviceWorkers: "block" });
    page.setDefaultTimeout(8000);
    const errors = [], reads = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let held;
    // A watch handshake independently reconciles history when cwd changes.
    // Hold it so that we can count the explicit Select and sync separately.
    await installTaskWatch(page, { manualReady: true });
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/cwd/browse") {
        const path = url.searchParams.get("path");
        if (path === b) {
          const current = held;
          current.arrived();
          if (await current.response) return route.fulfill({ status: 403, json: { error: "PICKER_DENIED" } });
        }
        const directories = Array.from({ length: 100 }, (_, n) => ({ name: "folder-" + n, path: path + "-" + n }));
        return route.fulfill({ json: { path: path === c ? realC : path, directories } });
      }
      if (url.pathname === "/api/claude") {
        if (url.searchParams.has("id")) {
          const cwd = url.searchParams.get("cwd");
          reads.push(cwd);
          return route.fulfill({ json: { messages: [], readOnly: cwd === a ? "FIXTURE_MISSING" : "" } });
        }
        return route.fulfill({ json: { defaultCwd: a, sessions: [{ cwd: a, sessionId: id, summary: "Test", lastModified: 1 }] } });
      }
      return route.fulfill({ json: { tasks: [] } });
    });
    await page.goto("http://127.0.0.1:30142/claude" + (relocate ? "#session=" + id : ""), { timeout: 60000 });
    const project = page.getByLabel("项目绝对路径");
    const path = page.locator("#directory-path");
    const select = page.locator(".directory-picker-footer button").last();
    const alert = page.getByText("PICKER_DENIED", { exact: true });
    const open = async () => {
      await (relocate ? page.getByRole("button", { name: "重新定位项目" }) : page.locator('[title="选择项目目录"]')).click();
      await page.locator(".directory-picker-entry").first().waitFor();
    };
    async function browse() {
      const arrived = Promise.withResolvers(), response = Promise.withResolvers();
      held = { arrived: arrived.resolve, response: response.promise };
      await path.fill(b);
      await select.click();
      await Promise.race([arrived.promise, page.waitForTimeout(3000).then(() => { throw Error("No browse"); })]);
      return response.resolve;
    }
    await page.waitForFunction((a) => document.querySelector('[aria-label="项目绝对路径"]')?.value === a, a);
    await open();
    const oldReads = reads.length;
    for (const [edited, denied] of [[c, false], [b, false], [c, true]]) {
      const release = await browse();
      await path.fill(c);
      if (edited === b) await path.fill(b); // Editing back must not resurrect the old Select.
      release(denied);
      await page.waitForFunction(() => {
        const button = document.querySelector(".directory-picker-footer button:last-child");
        return !button || !button.disabled;
      });
      assert(await path.count(), "an edited Select must not switch projects or close the picker");
      assert.equal(await path.inputValue(), edited);
      assert.equal(await alert.count(), 0);
      assert.equal(await project.inputValue(), a);
      assert.equal(reads.length, oldReads);
      await path.press("Escape");
      await path.waitFor({ state: "detached" });
      await open();
    }
    const cancel = await browse();
    await path.press("Escape");
    await path.waitFor({ state: "detached" });
    await open();
    const deny = await browse();
    deny(true);
    await alert.waitFor();
    cancel(false);
    assert(await alert.evaluate((el) => {
      const list = document.querySelector(".directory-picker-list");
      return !list.contains(el) && el.getBoundingClientRect().bottom <= list.getBoundingClientRect().top + 1;
    }), "error must stay visible above a long folder list");
    await page.evaluate(() => { window.oldWatch = window.sendTaskEvent; });
    await path.fill(c);
    await select.click();
    await path.waitFor({ state: "detached" });
    await page.waitForFunction((cwd) => document.querySelector('[aria-label="项目绝对路径"]').value === cwd, realC);
    await page.waitForFunction(() => window.sendTaskEvent !== window.oldWatch);
    assert.deepEqual(reads.slice(oldReads), relocate ? [realC] : []);
    const sync = relocate && page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/claude" && url.searchParams.get("cwd") === realC && url.searchParams.get("id") === id;
    });
    await page.evaluate(() => window.sendTaskEvent({ ready: true, tasks: [] }));
    if (sync) await sync;
    assert.deepEqual(reads.slice(oldReads), relocate ? [realC, realC] : []);
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Directory picker passed", relocate ? "relocate session" : "new project");
  }
} finally {
  await browser.close();
}
