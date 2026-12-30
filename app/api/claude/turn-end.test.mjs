import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createJiti } from "jiti";
import { writeCliFixture } from "../../../scripts/claude-cli-fixture.mjs";
import { claudeProjectDirName } from "../../../lib/claude-transcript.mjs";
import { appendDelta } from "../../claude/command-format.mjs";
import { receiveTaskEvents, taskEncoder, taskDecoder } from "../../claude/task-wire.ts";
import { turnEndReason } from "../../claude/turn-end.mjs";
import { Transcript } from "./messages.ts";
import { completeJob, currentJob, dismiss, publish, startJob, stopJob, subscribeTasks } from "./tasks/store.ts";

const hidden = [{ type: "thinking", thinking: "private-thought" }, { type: "redacted_thinking", data: "secret" }];
const text = (text) => [{ type: "text", text }];
const reasons = (rows) => rows.filter((r) => r.turnEnd).map((r) => r.turnEnd);

test("final SDK signals distinguish generation, context, stop, normal, errors and missing metadata", () => {
  for (const [fields, prior, expected] of [
    [{ stop_reason: "max_tokens" }, "completed", "output_limit"],
    [{ stop_reason: "model_context_window_exceeded" }, "output_limit", "context_limit"],
    [{ terminal_reason: "prompt_too_long", is_error: true }, undefined, "context_limit"],
    [{ stop_reason: "end_turn" }, "output_limit", "completed"],
    [{ stop_reason: "stop_sequence" }, undefined, "completed"],
    [{ terminal_reason: "aborted_tools", is_error: true }, undefined, "stopped"],
    [{ aborted: true }, undefined, "unknown"],
    [{ stop_reason: null, is_error: true }, "output_limit", "output_limit"],
    [{ subtype: "error_max_turns" }, undefined, "error"],
    [{ subtype: "error_max_budget_usd" }, undefined, "error"],
    [{ error: "authentication_failed", stop_reason: "end_turn" }, undefined, "error"],
    [{ usage: { input_tokens: 999999 }, stop_reason: "tool_use" }, undefined, "unknown"],
    [{ stop_reason: "future-provider-code" }, undefined, "unknown"],
    [{}, undefined, "unknown"],
  ]) assert.equal(turnEndReason(fields, prior), expected);
});

test("history keeps text verbatim and hides thinking, diagnostics and transient attempts", () => {
  const log = new Transcript();
  log.accept("user", { content: "first" });
  log.accept("assistant", { content: hidden, stop_reason: "max_tokens" });
  assert.deepEqual(log.messages.map((r) => r.text), ["first"]);
  log.accept("assistant", { content: text("answer"), stop_reason: "end_turn" });
  log.accept("user", { content: "next" });
  log.accept("assistant", { content: text("**unfinished"), stop_reason: "max_tokens" });
  log.accept("user", { content: "next" });
  log.accept("assistant", { content: hidden, stop_reason: "model_context_window_exceeded" });
  log.accept("user", { content: "next" });
  log.accept("assistant", { content: hidden });
  log.accept("user", { content: "next" });
  log.accept("assistant", { content: hidden, stop_reason: "end_turn" });
  log.accept("user", { content: "next" });
  log.accept("assistant", { content: text("private-error"), error: "max_output_tokens" });
  log.accept("user", { content: "next" });
  log.accept("assistant", { content: text("private-secret"), error: "authentication_failed" });
  const rows = log.finish();
  assert.deepEqual(rows.filter((r) => r.role === "assistant").map((r) => r.text), ["answer", "**unfinished"]);
  assert.deepEqual(reasons(rows), ["output_limit", "context_limit", "unknown", "completed", "output_limit", "error"]);
  assert.doesNotMatch(JSON.stringify(log.finish()), /private|secret/);
  assert.equal(rows.filter((r) => r.text.includes("/compact")).length, 1);
});

test("tool results, child calls and native commands do not create false turn boundaries", () => {
  const log = new Transcript();
  const tool = { type: "tool_use", id: "a", name: "Agent", input: {} };
  log.accept("assistant", { content: [tool], stop_reason: "tool_use" });
  log.accept("assistant", { content: hidden, stop_reason: "max_tokens" }, "child", "a");
  log.accept("user", { content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] });
  log.accept("assistant", { content: hidden, stop_reason: "max_tokens" });
  log.accept("user", { content: "/compact" });
  log.accept("assistant", { content: "**literal**", commandOutput: true, commandName: "compact" });
  const rows = log.finish();
  assert.equal(rows[0].tool.status, "done");
  assert.deepEqual(reasons(rows), ["output_limit"]);
  assert.equal(rows.at(-1).text, "**literal**");
  assert.ok(rows.at(-1).commandOutput);
});

test("task stream patches, reconnects, cancellation and direct responses agree", () => {
  const job = startJob(randomUUID(), "/tmp", [], "test", new AbortController());
  const encode = taskEncoder(), decode = taskDecoder();
  const updates = [];
  const close = subscribeTasks(job.info.id, (u) => updates.push(structuredClone(decode(encode(u)))));
  publish(job, { delta: "visible" });
  publish(job, { turnEnd: "output_limit", done: true });
  const direct = [];
  appendDelta(direct, { delta: "visible" });
  appendDelta(direct, { turnEnd: "output_limit", done: true });
  assert.deepEqual(updates.at(-1).live.turn, direct);
  assert.equal(updates.at(-1).live.turnEnd, "output_limit");
  close();
  completeJob(job);
  let latest;
  const detach = subscribeTasks(job.info.id, (u) => { latest = u; });
  detach();
  assert.equal(latest.live, undefined);
  assert.equal(latest.tasks[0].turnEnd, "output_limit");
  const next = startJob(job.info.id, "/tmp", [], "test", new AbortController());
  assert.equal(next.live.turnEnd, undefined);
  assert.ok(stopJob(next.info.id, next.info.runId));
  publish(next, { turnEnd: "error", error: "late" });
  completeJob(next);
  assert.equal(next.info.turnEnd, "stopped");
  assert.equal(next.info.error, undefined);
  dismiss(job.info.id);
});

const headers = { host: "localhost:30142", "x-claude-web": "1" };
const url = "http://localhost:30142/api/claude";
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "cc-turn-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = join(home, ".claude"), cwd = join(home, "project");
  await mkdir(cwd);
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: config, CLAUDE_WEB_AUTH: "native" };
  const source = `
    const emit = data => console.log(JSON.stringify(data));
    const session_id = "40000000-0000-4000-8000-000000000000";
    const send = data => emit({session_id,uuid:crypto.randomUUID(),parent_tool_use_id:null,...data});
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const msg = JSON.parse(line);
      if (msg.type === "control_request") return emit({type:"control_response",
        response:{subtype:"success",request_id:msg.request_id,response:{totalTokens:12,rawMaxTokens:200000,model:"fixture"}}});
      if (msg.type !== "user") return;
      send({type:"system",subtype:"init",model:"fixture"});
      const file = require("node:path").join(process.env.CLAUDE_CONFIG_DIR, "events.json");
      for (const frame of JSON.parse(require("node:fs").readFileSync(file, "utf8"))) send(frame);
    });
  `;
  env.CLAUDE_WEB_CLI = writeCliFixture(home, source);
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const dir = join(config, "projects", claudeProjectDirName(cwd));
  await mkdir(dir, { recursive: true });
  const { GET, POST } = await jiti.import("./route.ts");
  const prepare = (frames) => writeFile(join(config, "events.json"), JSON.stringify(frames));
  async function run(prompt, frames) {
    await prepare(frames);
    const response = await POST(new Request(url, {
      method: "POST", headers, signal: AbortSignal.timeout(15000), body: JSON.stringify({ cwd, prompt }),
    }));
    assert.equal(response.status, 200);
    return (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  }
  async function history(id, records, unsafe = false) {
    const rows = [];
    for (const record of records) {
      rows.push({ isSidechain:false, userType:"external", cwd, sessionId:id, version:"2.1.358",
        timestamp:new Date(Date.now()+rows.length*1000).toISOString(), parentUuid:rows.at(-1)?.uuid ?? null,
        uuid: randomUUID(), type: record.message.role, ...record });
    }
    await writeFile(join(dir, id + ".jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    if (unsafe) await link(join(dir, id + ".jsonl"), join(dir, id + ".alias"));
    const response = await GET(new Request(url + "?" + new URLSearchParams({ id, cwd }), { headers }));
    assert.equal(response.status, 200);
    return response.json();
  }
  return { run, history, POST, cwd, prepare };
}

const message = { role: "assistant", model: "fixture", usage: { input_tokens: 10, output_tokens: 2 },
  stop_reason: null, content: text("kept") };
const assistant = { type: "assistant", message, uuid: "30000000-0000-4000-8000-000000000000" };
const success = { type: "result", subtype: "success", is_error: false, result: "kept", stop_reason: "max_tokens",
  modelUsage: { fixture: { contextWindow: 200000 } } };
const failure = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["private-error"] };
const stream = (event) => ({ type: "stream_event", event });
const delta = (text, index = 0) => stream({ type: "content_block_delta", index, delta: { type: "text_delta", text } });

test("real SDK with offline CLI preserves the result through history and isolates sessions", async (t) => {
  const { run, history } = await fixture(t);
  const events = await run("send", [delta("kept"), assistant, success]);
  assert.deepEqual(events.filter((e) => e.delta).map((e) => e.delta), ["kept"]);
  const result = events.at(-1);
  assert.equal(result.turnEnd, "output_limit");
  assert.equal(result.usage.total, 200000);
  const prompt = { message: { role: "user", content: "send" } };
  const records = [prompt, {
    uuid:"30000000-0000-4000-8000-000000000000",
    message:{ role:"assistant", model:"fixture", content:text("kept"), stop_reason:null },
  }];
  const saved = await history(result.id, records);
  assert.deepEqual(reasons(saved.messages), ["output_limit"]);
  assert.deepEqual(reasons((await history(randomUUID(), records)).messages), []);
  const thinking = await run("thinking", [
    { ...assistant, message: { ...message, content: hidden } },
    stream({ type: "message_delta", delta: { stop_reason: "model_context_window_exceeded" } }),
    { ...success, result: "", stop_reason: null },
  ]);
  assert.equal(thinking.at(-1).turnEnd, "context_limit");
  assert.doesNotMatch(JSON.stringify(thinking), /private-thought/);
  const error = await run("error", [
    assistant,
    { type: "assistant", error: "max_output_tokens",
      message: { ...message, model: "<synthetic>", content: text("private-error") } },
    failure,
  ]);
  assert.equal(error.at(-1).turnEnd, "output_limit");
  assert.match(error.at(-1).error, /输出上限/);
  assert.equal(error.filter((e) => e.delta).length, 1);
  assert.doesNotMatch(JSON.stringify(error), /private-error/);
  const command = { ...success, local_command: "compact", result: "**literal**" };
  const echo = { ...assistant, message: { ...message, content: text(command.result) } };
  const banner = { type: "system", subtype: "local_command_output", content: command.result };
  for (const frames of [[command], [echo, command], [echo, banner, command]]) {
    const compact = await run("/compact", frames);
    assert.equal(compact.at(-1).turnEnd, undefined);
    assert.deepEqual(compact.filter((e) => e.delta).map((e) => [e.commandOutput, e.delta]), [[true, "**literal**"]]);
  }
});

test("CLI JSONL wrapper errors survive SDK filtering without replaying diagnostics", async (t) => {
  const { history } = await fixture(t);
  const prompt = { message: { role: "user", content: "send" } };
  const message = { role:"assistant", model:"<synthetic>", content:text("private-error"), stop_reason:"stop_sequence" };
  const saved = await history(randomUUID(), [prompt,
    { message, error:"max_output_tokens", isApiErrorMessage:true },
    prompt, { message, error:"authentication_failed", isApiErrorMessage:true },
    prompt, { message:{ role:"assistant", content:hidden, stop_reason:"model_context_window_exceeded" } },
  ]);
  assert.deepEqual(reasons(saved.messages), ["output_limit", "error", "context_limit"]);
  assert.doesNotMatch(JSON.stringify(saved), /private|secret/);
});

test("cancelling a real SDK background run preserves its partial reply across refresh", { timeout: 20000 }, async (t) => {
  const { history, POST, cwd, prepare } = await fixture(t);
  await prepare([assistant]);
  const id = "40000000-0000-4000-8000-000000000000";
  const prompt = { message: { role: "user", content: "cancel" } };
  await history(id, [prompt]);
  const response = await POST(new Request(url, {
    method: "POST", headers: { ...headers, "x-claude-background": "1" },
    body: JSON.stringify({ id, cwd, prompt: "cancel" }),
  }));
  assert.equal(response.status, 202);
  const { task } = await response.json();
  const { promise, resolve } = Promise.withResolvers();
  let stopped = false;
  const detach = subscribeTasks(id, ({ live, tasks }) => {
    if (!stopped && live?.turn[0]?.text === "kept") {
      stopped = true;
      stopJob(id, task.runId);
    }
    const match = tasks.find((job) => job.runId === task.runId);
    if (match?.ended) resolve(match);
  });
  t.after(() => {
    detach();
    if (currentJob(id)) stopJob(id, task.runId);
    dismiss(id);
  });
  const done = await promise;
  assert.equal(done.status, "stopped");
  assert.equal(done.turnEnd, "stopped");
  const saved = await history(id, [prompt, {
    uuid: "30000000-0000-4000-8000-000000000000",
    message: { role:"assistant", model:"fixture", content:text("kept"), stop_reason:null },
  }]);
  assert.equal(saved.messages[1].text, "kept");
  assert.deepEqual(reasons(saved.messages), ["stopped"]);
});

test("ordinary models do not leak wrapper-only errors or records with unverifiable provenance", async (t) => {
  const { history } = await fixture(t);
  const prompt = { uuid: randomUUID(), message: { role: "user", content: "question" } };
  const bad = { ...message, stop_reason: "end_turn", content: text("private-diagnostic") };
  for (const [stop_reason, error, expected] of [
    ["end_turn", "authentication_failed", "error"],
    ["end_turn", "max_output_tokens", "output_limit"],
    ["tool_use", "authentication_failed", "error"],
    ["max_output_tokens", "authentication_failed", "output_limit"],
  ]) {
    const answer = { message: { ...bad, stop_reason }, isApiErrorMessage: true, error };
    const saved = await history(randomUUID(), [prompt, answer]);
    assert.doesNotMatch(JSON.stringify(saved), /private-diagnostic/);
    assert.deepEqual(reasons(saved.messages), [expected]);
  }
  const ok = { uuid: randomUUID(), parentUuid: prompt.uuid, message };
  for (const cwd of [undefined, join(tmpdir(), "project-subdirectory")]) {
    const saved = await history(randomUUID(), [prompt, { ...ok, cwd }]);
    assert.equal(saved.messages.at(-1).text, "kept");
  }
  const rejected = { parentUuid: prompt.uuid, message: bad, isApiErrorMessage: true };
  const saved = await history(randomUUID(), [prompt, rejected, ok, {
    message: { role: "user", content: "next" }, parentUuid: ok.uuid,
  }]);
  assert.deepEqual(saved.messages.map((m) => m.text), ["question", "kept", "next"]);
  const unsafe = await history(randomUUID(), [prompt, rejected], true);
  assert.doesNotMatch(JSON.stringify(unsafe), /private-diagnostic/);
  assert.deepEqual(reasons(unsafe.messages), ["unknown"]);
});

test("deltas reconcile by message and block, duplicate results close the turn once", async (t) => {
  const { run } = await fixture(t);
  const tool = { type: "tool_use", id: "read", name: "Read", input: {} };
  const result = { ...success, uuid: randomUUID() };
  const events = await run("mixed", [
    stream({ type: "message_start", message }),
    delta("kept"),
    stream({ type: "content_block_start", index: 1, content_block: tool }),
    { ...assistant, message: { ...message, content: [...message.content, tool] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "read", content: "ok" }] } },
    result, result,
  ]);
  assert.deepEqual(events.filter((e) => e.delta).map((e) => e.delta), ["kept"]);
  assert.deepEqual(events.filter((e) => e.tool).map((e) => e.tool.status), ["running", "done"]);
  assert.equal(events.filter((e) => e.done || e.turnEnd).length, 1);
  const partial = await run("partial", [delta("ke"), assistant, success]);
  assert.deepEqual(partial.filter((e) => e.delta).map((e) => e.delta), ["ke", "pt"]);
  for (const prompt of ["/tmp/foo", "/review foo"]) {
    const rows = await run(prompt, [assistant, failure]);
    assert.ok(rows.some((r) => r.delta === "kept" && !r.commandOutput));
    assert.equal(rows.at(-1).turnEnd, "error");
  }
});

test("an API diagnostic cannot masquerade as text or as an unchecked permission denial", async (t) => {
  const { run } = await fixture(t);
  const denied = { ...success, is_error: true, terminal_reason: "completed", stop_reason: "end_turn",
    permission_denials: [{ tool_name: "Read", tool_use_id: "read", tool_input: {}, auto_mode_unchecked: "no_verdict" }] };
  const rows = await run("permission", [denied]);
  assert.equal(rows.at(-1).turnEnd, "permission_denied");
  assert.ok(rows.some((row) => row.delta === "kept"));
  const diagnostic = { ...denied, result: "private-error" };
  for (const frames of [
    [{ ...diagnostic, terminal_reason: "api_error" }],
    [{ ...diagnostic, api_error_status: 401 }],
    [{ ...assistant, isApiErrorMessage: true, message: { ...message, content: text("private-error") } }, diagnostic],
  ]) {
    const error = await run("API error", frames);
    assert.doesNotMatch(JSON.stringify(error), /private-error/);
    assert.equal(error.at(-1).turnEnd, "error");
  }
});

test("result-only prompt receipts bind a single reply and never cross a sibling branch", async (t) => {
  const { run, history } = await fixture(t);
  const prompt = { uuid: randomUUID(), message: { role: "user", content: "prompt" } };
  const frames = await run("prompt", [{ ...success, user_message_uuid: prompt.uuid }]);
  const id = frames.at(-1).id;
  const answer = { uuid: randomUUID(), message };
  for (const records of [[prompt], [prompt, answer], [prompt, answer, { message: { role: "user", content: "next" } }]]) {
    const saved = await history(id, records);
    assert.deepEqual(reasons(saved.messages), ["output_limit"]);
  }
  const sibling = await history(id, [prompt, { ...answer, uuid: randomUUID() }]);
  assert.deepEqual(reasons(sibling.messages), []);
});

// A raw response.text() includes records the UI never sees after done. Drive
// the direct reader and the actual task subscriber, with a wire round trip.
async function consumeTurn({ prepare, history, POST, cwd }, frames, managed) {
  const id = "40000000-0000-4000-8000-000000000000";
  await history(id, [{ message: { role: "user", content: "question" } }]);
  await prepare(frames);
  const res = await POST(new Request(url, {
    method: "POST", headers: { ...headers, ...(managed && { "x-claude-background": "1" }) },
    signal: AbortSignal.timeout(15000), body: JSON.stringify({ id, cwd, prompt: "question" }),
  }));
  assert.equal(res.status, managed ? 202 : 200);
  if (!managed) {
    const rows = [];
    let done = false;
    await receiveTaskEvents(res, (event) => {
      appendDelta(rows, event);
      if (event.done) done = true;
    });
    assert.ok(done);
    return rows;
  }
  const { task } = await res.json();
  const encode = taskEncoder(), decode = taskDecoder();
  const { promise, resolve, reject } = Promise.withResolvers();
  let lastTurn = [];
  const detach = subscribeTasks(id, (update) => {
    try {
      const { tasks, live } = decode(JSON.parse(JSON.stringify(encode(update))));
      if (live?.runId === task.runId) lastTurn = live.turn;
      const item = tasks.find((job) => job.runId === task.runId);
      if (item?.ended) resolve(item);
    } catch (error) { reject(error); }
  });
  try {
    assert.equal((await promise).status, "completed");
    return lastTurn;
  } finally {
    detach();
    if (currentJob(id)) stopJob(id, task.runId);
    dismiss(id);
  }
}

function replacementTurn() {
  const reply = (id, content) => ({ type: "assistant", uuid: randomUUID(), message: { ...message, id, content } });
  const tool = (id) => reply(id, [{ type: "tool_use", id, name: "Read", input: { file_path: id } }]);
  const result = (id) => ({
    type: "user", uuid: randomUUID(),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: id + "-result" }] },
  });
  const kept = [reply("intro", text("kept text")), tool("kept-tool"), result("kept-tool")];
  const obsolete = [reply("old", text("removed text")), tool("removed-tool"), result("removed-tool")];
  // SDKAssistantMessage.supersedes is a list of wrapper UUIDs. It may
  // name a user tool result too. Stream events have no such field.
  const replacement = { ...reply("new", text("final text")), supersedes: obsolete.map((row) => row.uuid) };
  return { kept, obsolete, replacement };
}

function assertReplacement(rows) {
  assert.doesNotMatch(JSON.stringify(rows), /removed/);
  assert.deepEqual(rows.filter((row) => !row.tool).map((row) => row.text), ["kept text", "final text"]);
  assert.deepEqual(rows.filter((row) => row.tool).map(({ tool }) => [tool.id, tool.status, tool.output]),
    [["kept-tool", "done", "kept-tool-result"]]);
}

for (const managed of [false, true]) {
  test("superseded text and tool results are retracted, managed=" + managed, { timeout: 30000 }, async (t) => {
    const f = await fixture(t);
    for (const streamed of [false, true]) {
      const { kept, obsolete, replacement } = replacementTurn();
      const frames = [...kept];
      for (const row of [...obsolete, replacement]) {
        if (streamed && row.message.content[0].type === "text") {
          frames.push(
            stream({ type: "message_start", message: { ...row.message, content: [] } }),
            stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
            delta(row.message.content[0].text),
            stream({ type: "content_block_stop", index: 0 }),
          );
        }
        frames.push(row);
      }
      frames.push({ ...success, stop_reason: "end_turn", result: "final text" });
      assertReplacement(await consumeTurn(f, frames, managed));
    }
  });

  test("result-only text survives a pre-tool reply without echoing it, managed=" + managed, { timeout: 30000 }, async (t) => {
    const f = await fixture(t);
    for (const result of ["final text", "kept text"]) {
      const { kept } = replacementTurn();
      const rows = await consumeTurn(f, [...kept, { ...success, stop_reason: "end_turn", result }], managed);
      const expected = result === "kept text" ? ["kept text"] : ["kept text", "final text"];
      assert.deepEqual(rows.filter((row) => !row.tool).map((row) => row.text), expected);
      assert.equal(rows.find((row) => row.tool)?.tool.output, "kept-tool-result");
    }
  });
}

test("history removes superseded UUIDs on the selected branch only", async (t) => {
  const { history } = await fixture(t);
  const { kept, obsolete, replacement } = replacementTurn();
  const prompt = { message: { role: "user", content: "question" } };
  const saved = await history(randomUUID(), [prompt, ...kept, ...obsolete, replacement]);
  assertReplacement(saved.messages.slice(1));
  const sibling = {
    ...replacement, uuid: randomUUID(), parentUuid: kept.at(-1).uuid, supersedes: [kept[0].uuid],
    message: { ...message, id: "sibling", content: text("sibling branch") },
  };
  obsolete[0].parentUuid = kept.at(-1).uuid;
  const selected = await history(randomUUID(), [prompt, ...kept, sibling, ...obsolete, replacement]);
  assertReplacement(selected.messages.slice(1));
  const next = { ...prompt, uuid: randomUUID() };
  const foreign = { ...replacement, supersedes: [kept[0].uuid, next.uuid] };
  const scoped = await history(randomUUID(), [prompt, kept[0], next, foreign]);
  assert.deepEqual(scoped.messages.map((row) => row.text), ["question", "kept text", "question", "final text"]);
});

test("a fallback notice and a superseding assistant can retract the same IDs twice", async (t) => {
  const { kept, obsolete, replacement } = replacementTurn();
  const notice = { type: "system", subtype: "model_refusal_fallback", direction: "retry",
    trigger: "refusal", scope: "session", retracted_message_uuids: replacement.supersedes };
  const frames = [...kept, ...obsolete, notice, replacement, { ...success, result: "final text", stop_reason: "end_turn" }];
  assertReplacement(await consumeTurn(await fixture(t), frames, true));
});

test("retracting just a tool result cannot leave its old output in the card", async (t) => {
  const { kept, replacement } = replacementTurn();
  replacement.supersedes = [kept[2].uuid];
  const rows = await consumeTurn(await fixture(t),
    [...kept, replacement, { ...success, stop_reason: "end_turn", result: "final text" }], false);
  const tool = rows.find((row) => row.tool)?.tool;
  assert.equal(tool.id, "kept-tool");
  assert.equal(tool.status, "error");
  assert.doesNotMatch(tool.output, /kept-tool-result/);
});

function lateEvents() {
  const call = { type: "tool_use", id: "tool", name: "Agent", input: {} };
  const task = { type: "system", task_id: "agent", tool_use_id: "tool" };
  return [
    { ...assistant, message: { ...message, content: [call], stop_reason: "tool_use" } },
    { ...task, subtype: "task_started", task_type: "subagent", description: "test" },
    { type: "user", message: { role: "user", content: [
      { type: "tool_result", tool_use_id: call.id, content: "agentId: agent Async agent launched" },
    ] }, tool_use_result: { isAsync: true, agentId: "agent", status: "async_launched" } },
    { ...success, stop_reason: "end_turn", result: "" },
    { ...task, subtype: "task_notification", status: "completed", summary: "finished" },
    { type: "system", subtype: "informational", level: "warning", content: "notice" },
  ];
}

test("post-result task notifications and notices still reach their subscribers", async (t) => {
  const { run } = await fixture(t);
  const events = await run("agent", lateEvents());
  const final = events.filter((e) => e.tool).at(-1).tool;
  assert.equal(final.agent.status, "completed");
  assert.equal(final.status, "done");
  assert.equal(final.output, "agentId: agent Async agent launched");
  assert.equal(events.some((e) => e.tool?.agent?.status === "stopped"), false);
  assert.ok(events.some((e) => e.commandOutput && e.delta === "notice"));
  assert.equal(events.filter((e) => e.done).length, 1);
});

for (const managed of [false, true]) {
  test("final task notification and warning reach the consumer, managed=" + managed, { timeout: 20000 }, async (t) => {
    const rows = await consumeTurn(await fixture(t), lateEvents(), managed);
    const tool = rows.find((row) => row.tool?.id === "tool")?.tool;
    assert.equal(tool?.agent?.status, "completed");
    assert.equal(tool.status, "done");
    assert.equal(tool.output, "agentId: agent Async agent launched");
    assert.deepEqual(rows.filter((r) => r.commandOutput).map((r) => r.text), ["notice"]);
  });
}
