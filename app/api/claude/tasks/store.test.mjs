import assert from "node:assert/strict";
import test from "node:test";
import { startJob, publish, stopJob, completeJob, subscribeTasks, dismiss, taskList } from "./store.ts";
test("approval snapshots, reconnects and cancellation stay bound to a single run", () => {
  const start = (id) => startJob(id, "/tmp", [], id, new AbortController());
  const a = start("a"),
    b = start("b");
  publish(a, { approval: { requestId: "approval-a" } });
  publish(b, { delta: "B" });
  let last;
  const detach = subscribeTasks("b", (event) => (last = structuredClone(event)));
  assert.equal(last.live.turn[0].text, "B");
  assert.equal(last.live.approval, undefined);
  detach();
  const reconnect = subscribeTasks("a", (event) => (last = structuredClone(event)));
  assert.equal(last.live.approval.requestId, "approval-a");
  assert.equal(stopJob("a", b.info.runId), false);
  assert.equal(stopJob("a", a.info.runId), true);
  assert.equal(b.controller.signal.aborted, false);
  completeJob(a);
  assert.equal(last.live, undefined);
  assert.equal(a.info.status, "stopped");
  const next = start("a");
  assert.equal(stopJob("a", a.info.runId), false);
  publish(a, { delta: "late" });
  assert.equal(next.live.turn.length, 0);
  publish(next, { error: "test" });
  completeJob(next);
  completeJob(b);
  assert.equal(next.info.status, "failed");
  assert.equal(b.info.status, "completed");
  reconnect();
  dismiss("a");
  dismiss("b");
  assert.deepEqual(taskList(), []);
});

test("command output stays separate from adjacent Markdown deltas", () => {
  const job = startJob("compact", "/tmp", [], "/compact", new AbortController());
  publish(job, { delta: "**before**" });
  publish(job, { delta: "[test](x)", commandOutput: true });
  publish(job, { delta: "**after**" });
  assert.deepEqual(job.live.turn, [
    { role: "assistant", text: "**before**" },
    { role: "assistant", text: "[test](x)", commandOutput: true },
    { role: "assistant", text: "**after**" },
  ]);
  completeJob(job);
});

test("stop before registration and after registration targets only the matching submission", async () => {
  const { cancelSubmission, submissionCancelled } = await import("./store.ts");
  assert.ok(cancelSubmission("early"));
  assert.ok(submissionCancelled("early"));
  assert.equal(submissionCancelled("early"), false);
  const a = startJob("test-a", "/tmp", [], "test", new AbortController(), "first");
  const b = startJob("test-b", "/tmp", [], "test", new AbortController(), "second");
  assert.ok(cancelSubmission("first"));
  assert.ok(a.controller.signal.aborted);
  assert.ok(!b.controller.signal.aborted);
  for (const job of [a, b]) {
    completeJob(job);
    dismiss(job.info.id);
  }
});
