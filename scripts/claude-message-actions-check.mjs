// Browser regression test for message actions, task progress and subagents.
import assert from "node:assert/strict";
import { launchBrowser, fixturePath } from "./browser-fixture.mjs";

const origin = "http://127.0.0.1:30142";
const cwd = fixturePath("claude-actions-test");
const id = "11111111-1111-4111-8111-111111111111";
const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/HH8AAAAASUVORK5CYII=";
const original = [
  { uuid: "u1", role: "user", text: "第一问" },
  {
    uuid: "ag1",
    role: "assistant",
    text: "",
    tool: {
      id: "call-agent",
      name: "Agent",
      input: { description: "检查项目", subagent_type: "Explore", prompt: "Inspect" },
      status: "running",
      agent: {
        id: "agent-1",
        type: "Explore",
        status: "running",
        progress: "正在调用 Read",
        calls: 1,
        tokens: 321,
        duration: 1200,
        depth: 1,
      },
      children: [
        {
          id: "call-read",
          name: "Read",
          input: { file_path: fixturePath("example.txt") },
          status: "done",
          output: "NESTED_FILE_CONTENT",
        },
      ],
    },
  },
  { uuid: "a1", role: "assistant", text: "第一答" },
  { uuid: "u-todo", role: "user", text: "跟踪进度" },
  {
    uuid: "todo-1",
    role: "assistant",
    text: "",
    tool: {
      id: "call-todo",
      name: "TodoWrite",
      input: {
        todos: [
          { content: "检查文件", status: "completed", activeForm: "正在检查文件" },
          { content: "运行测试", status: "in_progress", activeForm: "正在运行测试" },
        ],
      },
      status: "done",
      output: "Todo list updated",
    },
  },
  { uuid: "u2", role: "user", text: "第二问" },
  { uuid: "a2", role: "assistant", text: "第二答" },
  {
    uuid: "u3",
    role: "user",
    text: "附件",
    attachments: [{ name: "blue.png", mimeType: "image/png", data: image }],
  },
  { uuid: "a3", role: "assistant", text: "第三答" },
];
const sessions = new Map([[id, { summary: "原始会话", cwd, messages: structuredClone(original) }]]);
const catalog = [{ sessionId: id, summary: "原始会话", cwd, lastModified: Date.now() }];
const jobs = new Map();
const runtimeTasks = [];
const actions = [];
let branchSequence = 0;
let sessionSequence = 0;
let messageSequence = 0;
const branchId = () => "22222222-2222-4222-8222-" + String(++branchSequence).padStart(12, "0");
const newSessionId = () => "33333333-3333-4333-8333-" + String(++sessionSequence).padStart(12, "0");
const newMessageId = () => "44444444-4444-4444-8444-" + String(++messageSequence).padStart(12, "0");

function fork(body) {
  const source = sessions.get(body.id);
  if (!source) throw Error("missing source session");
  if (!body.messageId) {
    const sessionId = branchId();
    sessions.set(sessionId, { summary: "分支", cwd: body.cwd, messages: structuredClone(source.messages) });
    catalog.push({ sessionId, summary: "分支", cwd: body.cwd, lastModified: Date.now() });
    return { id: sessionId };
  }
  const index = source.messages.findIndex((message) => message.uuid === body.messageId);
  if (index < 0) throw Error("missing fork message");
  if (body.before && source.messages[index].role !== "user") throw Error("before must target user message");
  if (body.before && index === 0) return { id: null };
  const messages = structuredClone(source.messages.slice(0, body.before ? index : index + 1));
  const sessionId = branchId();
  sessions.set(sessionId, { summary: "分支", cwd: body.cwd, messages });
  catalog.push({ sessionId, summary: "分支", cwd: body.cwd, lastModified: Date.now() });
  return { id: sessionId };
}

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let restoreCount = 0;
  let reconciling = false;
  await page.route("**/api/cwd/validate", (route) => route.fulfill({ json: { cwd, success: true } }));
  await page.route("**/api/claude**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "POST") {
      const body = req.postDataJSON();
      if (url.pathname.endsWith("/subagent")) {
        assert.equal(body.agentId, "agent-1");
        assert.equal(body.action, "history");
        return route.fulfill({ json: { messages: [{ role: "assistant", text: "SIDECHAIN_HISTORY" }] } });
      }
      if (url.pathname.endsWith("/checkpoint")) {
        if (body.action === "restore") {
          assert.equal(body.confirm, "a".repeat(64));
          assert.equal(body.uuid, "u1");
          restoreCount++;
          reconciling = true;
          return route.abort();
        }
        if (body.action === "timeline")
          return route.fulfill({
            json: {
              timeline: [
                { uuid: "u1", title: "第一问", tracked: 1 },
                { uuid: "u2", title: "第二问", tracked: 2 },
              ],
            },
          });
        assert.equal(body.action, "preview");
        if (reconciling) {
          reconciling = false;
          return route.fulfill({ json: { filesChanged: [], canRewind: true } });
        }
        return route.fulfill({
          json: {
            fingerprint: "a".repeat(64),
            filesChanged: ["test.txt"],
            diffs: [{ path: "test.txt", oldText: "now", newText: "before_" + body.uuid }],
          },
        });
      }
      if (url.pathname.endsWith("/session")) {
        actions.push({ path: "session", body });
        return route.fulfill({ json: fork(body) });
      }
      if (url.pathname.endsWith("/approval") || url.pathname.endsWith("/tasks")) {
        return route.fulfill({ status: 409, json: { error: "unexpected action" } });
      }
      actions.push({ path: "send", body });
      const target = body.id || newSessionId();
      if (!sessions.has(target)) {
        sessions.set(target, { summary: "新会话", cwd: body.cwd, messages: [] });
        catalog.push({ sessionId: target, summary: "新会话", cwd: body.cwd, lastModified: Date.now() });
      }
      const task = {
        id: target,
        runId: "run-" + (branchSequence + sessionSequence + messageSequence + 1),
        cwd: body.cwd,
        summary: body.prompt || "附件",
        status: "running",
        started: Date.now(),
      };
      runtimeTasks.push(task);
      const user = {
        uuid: newMessageId(),
        role: "user",
        text: body.prompt || "附件",
        ...(body.attachments?.length && { attachments: body.attachments }),
      };
      jobs.set(target, { task, base: [...sessions.get(target).messages, user] });
      return route.fulfill({ status: 202, json: { task } });
    }
    if (url.pathname.endsWith("/watch")) {
      const selected = url.searchParams.get("id");
      const job = selected ? jobs.get(selected) : undefined;
      const event = {
        tasks: runtimeTasks,
        ...(job && { live: { id: job.task.id, runId: job.task.runId, turn: [] } }),
        ready: true,
      };
      return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify(event) + "\n" });
    }
    const selected = url.searchParams.get("id");
    if (selected) {
      const job = jobs.get(selected);
      return route.fulfill({ json: { messages: job ? job.base : (sessions.get(selected)?.messages ?? []) } });
    }
    return route.fulfill({
      json: { version: "test", defaultCwd: cwd, sessions: catalog, tasks: runtimeTasks },
    });
  });

  const openOriginal = async () => {
    await page.locator(".session-tree-main").filter({ hasText: "原始会话" }).first().click();
    await page.waitForURL((url) => url.hash.includes(id));
    await page.getByText("第三答", { exact: true }).waitFor();
  };
  const waitForRunning = async () => {
    await page.getByText("Claude 正在回复…", { exact: true }).waitFor();
  };

  await page.goto(origin + "/");
  await openOriginal();

  await page.getByText("任务进度 1/2", { exact: true }).waitFor();
  await page.getByText("正在运行测试", { exact: true }).waitFor();
  assert.equal(await page.getByText("检查文件", { exact: true }).isVisible(), true);
  assert.equal(await page.locator("details[open]").filter({ hasText: "任务进度 1/2" }).count(), 1);

  const agentCard = page.locator("[data-claude-status=running]");
  await agentCard.getByText("子代理 · Explore", { exact: true }).waitFor();
  assert.equal(await agentCard.getByText("运行中", { exact: true }).isVisible(), true);
  await agentCard.locator("button[aria-expanded=false]").click();
  await agentCard.getByText("正在调用 Read", { exact: true }).waitFor();
  await agentCard.getByText(/Explore · 深度 1 · 321 tokens · 1\.2 秒/).waitFor();
  await agentCard.getByText("Read", { exact: true }).waitFor();
  console.log("Task progress and nested live subagent cards passed");
  await agentCard.getByText("查看子代理对话").click();
  const conversation = page.getByRole("dialog", { name: "子代理对话" });
  await conversation.getByText("SIDECHAIN_HISTORY").waitFor();
  await conversation.getByText("关闭").click();
  await page.locator('[data-message-actions="u1"]').getByText("代码回滚").click();
  const timeline = page.getByLabel("文件检查点时间线");
  await timeline.getByText("第二问").click();
  await page.locator("dialog[open] summary").filter({ hasText: "test.txt" }).click();
  await page
    .locator("dialog[open]")
    .getByText(/before_u2/)
    .first()
    .waitFor();
  await page.locator("dialog[open]").getByText("取消").click();
  console.log("Child transcript and checkpoint timeline diff passed");

  const rollback = page.locator('[data-message-actions="u1"]').getByText("代码回滚");
  const modal = page.locator("dialog[open]");
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.checkpointWait = { stage: "", waiting: false, aborted: 0 };
    window.fetch = (url, options) => {
      const state = window.checkpointWait;
      const action = url === "/api/claude/checkpoint" ? JSON.parse(options.body).action : null;
      if (
        state.stage &&
        (state.stage === action || (state.stage === "validate" && url === "/api/cwd/validate"))
      ) {
        state.waiting = true;
        return new Promise((_, reject) => {
          options.signal?.addEventListener("abort", () => {
            state.aborted++;
            state.waiting = false;
            reject(options.signal.reason);
          });
        });
      }
      return fetch(url, options);
    };
  });
  for (const stage of ["validate", "timeline", "preview"]) {
    await page.evaluate((value) => {
      window.checkpointWait.stage = value;
    }, stage);
    await rollback.click();
    await page.waitForFunction(() => window.checkpointWait.waiting);
    if (stage === "timeline") await modal.getByText("关闭").click();
    else await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden", timeout: 1500 });
    await page.waitForFunction(() => !window.checkpointWait.waiting);
  }
  assert.equal(await page.evaluate(() => window.checkpointWait.aborted), 3);
  await page.evaluate(() => {
    window.checkpointWait.stage = "validate";
  });
  await rollback.click();
  await modal.getByText(/超时/).waitFor({ timeout: 15000 });
  await modal.getByText("关闭").click();
  await page.evaluate(() => {
    window.checkpointWait.stage = "restore";
  });
  await rollback.click();
  await modal.getByText("确认回滚文件").dblclick();
  await modal.getByText(/回滚已提交/).waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  await page.evaluate(() => {
    window.checkpointWait.stage = "";
  });
  await rollback.click();
  await modal.getByText(/仍有 1 个文件/).waitFor();
  assert.equal(await modal.getByText("确认回滚文件").count(), 0);
  await modal.getByText("关闭").click();
  await rollback.click();
  await modal.getByText("确认回滚文件").click();
  await modal.getByText(/当前没有可回滚的文件变更/).waitFor();
  assert.equal(restoreCount, 1);
  assert.equal(await modal.getByText("确认回滚文件").count(), 0);
  await modal.getByText("关闭").click();
  console.log("Checkpoint cancellation, timeout, close during restore and read-only reconciliation passed");

  await page.locator('[data-message-actions="a1"] [data-action="fork"]').click();
  await page.waitForURL((url) => url.hash.includes("22222222-2222-4222-8222-000000000001"));
  await page.getByText("第一答", { exact: true }).waitFor();
  assert.deepEqual(actions.at(-1), {
    path: "session",
    body: { action: "fork", id, cwd, messageId: "a1", before: false },
  });
  console.log("Fork from a specific assistant message passed");

  await openOriginal();
  await page.locator('[data-message-actions="a2"] [data-action="regenerate"]').click();
  await page.waitForURL((url) => url.hash.includes("22222222-2222-4222-8222-000000000002"));
  await waitForRunning();
  assert.equal(actions.at(-2).body.before, true);
  await page.getByText("第一答", { exact: true }).first().waitFor();
  await page.getByText("第二问", { exact: true }).first().waitFor();
  assert.equal(actions.at(-2).body.messageId, "u2");
  assert.equal(actions.at(-1).body.id, "22222222-2222-4222-8222-000000000002");
  assert.equal(actions.at(-1).body.prompt, "第二问");
  assert.equal(actions.at(-1).body.attachments, undefined);
  console.log("Regenerate replays the user request on a new branch passed");

  await openOriginal();
  await page.locator('[data-message-actions="u1"] [data-action="edit"]').click();
  const editor = page.getByLabel("编辑消息");
  await editor.fill("改后的第一问");
  await editor.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  assert.equal(await editor.inputValue(), "改后的第一问");
  await page.locator('[data-action="save-edit"]').click();
  await page.waitForURL((url) => url.hash.includes("33333333-3333-4333-8333-000000000001"));
  await waitForRunning();
  assert.equal(actions.at(-2).body.before, true);
  assert.equal(actions.at(-2).body.messageId, "u1");
  assert.equal(actions.at(-1).body.id, undefined);
  assert.equal(actions.at(-1).body.prompt, "改后的第一问");
  console.log("Edit first message creates a fresh session and resends passed");

  await openOriginal();
  await page.locator('[data-message-actions="u3"] [data-action="edit"]').click();
  assert.equal(await editor.inputValue(), "");
  const save = page.locator('[data-action="save-edit"]');
  assert.equal(await save.isDisabled(), false, "attachment-only edit must remain sendable");
  await save.click();
  await page.waitForURL((url) => url.hash.includes("22222222-2222-4222-8222-000000000003"));
  await waitForRunning();
  assert.equal(actions.at(-2).body.messageId, "u3");
  assert.equal(actions.at(-2).body.before, true);
  assert.equal(actions.at(-1).body.prompt, "");
  assert.equal(actions.at(-1).body.attachments.length, 1);
  assert.equal(actions.at(-1).body.attachments[0].name, "blue.png");
  console.log("Attachment-only edit preserves files passed");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
