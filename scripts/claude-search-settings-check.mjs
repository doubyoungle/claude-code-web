// Browser regression test for full-text search, session UI state and redacted settings.
import assert from "node:assert/strict";
import { launchBrowser, fixturePath } from "./browser-fixture.mjs";

const origin = "http://127.0.0.1:30142";
const cwd = fixturePath("claude-search-settings-test");
const activeA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const activeB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const archivedC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MASK = "••••••••";
const SECRET = "secret-value-SHOULD-NOT-LEAK";
const messages = new Map([
  [
    activeA,
    [
      { uuid: "u-alpha", role: "user", text: "Alpha 第一问" },
      { uuid: "a-alpha", role: "assistant", text: "Alpha 回答" },
      ...Array.from({ length: 9 }, (_, i) => ({
        uuid: "tool-" + i,
        role: "assistant",
        text: "",
        tool: { id: "lookup-" + i, name: "Glob", input: { pattern: "*" }, status: i ? "done" : "error" },
      })),
      {
        uuid: "t-alpha",
        role: "assistant",
        text: "",
        tool: {
          id: "call_read",
          name: "Read",
          input: { file_path: fixturePath("example.txt") },
          output: "needle tool result from read",
          status: "done",
        },
      },
      { uuid: "a-final", role: "assistant", text: "Alpha 完成" },
      {
        role: "assistant",
        text: "",
        tool: { id: "waiting", name: "Bash", input: { command: "pwd" }, status: "pending" },
      },
    ],
  ],
  [
    activeB,
    [
      { uuid: "u-beta", role: "user", text: "needle user prompt" },
      { uuid: "a-beta", role: "assistant", text: "Beta 回答" },
    ],
  ],
  [
    archivedC,
    [
      { uuid: "u-arch", role: "user", text: "归档对话" },
      { uuid: "a-arch", role: "assistant", text: "旧回答" },
    ],
  ],
]);
const sessions = [
  { sessionId: activeA, cwd, summary: "Alpha 会话", lastModified: 1_000 },
  { sessionId: activeB, cwd, summary: "Beta 会话", lastModified: 2_000 },
  { sessionId: archivedC, cwd, summary: "已归档项目记录", lastModified: 500 },
];
let uiState = { pinned: [], archived: [archivedC] };
let settingsRevision = "rev-1";
let settingsView = {
  settings: {
    model: "sonnet",
    effortLevel: "high",
    language: "Chinese",
    permissions: {
      defaultMode: "default",
      allow: ["Read"],
      deny: [],
      ask: [],
      additionalDirectories: [],
    },
    env: { ANTHROPIC_BASE_URL: "https://gateway.example.test", ANTHROPIC_AUTH_TOKEN: MASK },
    cleanupPeriodDays: 30,
    hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] },
  },
  secretFields: ["env.ANTHROPIC_AUTH_TOKEN"],
  revision: settingsRevision,
  exists: true,
  path: fixturePath("claude-search-settings-home/.claude/settings.json"),
  displayPath: "~/.claude/settings.json",
};
const searchRequests = [];
const lateSearch = Promise.withResolvers();
const releaseLateSearch = Promise.withResolvers();
let settingsPost = null;

function jsonResponse(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/claude**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path.endsWith("/watch")) {
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: JSON.stringify({ tasks: [], ready: true }) + "\n",
      });
    }
    if (path.endsWith("/ui-state")) {
      if (request.method() === "GET") return jsonResponse(route, uiState);
      const body = request.postDataJSON();
      assert(["pin", "unpin", "archive", "unarchive"].includes(body.action));
      const target = body.action === "pin" || body.action === "unpin" ? "pinned" : "archived";
      uiState = {
        ...uiState,
        [target]: [body.id, ...uiState[target].filter((id) => id !== body.id)],
      };
      if (body.action === "unpin" || body.action === "unarchive")
        uiState = { ...uiState, [target]: uiState[target].filter((id) => id !== body.id) };
      return jsonResponse(route, uiState);
    }
    if (path.endsWith("/search")) {
      searchRequests.push(Object.fromEntries(url.searchParams));
      const query = (url.searchParams.get("q") ?? "").toLowerCase();
      if (query === "needle-late") {
        lateSearch.resolve();
        await releaseLateSearch.promise;
      }
      const archived = url.searchParams.get("archived") === "1";
      const matches =
        query.includes("needle") && !archived
          ? [
              {
                sessionId: activeA,
                cwd,
                summary: "Alpha 会话",
                kind: "tool",
                uuid: "t-alpha",
                toolUseId: "call_read",
                snippet: "needle tool result from read",
                score: 10,
                lastModified: 1_000,
              },
              {
                sessionId: activeB,
                cwd,
                summary: "Beta 会话",
                kind: "user",
                uuid: "u-beta",
                snippet: "needle user prompt",
                score: 9,
                lastModified: 2_000,
              },
            ]
          : [];
      return jsonResponse(route, { query, archived, matches, truncated: false });
    }
    if (path.endsWith("/settings")) {
      if (request.method() === "GET") return jsonResponse(route, settingsView);
      settingsPost = request.postDataJSON();
      settingsRevision = "rev-2";
      settingsView = {
        ...settingsView,
        settings: settingsPost.settings,
        revision: settingsRevision,
      };
      return jsonResponse(route, settingsView);
    }
    if (request.method() !== "GET") return jsonResponse(route, { error: "unexpected POST" }, 400);
    if (url.searchParams.has("id")) {
      const selected = url.searchParams.get("id");
      return jsonResponse(route, { messages: messages.get(selected) ?? [] });
    }
    return jsonResponse(route, {
      version: "test",
      defaultCwd: cwd,
      sessions,
      uiState,
      models: ["sonnet", "opus"],
      defaultModel: "sonnet",
      defaultEffort: "high",
    });
  });

  await page.goto(origin + "/");
  await page.locator(".session-tree-main").filter({ hasText: "Beta 会话" }).waitFor();
  const visibleTitles = () => page.locator(".session-tree-session .session-tree-title").allTextContents();
  assert.deepEqual(await visibleTitles(), ["Beta 会话", "Alpha 会话"]);

  const row = (name) => page.locator(".session-tree-session").filter({ hasText: name });
  await row("Alpha 会话").getByRole("button", { name: "会话操作" }).click();
  await page.getByRole("menuitem", { name: /置顶/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="已置顶"]').length === 1);
  assert.deepEqual(await visibleTitles(), ["Alpha 会话", "Beta 会话"]);
  assert.deepEqual(uiState.pinned, [activeA]);

  await row("Beta 会话").getByRole("button", { name: "会话操作" }).click();
  await page.getByRole("menuitem", { name: /归档会话/ }).click();
  await page.waitForFunction(
    () => ![...document.querySelectorAll(".session-tree-title")].some((el) => el.textContent === "Beta 会话"),
  );
  await page.locator('[data-session-view="archived"]').click();
  await page.getByText("Beta 会话", { exact: true }).waitFor();
  assert.deepEqual(await visibleTitles(), ["Beta 会话", "已归档项目记录"]);
  await row("Beta 会话").getByRole("button", { name: "会话操作" }).click();
  await page.getByRole("menuitem", { name: /取消归档/ }).click();
  await page.waitForFunction(() => document.querySelectorAll(".session-tree-session").length === 1);
  assert.deepEqual(await visibleTitles(), ["已归档项目记录"]);
  assert.deepEqual(uiState.archived, [archivedC]);
  await page.locator('[data-session-view="active"]').click();
  await page.locator(".session-tree-main").filter({ hasText: "Alpha 会话" }).waitFor();
  assert.deepEqual(await visibleTitles(), ["Alpha 会话", "Beta 会话"]);
  console.log("Pin ordering, archive view, restore and active view passed");

  await row("Alpha 会话").locator(".session-tree-main").click();
  const group = page.locator('[data-tool-group="10"]');
  const toggle = group.getByRole("button", { name: /10 次工具调用/ });
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.match(await toggle.innerText(), /1 失败/);
  assert.equal(await group.locator("[data-claude-status]").count(), 0);
  await page.locator('[data-claude-status="pending"]').waitFor();
  await toggle.click();
  assert.equal(await group.locator("[data-claude-status]").count(), 10);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");

  // Web preferences apply to the current transcript without saving Claude configuration.
  const settingsButton = page.getByRole("button", { name: "设置", exact: true });
  await settingsButton.click();
  const webDialog = page.locator("dialog[open]");
  await webDialog.getByRole("tab", { name: "Web 偏好" }).click();
  const groupThreshold = webDialog.getByLabel("连续调用自动折叠");
  await webDialog.getByLabel("失败或被拒绝的调用始终单独显示").check();
  await page.locator('[data-tool-group="9"]').waitFor();
  await page.locator('[data-claude-status="error"]').waitFor();
  await groupThreshold.selectOption("0");
  assert.equal(await page.locator("[data-tool-group]").count(), 0);
  assert.equal(await page.locator("[data-claude-status]").count(), 11);
  await webDialog.getByLabel("显示对话导航与快速跳转").uncheck();
  await page.locator('[data-rail="false"]').waitFor();
  await webDialog.getByLabel("发送快捷键").selectOption("ctrlEnter");
  await webDialog.getByLabel("终端字号").selectOption("18");
  await webDialog.getByRole("button", { name: "关闭设置" }).click();
  assert.equal(settingsPost, null);
  assert.equal(await page.evaluate(() => localStorage.getItem("claude-enter-send-mode")), "ctrlEnter");
  await settingsButton.click();
  await webDialog.getByRole("tab", { name: "Web 偏好" }).click();
  assert.equal(await groupThreshold.inputValue(), "0");
  assert.equal(await webDialog.getByLabel("终端字号").inputValue(), "18");
  page.once("dialog", (dialog) => dialog.accept());
  await webDialog.getByRole("button", { name: "恢复 Web 默认偏好" }).click();
  await toggle.waitFor();
  await page.locator('[data-rail="true"]').waitFor();
  await webDialog.getByRole("button", { name: "关闭设置" }).click();
  assert.equal(settingsPost, null);
  console.log("Browser preferences, grouping, navigation, shortcut and reset passed");

  const search = page.getByLabel("搜索会话", { exact: true });
  await search.fill("needle");
  const results = page.locator('section[aria-label="全文搜索结果"]');
  await results.locator('button[data-search-result="tool"]').waitFor();
  assert.equal(await results.locator("button[data-search-result]").count(), 2);
  assert.equal(searchRequests.at(-1).q, "needle");
  assert.equal(searchRequests.at(-1).archived, "0");
  await search.fill("query-with-no-results");
  assert.equal(await results.locator("button[data-search-result]").count(), 0, "stale matches during debounce");
  await search.press("Enter");
  await results.getByText("无匹配", { exact: true }).waitFor();
  await search.fill("needle-late");
  await lateSearch.promise;
  await search.fill("another-query-with-no-results");
  await results.getByText("无匹配", { exact: true }).waitFor();
  releaseLateSearch.resolve();
  assert.equal(await results.locator("button[data-search-result]").count(), 0, "obsolete search response became visible");
  await search.fill("needle");
  await results.locator('button[data-search-result="tool"]').waitFor();
  assert.match(await results.innerText(), /用户/);
  assert.match(await results.innerText(), /工具/);

  await results.locator('button[data-search-result="tool"]').click();
  await page.waitForURL((url) => url.hash.includes(activeA));
  const toolTarget = page.locator('[data-claude-locator="tool:call_read"]');
  await toolTarget.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  console.log("Tool groups collapse, disclosure, approval visibility and search expansion passed");
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-claude-locator="tool:call_read"]');
    return !!el && getComputedStyle(el).animationName !== "none";
  });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-claude-locator="tool:call_read"]');
    const scroller = el?.closest(".chat-transcript")?.parentElement;
    if (!el || !scroller) return false;
    const rect = el.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    return rect.bottom > bounds.top && rect.top < bounds.bottom;
  });

  const userResult = results.locator('button[data-search-result="user"]');
  await page.waitForFunction(() => !document.querySelector('button[data-search-result="user"]')?.disabled);
  await userResult.click();
  await page.waitForURL((url) => url.hash.includes(activeB));
  const userTarget = page.locator('[data-claude-locator="message:u-beta"]');
  await userTarget.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-claude-locator="message:u-beta"]');
    return !!el && getComputedStyle(el).animationName !== "none";
  });
  console.log("Full-text search kinds, locate scroll/highlight for tool and user passed");

  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor();
  const modelInput = dialog.getByLabel("默认模型", { exact: true });
  await modelInput.waitFor();
  assert.equal(await modelInput.inputValue(), "sonnet");
  assert.match(await dialog.innerText(), /Claude Code CLI 管理这些配置/);
  assert.match(await dialog.innerText(), /1 项密钥已掩码/);
  assert.equal((await dialog.innerText()).includes(SECRET), false);
  const tokenInput = dialog.getByLabel("环境变量值 ANTHROPIC_AUTH_TOKEN", { exact: true });
  assert.equal(await tokenInput.inputValue(), MASK);
  assert.equal(await tokenInput.getAttribute("type"), "password");
  await dialog.getByRole("button", { name: "添加环境变量" }).click();
  await dialog.getByLabel("环境变量值 3", { exact: true }).fill("draft");
  await dialog.getByText(/环境变量缺少名称/).waitFor();
  await dialog.getByText(/有未保存更改/).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "保存设置", exact: true }).isDisabled(), true);
  await dialog.getByLabel("删除环境变量 3", { exact: true }).click();
  await dialog.getByText("设置已同步", { exact: true }).waitFor();
  await modelInput.fill("opus");
  const allowRules = dialog.getByLabel("允许规则", { exact: true });
  await allowRules.focus();
  await allowRules.selectText();
  await allowRules.press("Backspace");
  await allowRules.pressSequentially("Read");
  await allowRules.press("Enter");
  await allowRules.pressSequentially("Write");
  const rule = "Read(//C/Users/测试/**)";
  await allowRules.press("Enter");
  await page.keyboard.insertText(rule);
  assert.equal(await allowRules.inputValue(), `Read\nWrite\n${rule}`);
  await dialog.getByRole("tab", { name: "Web 偏好" }).click();
  await page.keyboard.press("Control+s");
  assert.equal(settingsPost, null);
  await dialog.getByRole("tab", { name: "常用设置" }).click();
  assert.equal(await modelInput.inputValue(), "opus");

  await dialog.getByRole("tab", { name: "完整 JSON", exact: true }).click();
  const raw = dialog.getByLabel("设置 JSON", { exact: true });
  await raw.waitFor();
  const initialRaw = await raw.inputValue();
  assert.equal(initialRaw.includes(SECRET), false);
  assert.equal(initialRaw.includes(MASK), true);
  const edited = JSON.parse(initialRaw);
  edited.cleanupPeriodDays = 45;
  await raw.fill(JSON.stringify(edited, null, 2));
  await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
  await dialog.getByText(/已保存到 ~\/\.claude\/settings\.json/).waitFor();
  assert.ok(settingsPost);
  assert.equal(settingsPost.expectedRevision, "rev-1");
  assert.equal(settingsPost.settings.model, "opus");
  assert.equal(settingsPost.settings.cleanupPeriodDays, 45);
  assert.equal(settingsPost.settings.env.ANTHROPIC_AUTH_TOKEN, MASK);
  assert.equal(JSON.stringify(settingsPost).includes(SECRET), false);
  assert.deepEqual(settingsPost.settings.permissions.allow, ["Read", "Write", rule]);
  await dialog.getByRole("button", { name: "关闭设置" }).click();
  await dialog.waitFor({ state: "detached" });
  console.log("Redacted settings form, full JSON edit, mask preservation and save passed");
  settingsView = { ...settingsView, pluginBusy: true };
  await settingsButton.click();
  await dialog.getByText("只读快照").waitFor();
  assert.ok(await dialog.getByRole("button", { name: "保存设置" }).isDisabled());
  await dialog.getByRole("button", { name: "关闭设置" }).click();
  settingsView = { ...settingsView, pluginBusy: false };
  let archived = false;
  const slow = [];
  await page.route("**/api/claude/resources", async (route) => {
    const { action } = route.request().postDataJSON();
    if (action === "mcp") {
      await new Promise((resolve) => slow.push(resolve));
      return jsonResponse(route, { servers: [] });
    }
    if (action === "skills") {
      if (archived) return route.abort();
      return jsonResponse(route, { skills: ["fixture-skill"] });
    }
    if (action === "read") return jsonResponse(route, { revision: "abc", text: "fixture" });
    if (action === "archive") {
      archived = true;
      return jsonResponse(route, {});
    }
    throw Error(action);
  });
  for (let i = 0; i < 2; i++) {
    await settingsButton.click();
    await dialog.getByRole("button", { name: "资源管理" }).click();
    await dialog.getByText("正在处理…").waitFor();
    if (!i) await dialog.getByRole("button", { name: "关闭设置" }).click();
  }
  await dialog.getByRole("button", { name: "Skills", exact: true }).click();
  const skill = dialog.getByRole("button", { name: "fixture-skill" });
  await skill.waitFor();
  slow.forEach((done) => done());
  await skill.click();
  page.once("dialog", (d) => d.accept());
  await dialog.getByRole("button", { name: "归档技能" }).click();
  await dialog.getByText(/技能已归档，但列表刷新失败/).waitFor();
  assert.equal(await skill.count(), 0);
  await dialog.getByRole("button", { name: "关闭设置" }).click();
  console.log("Read-only settings, remount, tab switching and archive refresh failure passed");
  if (process.env.UI_CAPTURE) await page.screenshot({ path: process.env.UI_CAPTURE });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
