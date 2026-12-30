// Render real task snapshots and exercise the watch reconnect + history path.
import assert from "node:assert/strict";
import { fixturePath, installTaskWatch, launchBrowser } from "./browser-fixture.mjs";

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ locale: "zh-CN", serviceWorkers: "block" });
  page.setDefaultTimeout(10000);
  const errors = [], posts = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const cwd = fixturePath("desk-output");
  const id = "10203040-1111-4111-8111-111111111111";
  const task = { id, cwd, runId: "reply", summary: "测试会话", status: "running", started: 1 };
  const question = { role: "user", text: "测试结束原因" };
  const answer = { role: "assistant", text: "已收到的正文" };
  const limit = { role: "status", turnEnd: "output_limit", text: "已达到本次回复的输出上限，内容可能不完整。" };
  let messages = [question];
  await installTaskWatch(page);
  await page.route("**/api/claude**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/api/claude") {
      posts.push(request.postDataJSON().prompt);
      const events = [{ id, cwd, delta: "中断前的正文" }, { turnEnd: "output_limit", error: "fixture-private-error" }];
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: events.map((event) => JSON.stringify(event)).join("\n") + "\n",
      });
    }
    if (url.pathname !== "/api/claude") return route.fulfill({ json: { tasks: [] } });
    if (url.searchParams.has("id")) return route.fulfill({ json: { messages } });
    return route.fulfill({ json: { defaultCwd: cwd, sessions: [{ sessionId: id, cwd, summary: task.summary, lastModified: 1 }] } });
  });
  const transcript = page.locator(".chat-transcript");
  const status = transcript.locator("[data-turn-end]");
  const text = transcript.getByText(answer.text, { exact: true });
  const send = (event) => page.evaluate((event) => window.sendTaskEvent(event), event);
  await page.goto("http://127.0.0.1:30142/claude#session=" + id, { timeout: 60000 });
  await transcript.getByText(question.text, { exact: true }).waitFor();
  await page.locator('[aria-label="同步在线"]').waitFor();
  const live = { id, runId: task.runId, turn: [answer] };
  await send({ tasks: [task], live });
  await text.waitFor();
  assert.equal(await status.count(), 0);
  await send({ tasks: [task], live: { ...live, turn: [] },
    patch: { runId: task.runId, changes: [[1, limit]] } });
  await status.waitFor();
  assert.equal(await status.getAttribute("data-turn-end"), "output_limit");
  assert.equal(await status.locator("button, a, pre, code").count(), 0);
  messages = [question, answer, limit];
  await page.evaluate(() => window.disconnectTaskWatch());
  await page.locator('[aria-label="同步在线"]').waitFor({ state: "hidden" });
  await page.locator('[aria-label="同步在线"]').waitFor();
  await text.waitFor();
  await status.waitFor();
  assert.equal(await status.count(), 1);
  await send({ tasks: [{ ...task, status: "completed", turnEnd: limit.turnEnd, ended: 2 }] });
  await page.getByRole("button", { name: /后台任务/ }).click();
  await page.getByText(/输出已达上限.*测试会话/).first().waitFor({ state: "attached" });
  assert.equal(await status.count(), 1, "persisted reason should not be repeated in the transcript");
  messages = [
    ...messages,
    { role: "user", text: "测试上下文" },
    { role: "status", turnEnd: "context_limit", text: "上下文窗口已满。可手动执行 /compact 或新建会话。" },
    { role: "user", text: "测试取消" },
    { role: "status", turnEnd: "stopped", text: "本轮已停止。" },
    { role: "user", text: "没有结束元数据" },
    { role: "status", turnEnd: "unknown", text: "本轮没有可显示的回复，结束原因未知。" },
    { role: "user", text: "测试异常" },
    { role: "status", turnEnd: "error", text: "Claude Code 请求失败，请检查认证、模型和网络。" },
  ];
  await page.reload({ timeout: 60000 });
  await transcript.locator('[data-turn-end="error"][role="alert"]').waitFor();
  assert.deepEqual(await status.evaluateAll((rows) => rows.map((el) => el.dataset.turnEnd)),
    ["output_limit", "context_limit", "stopped", "unknown", "error"]);
  assert.equal(await text.count(), 1);
  assert.equal(await status.locator("button, a, pre, code").count(), 0);
  assert.deepEqual(posts, []);
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("测试直接响应");
  await input.press("Enter");
  await transcript.getByText("中断前的正文", { exact: true }).waitFor();
  await transcript.locator('[data-turn-end="output_limit"]').nth(1).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /fixture-private-error/);
  assert.deepEqual(posts, ["测试直接响应"]);
  // The final live snapshot and "ended" can be batched into one render.
  // The history read can reconstruct the launch without its completion.
  const next = { ...task, runId: "late-agent", started: 3 };
  const agent = { id: "child", status: "completed" };
  const tool = { id: "call", name: "Agent", input: {}, output: "Async agent launched", status: "done", agent };
  const row = { role: "assistant", text: "", tool };
  const warning = { role: "assistant", text: "末帧警告 **原文**", commandOutput: true, commandError: true };
  messages = [question, { ...row, tool: {
    ...tool, agent: { ...agent, status: "stopped", inferred: true }, status: "error",
  } }, { ...answer, text: "已重读历史" }];
  await page.evaluate(({ task, row, warning }) => {
    window.sendTaskEvent({ tasks: [task], live: {
      id: task.id, runId: task.runId, turnEnd: "completed", turn: [row, warning],
    } });
    window.sendTaskEvent({ tasks: [{ ...task, ended: 4, status: "completed", turnEnd: "completed" }] });
  }, { task: next, row, warning });
  await transcript.getByText("已重读历史", { exact: true }).waitFor();
  await transcript.locator('[data-claude-status="done"]').waitFor();
  await transcript.getByText(warning.text, { exact: true }).waitFor();
  await send({ tasks: [{ ...next, runId: "another-run", started: 5 }] });
  await transcript.getByText(warning.text, { exact: true }).waitFor({ state: "hidden" });
  assert.deepEqual(posts, ["测试直接响应"]);
  assert.deepEqual(errors, []);
  console.log("Turn status in deltas, reconnect, completed task and refreshed history passed without a follow-up request");
} finally {
  await browser.close();
}
