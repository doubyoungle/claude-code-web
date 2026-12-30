// Run against the isolated production service. All API calls stay inside Playwright.
import assert from "node:assert/strict";
import { launchBrowser, fixturePath } from "./browser-fixture.mjs";

const origin = "http://127.0.0.1:30142";
const cwd = fixturePath("claude-web-plan-fixture");
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const sessions = [a, b].map((sessionId, i) => ({
  sessionId, cwd, summary: i ? "Beta" : "Alpha", lastModified: Date.now() - i * 1000,
}));
const version = "2.1.358", auth = "gateway";
const models = [
  { value: "sonnet", displayName: "Sonnet", supportsEffort: true, supportedEffortLevels: ["low", "medium"] },
  { value: "opus", displayName: "Opus", supportsEffort: true, supportedEffortLevels: ["medium", "high"] },
];
const browser = await launchBrowser();
const failures = [];
async function check(label, mode, verify) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: "zh-CN", serviceWorkers: "block" });
  page.setDefaultTimeout(12000);
  const posts = [], errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const plan = button("Plan Mode");
  const preset = page.getByLabel("工具预设", { exact: true });
  const permission = page.getByLabel("会话权限模式", { exact: true });
  const state = async () => ({
    permission: await permission.inputValue(), plan: await plan.getAttribute("aria-pressed"),
    preset: await preset.inputValue(), disabled: await preset.isDisabled(), title: await permission.getAttribute("title"),
  });
  async function switchTo(id) {
    const title = id === a ? "Alpha" : "Beta";
    await page.locator('.session-tree-main[title="' + title + '"]').click();
    await page.locator('.session-tree-main[aria-current="true"][title="' + title + '"]').waitFor();
    await page.getByText("history " + title, { exact: true }).first().waitFor();
    await page.waitForURL((url) => url.hash === "#session=" + id);
  }
  async function send() {
    await page.getByLabel("消息", { exact: true }).fill("fixture");
    const accepted = page.waitForResponse((r) => r.url() === origin + "/api/claude" && r.request().method() === "POST");
    await button("发送").click();
    assert.equal((await accepted).status(), 202);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].id, a);
    assert.equal(posts[0].trusted, true);
    assert.equal(posts[0].confirmBypass, undefined);
    return posts[0];
  }
  try {
    await page.addInitScript(() => {
      const original = window.fetch;
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname !== "/api/claude/watch") return original(input, init);
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"ready":true,"tasks":[]}\n'));
            init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
          },
        })));
      };
    });
    await page.route("**/*", (route) => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname;
      if (url.origin !== origin) return route.abort();
      if (!path.startsWith("/api/")) return req.method() === "GET" ? route.continue() : route.abort();
      const json = (value, status = 200) => route.fulfill({ status, json: value });
      if (path === "/api/cwd/validate") return json({ success: true, cwd });
      if (path === "/api/claude/tasks") return json({ tasks: [] });
      if (path === "/api/claude/commands") return json({ commands: [] });
      if (path === "/api/claude/runtime") {
        const trusted = url.searchParams.get("trusted") === "1";
        return json({
          models: trusted ? models : [], model: "sonnet", effort: "medium", mode,
          sources: { model: "user", effort: "user", ...(mode && { mode: "user" }) },
          warnings: [], version: trusted ? version : "", auth,
          executable: fixturePath("bin","claude"), configDir: fixturePath("config"),
        });
      }
      if (path !== "/api/claude") return json({ error: "unmocked API" }, 404);
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        posts.push(body);
        return json({ task: { id: body.id, cwd, runId: "fixture-run", status: "running",
          summary: body.prompt, started: Date.now() } }, 202);
      }
      const id = url.searchParams.get("id");
      if (id) return json({ messages: [{ role: "user", text: "history " + (id === a ? "Alpha" : "Beta") }] });
      return json({ defaultCwd: cwd, sessions, version, auth, tasks: [], uiState: { pinned: [], archived: [] },
        models: ["sonnet", "opus", "haiku"], defaultModel: "sonnet", defaultEffort: "medium",
        defaultPermission: mode ? "inherit" : "strict" });
    });
    await page.goto(origin + "/#session=" + a, { timeout: 60000 });
    await page.getByText("history Alpha", { exact: true }).first().waitFor();
    await button("启用工具").click();
    await button("信任并启用工具").click();
    // Wait for the trusted runtime, not just the catalog's provisional permission default.
    await page.waitForFunction(() => document.querySelector('select[aria-label="Effort"]')?.options.length === 3);
    await verify({ page, state, plan, permission, preset, switchTo, send, posts });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ label, pass: true }));
  } catch (error) {
    const observed = await state().catch(() => null);
    failures.push(label);
    console.error(JSON.stringify({ label, pass: false, observed, errors, reason: error.message }));
  } finally {
    await page.close();
  }
}

try {
  await check("inherited-plan", "plan", async ({ state, send }) => {
    const initial = await state();
    const body = await send();
    assert.equal(initial.permission, "inherit");
    assert.equal(initial.plan, "true");
    assert.equal(initial.preset, "readonly");
    assert.equal(initial.disabled, true);
    assert.equal(body.permissionMode, "inherit");
    assert.equal(body.plan, undefined);
  });
  await check("exit-inherited-plan", "plan", async ({ state, plan }) => {
    await plan.click();
    const exit = await state();
    assert.equal(exit.plan, "false");
    assert.equal(exit.disabled, false);
    assert.equal(exit.preset, "coding");
    assert.equal(exit.permission, "strict");
  });
  await check("restore-session-before-plan", undefined, async ({ state, permission, plan, switchTo, send }) => {
    await permission.selectOption("acceptEdits");
    await plan.click();
    assert.equal((await state()).plan, "true");
    await switchTo(b);
    assert.equal((await state()).permission, "strict");
    await switchTo(a);
    assert.equal((await state()).plan, "true");
    await plan.click();
    const exit = await state();
    const body = await send();
    assert.equal(exit.permission, "acceptEdits");
    assert.equal(body.permissionMode, "acceptEdits");
    assert.equal(body.plan, undefined);
  });
  await check("never-restore-bypass", undefined, async ({ page, state, permission, plan, switchTo }) => {
    page.once("dialog", (dialog) => dialog.accept());
    await permission.selectOption("bypassPermissions");
    assert.equal((await state()).permission, "bypassPermissions");
    await plan.click();
    await switchTo(b);
    await switchTo(a);
    await plan.click();
    assert.equal((await state()).permission, "strict");
  });
  await check("mobile-slash-and-model", undefined, async ({ page, state, posts }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    const input = page.getByRole("textbox", { name: "消息", exact: true });
    const menu = page.getByRole("listbox", { name: "Slash 命令" });
    for (const colorScheme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, colorScheme);
      await page.getByRole("button", { name: "模型", exact: true }).click();
      const picker = page.getByRole("listbox", { name: "模型" });
      await picker.waitFor();
      await page.waitForFunction(() => {
        const box = document.querySelector('[role="listbox"][aria-label="模型"]')?.getBoundingClientRect();
        const view = window.visualViewport;
        return box && box.width > 0 && box.height > 0 && box.x >= view.offsetLeft - 1 && box.y >= view.offsetTop - 1 &&
          box.right <= view.width + view.offsetLeft + 1 && box.bottom <= view.height + view.offsetTop + 1;
      });
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
    }
    await input.fill("/");
    await menu.waitFor();
    await input.press("ArrowRight");
    await input.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await input.fill("/pl");
    await menu.waitFor();
    await input.press("Tab");
    assert.equal(await input.inputValue(), "/plan ");
    // On mobile Enter inserts a newline. The explicit send shortcut runs the local command.
    await input.press("Enter");
    assert.equal(await input.inputValue(), "/plan \n");
    assert.equal((await state()).plan, "false");
    await input.press("Control+Enter");
    assert.equal((await state()).plan, "true");
    assert.equal(posts.length, 0);
  });
  for (const inherit of [true, false]) {
    await check(inherit ? "inherited-dontAsk" : "explicit-dontAsk", inherit ? "dontAsk" : undefined,
      async ({ permission, state, send }) => {
        const expected = inherit ? "inherit" : "dontAsk";
        if (!inherit) await permission.selectOption("dontAsk");
        const initial = await state();
        const body = await send();
        assert.equal(initial.permission, expected);
        assert.equal(initial.plan, "false");
        assert.equal(body.permissionMode, expected);
        assert.equal(body.plan, undefined);
        assert.doesNotMatch(initial.title ?? "", /始终单独确认/);
      });
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify({ total: 7, failed: failures }));
if (failures.length) process.exitCode = 1;
