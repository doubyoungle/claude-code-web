import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    const cwd = "/tmp/claude-send-recovery";
    const id = "11111111-1111-4111-8111-111111111111";
    const caseState = window.recoveryFixture = { posts: [], peeks: [], scenario: "reject", outcome: "unknown" };
    const original = window.fetch;
    window.fetch = async (input, options = {}) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname === "/api/claude/watch") {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"ready":true,"tasks":[]}\n'));
            options.signal?.addEventListener("abort", () => controller.close(), { once: true });
          },
        }));
      }
      if (url.pathname === "/api/claude/tasks") {
        const body = JSON.parse(options.body);
        caseState.peeks.push(body.requestId);
        return Response.json(caseState.outcome === "accepted" ? {
          status: "accepted",
          task: { id, cwd, runId: "run1", summary: "fixture", started: 1, ended: 2, status: "completed" },
        } : { status: caseState.outcome });
      }
      if (url.pathname === "/api/claude") {
        if (options.method === "POST") {
          const body = JSON.parse(options.body);
          caseState.posts.push({ body, key: options.headers["x-claude-request"] });
          if (caseState.scenario === "reject") return Response.json({ error: "fixture refused" }, { status: 409 });
          if (caseState.scenario === "before-id") return new Response('{"delta":"partial"}\n');
          throw new TypeError("Failed to fetch");
        }
        if (url.searchParams.has("id")) return Response.json({ messages: [{ role: "assistant", text: "fixture history" }] });
        return Response.json({
          version: "fixture", defaultCwd: cwd,
          sessions: [{ sessionId: id, cwd, summary: "Fixture", lastModified: Date.now() }],
          tasks: [], models: ["sonnet"], defaultModel: "sonnet",
        });
      }
      if (url.pathname === "/api/claude/runtime") return Response.json({ auth: "native", version: "fixture", models: [] });
      return original(input, options);
    };
  });
  await page.goto("http://127.0.0.1:30142/claude", { timeout: 90000 });
  await page.locator('button[title="Fixture"]').click();
  await page.getByText("fixture history", { exact: true }).waitFor();
  const input = page.getByLabel("消息", { exact: true });
  const send = page.getByRole("button", { name: "发送", exact: true });
  await input.fill("  original draft  ");
  await input.evaluate(el => {
    const data = new DataTransfer();
    data.items.add(new File(["data"], "proof.txt", { type: "text/plain" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.getByText("proof.txt", { exact: true }).waitFor();
  await send.click();
  await page.getByText("fixture refused", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "  original draft  ", "a definite refusal restores exact text");
  assert.equal(await page.getByText("proof.txt", { exact: true }).count(), 1);

  await page.evaluate(() => { window.recoveryFixture.scenario = "before-id"; });
  await send.click();
  await page.getByText("消息发送状态尚未确认", { exact: true }).click();
  await page.getByRole("button", { name: "重新检查" }).waitFor();
  await input.fill("new draft");
  await page.getByRole("button", { name: "恢复到输入框" }).click();
  assert.equal(await input.inputValue(), "new draft", "manual recovery keeps newer text");
  await page.getByRole("button", { name: "追加到输入框" }).click();
  assert.match(await input.inputValue(), /^new draft\n\n  original draft  $/);
  assert.equal(await page.getByText("proof.txt", { exact: true }).count(), 1);

  await page.evaluate(() => { window.recoveryFixture.scenario = "network"; });
  await send.click();
  await page.getByText("消息发送状态尚未确认", { exact: true }).click();
  await page.getByRole("button", { name: "重新检查" }).waitFor();
  await page.evaluate(() => { window.recoveryFixture.outcome = "accepted"; });
  await page.getByRole("button", { name: "重新检查" }).click();
  await page.getByRole("button", { name: "重新检查" }).waitFor({ state: "hidden" });
  const { posts, peeks } = await page.evaluate(() => window.recoveryFixture);
  assert.equal(posts.length, 3, "checking a receipt never resends");
  assert.equal(peeks.at(-1), posts.at(-1).key);
  assert.equal(posts[1].body.attachments[0].name, "proof.txt");
  assert.deepEqual(errors, []);
  console.log("Exact draft and attachment recovery, newer text, and UUID receipt reconciliation passed");
} finally {
  await browser.close();
}
