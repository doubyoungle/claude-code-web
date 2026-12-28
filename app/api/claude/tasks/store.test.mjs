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

test("cancelling preparation aborts only its owner and a late stop cannot affect a successor", async () => {
  const { prepareSubmission, releaseSubmission, cancelSubmission } = await import("./store.ts");
  const a = new AbortController();
  const b = new AbortController();
  assert.equal(prepareSubmission("prepare-1", a), true);
  assert.equal(prepareSubmission("prepare-1", b), false);
  releaseSubmission("prepare-1", b);
  assert.ok(cancelSubmission("prepare-1"));
  assert.ok(cancelSubmission("prepare-1"));
  assert.equal(a.signal.aborted, true);
  assert.equal(b.signal.aborted, false);
  releaseSubmission("prepare-1", a);
  const job = startJob("session-1", "/tmp", [], "q", b, "prepare-2");
  assert.ok(cancelSubmission("prepare-2"));
  assert.ok(stopJob(job.info.id, job.info.runId));
  completeJob(job);
  assert.ok(stopJob(job.info.id, job.info.runId));
  const next = startJob(job.info.id, "/tmp", [], "next", new AbortController(), "prepare-3");
  assert.equal(stopJob(job.info.id, job.info.runId), false);
  cancelSubmission("prepare-2");
  assert.equal(next.controller.signal.aborted, false);
  completeJob(next);
  dismiss(job.info.id);
});

test("submission receipts survive job completion and dismissal without keeping prompt data", async () => {
  const { prepareSubmission, releaseSubmission, submissionStatus } = await import("./store.ts");
  const controller = new AbortController();
  const key = "receipt-test";
  assert.deepEqual(submissionStatus(key), { status: "unknown" });
  assert.equal(prepareSubmission(key, controller), true);
  assert.deepEqual(submissionStatus(key), { status: "pending" });
  const job = startJob("receipt-session", "/tmp", [], "private prompt", controller, key);
  const expected = { status: "accepted", task: { id: job.info.id, cwd: job.info.cwd, runId: job.info.runId } };
  assert.deepEqual(submissionStatus(key), expected);
  releaseSubmission(key, controller);
  completeJob(job);
  dismiss(job.info.id);
  assert.deepEqual(submissionStatus(key), expected);
  assert.deepEqual(submissionStatus("another-request"), { status: "unknown" });
});
