import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { POST } = await jiti.import("./route.ts");
const { startJob, publish, completeJob, dismiss } = await jiti.import("../tasks/store.ts");
test("child controls target only a live child of the selected run", async (t) => {
  const id = randomUUID(),
    cwd = "/tmp/project",
    job = startJob(id, cwd, [], "test", new AbortController());
  t.after(() => {
    completeJob(job);
    dismiss(id);
  });
  const agentId = "agent1",
    toolId = "tool1",
    runId = job.info.runId;
  const calls = [];
  job.controls = {
    stopTask: async (id) => {
      calls.push(["stop", id]);
    },
    backgroundTasks: async (id) => {
      calls.push(["background", id]);
      return true;
    },
  };
  const agent = { id: agentId, status: "running" };
  const child = { name: "Agent", id: toolId, agent, input: {}, status: "running" };
  const update = () =>
    publish(job, { tool: { id: "parent", name: "Agent", input: {}, status: "running", children: [child] } });
  const send = async (action, override = {}) =>
    (
      await POST(
        new Request("http://localhost:30142/api/claude/subagent", {
          method: "POST",
          headers: { host: "localhost:30142", "x-claude-web": "1" },
          body: JSON.stringify({ id, cwd, runId, agentId, toolId, action, ...override }),
        }),
      )
    ).status;
  assert.equal(await send("stop"), 409);
  update();
  assert.equal(await send("stop", { runId: randomUUID() }), 409);
  assert.equal(await send("stop", { agentId: "other" }), 409);
  assert.equal(await send("stop", { cwd: "/tmp/other" }), 409);
  assert.equal(await send("background"), 200);
  assert.equal(await send("stop"), 200);
  agent.status = "completed";
  update();
  assert.equal(await send("stop"), 409);
  assert.deepEqual(calls, [
    ["background", toolId],
    ["stop", agentId],
  ]);
  assert.equal(job.controller.signal.aborted, false);
});
