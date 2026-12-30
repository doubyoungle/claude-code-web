import { appendDelta } from "../../../../app/claude/command-format.mjs";
import { randomUUID } from "node:crypto";
import type { Message } from "@/app/claude/types";
import type { TaskInfo, TaskSnapshot, TaskEvent, TaskUpdate } from "@/app/claude/task-types";
type Job = {
  requestId?: string;
  controls?: {
    stopTask: (taskId: string) => Promise<void>;
    backgroundTasks: (toolId: string) => Promise<boolean>;
  };
  info: TaskInfo;
  controller: AbortController;
  base: Message[];
  live: TaskSnapshot;
};
type Listener = (id: string, summaryChanged: boolean) => void;
type Store = { jobs: Map<string, Job>; recent: Map<string, TaskInfo>; listeners: Set<Listener> };
const host = globalThis as typeof globalThis & { claudeJobs?: Store };
const store: Store = (host.claudeJobs ??= { jobs: new Map(), recent: new Map(), listeners: new Set() });
// Stop can reach the server before the original POST finishes reading its body.
const cancelHost = globalThis as typeof globalThis & {
  claudeCancelled?: Map<string, number>;
  claudePreparing?: Map<string, AbortController>;
};
const cancelled = (cancelHost.claudeCancelled ??= new Map<string, number>());
const preparing = (cancelHost.claudePreparing ??= new Map<string, AbortController>());
const receiptLimit = 256;
const receiptLifetime = 15 * 60_000;
type Receipt = Pick<TaskInfo, "id" | "cwd" | "runId"> & { ended: number };
const receiptHost = globalThis as typeof globalThis & { claudeReceipts?: Map<string, Receipt> };
const receipts = (receiptHost.claudeReceipts ??= new Map<string, Receipt>());

function submissionReceipt(key: string) {
  const receipt = receipts.get(key);
  if (receipt && Date.now() - receipt.ended > receiptLifetime) {
    receipts.delete(key);
    return;
  }
  return receipt;
}
export function submissionStatus(key: string) {
  const active = Array.from(store.jobs.values()).find(job => job.requestId === key)?.info;
  const task = active ?? submissionReceipt(key);
  if (task) {
    return { status: "accepted", task: { id: task.id, cwd: task.cwd, runId: task.runId } };
  }
  return { status: preparing.has(key) ? "pending" : "unknown" };
}
// Keep the key reserved while a completed run can still be recovered. A
// delayed retry must not submit another turn or overwrite the original receipt.
export function prepareSubmission(key: string, controller: AbortController) {
  if (submissionStatus(key).status !== "unknown") return false;
  preparing.set(key, controller);
  if (submissionCancelled(key)) controller.abort();
  return true;
}
export function releaseSubmission(key: string, controller: AbortController) {
  if (preparing.get(key) === controller) preparing.delete(key);
}
export function cancelSubmission(key: string) {
  for (const job of store.jobs.values())
    if (job.requestId === key) return stopJob(job.info.id, job.info.runId);
  const pending = preparing.get(key);
  if (pending) {
    pending.abort();
    return true;
  }
  // A late stop for a completed run must not cancel a future submission.
  if (submissionReceipt(key) || cancelled.has(key)) return true;
  for (const [id, time] of cancelled) if (Date.now() - time > 300000) cancelled.delete(id);
  if (cancelled.size >= 1024) return false;
  cancelled.set(key, Date.now());
  return true;
}
export function submissionCancelled(key: string | null) {
  return !!key && cancelled.delete(key);
}
export const currentJob = (id: string) => store.jobs.get(id);
export function taskList() {
  return [...Array.from(store.jobs.values(), (job) => job.info), ...store.recent.values()].sort(
    (a, b) => Number(!!a.ended) - Number(!!b.ended) || b.started - a.started,
  );
}
function notify(id: string, status = true) {
  for (const listener of store.listeners) listener(id, status);
}
export function dismiss(id: string) {
  if (store.recent.delete(id)) notify(id);
}
export function startJob(
  id: string,
  cwd: string,
  base: Message[],
  summary: string,
  controller: AbortController,
  requestId?: string,
): Job {
  const runId = randomUUID();
  const job: Job = {
    requestId,
    info: { id, cwd, runId, summary, started: Date.now(), status: "running" },
    controller,
    base,
    live: { id, runId, turn: [] },
  };
  store.recent.delete(id);
  store.jobs.set(id, job);
  notify(id);
  return job;
}
export function publish(job: Job, event: TaskEvent) {
  const { live, info } = job;
  if (job.controller.signal.aborted || currentJob(info.id) !== job) return;
  const old = info.status;
  if (event.mode || event.model)
    info.actual = { model: event.model, mode: event.mode, tools: event.tools, mcp: event.mcp };
  if (event.error) info.error = event.error;
  if (event.turnEnd) live.turnEnd = info.turnEnd = event.turnEnd;
  if (event.approval !== undefined) {
    live.approval = event.approval;
    info.status = event.approval ? "approval" : "running";
  }
  if (event.usage) live.usage = event.usage;
  if (event.tool) {
    const tool = event.tool;
    const i = live.turn.findIndex((m) => m.tool?.id === tool.id);
    live.turn[i < 0 ? live.turn.length : i] = { role: "assistant", text: "", tool };
  }
  appendDelta(live.turn, event);
  notify(info.id, !!event.mode || !!event.turnEnd || old !== info.status);
}
export function stopJob(id: string, runId: string) {
  const job = currentJob(id);
  if (!job) return !!runId && store.recent.get(id)?.runId === runId;
  if (job.info.runId !== runId) return false;
  if (job.info.status === "stopping") return true;
  job.info.status = "stopping";
  job.live.approval = null;
  job.controller.abort();
  notify(id);
  return true;
}
export function completeJob(job: Job) {
  const { info, controller } = job;
  if (currentJob(info.id) !== job) return;
  if (controller.signal.aborted) {
    info.turnEnd = "stopped";
    delete info.error;
  }
  info.status = info.turnEnd === "stopped" ? "stopped" : info.error || info.turnEnd === "error" ? "failed" : "completed";
  info.ended = Date.now();
  store.jobs.delete(info.id);
  // Drop transcript, credentials, attachments and permission state at completion.
  store.recent.set(info.id, info);
  if (job.requestId) {
    receipts.set(job.requestId, { id: info.id, cwd: info.cwd, runId: info.runId, ended: info.ended });
    if (receipts.size > receiptLimit) receipts.delete(receipts.keys().next().value!);
  }
  if (store.recent.size > 30) store.recent.delete(store.recent.keys().next().value!);
  notify(info.id);
}
export function subscribeTasks(id: string | null, send: (event: TaskUpdate) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    try {
      send({ tasks: taskList(), live: id ? currentJob(id)?.live : undefined });
    } catch {
      store.listeners.delete(listener);
    }
  }
  const listener: Listener = (changed, status) => {
    if (status) flush();
    else if (changed === id && !timer) timer = setTimeout(flush, 70);
  };
  store.listeners.add(listener);
  flush();
  return () => {
    clearTimeout(timer);
    store.listeners.delete(listener);
  };
}
