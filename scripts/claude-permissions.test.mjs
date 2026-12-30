import { test } from "node:test";
import assert from "node:assert/strict";
import { createPermissions, registry } from "../app/api/claude/permissions.ts";
import { Transcript } from "../app/api/claude/messages.ts";

function setup(mode) {
  const events = [],
    ctrl = new AbortController();
  const gate = createPermissions(
    "/tmp",
    ctrl.signal,
    (e) => events.push(e.approval),
    () => {},
    mode,
  );
  const opts = (id) => ({ toolUseID: id, signal: ctrl.signal });
  const command = { command: "printf ok" };
  const preflight = (id) =>
    gate.hooks.PreToolUse[0].hooks[0](
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_use_id: id,
        tool_input: command,
      },
      id,
      opts(id),
    );
  const decide = (allow) => registry.pending.get(events.at(-1).requestId)({ allow });
  return { gate, ctrl, events, opts, preflight, decide, command };
}

test("serial approvals use single-use requests and a grant is bound to the exact input", async () => {
  const { gate, events, opts, preflight, decide, command } = setup();
  const first = preflight("1"),
    second = preflight("2");
  assert.equal(events.length, 1);
  const firstId = events[0].requestId;
  decide(true);
  assert.deepEqual(await first, {});
  assert(!registry.pending.has(firstId));
  assert.equal(events.at(-1).tool.id, "2");
  decide(false);
  assert.equal((await second).hookSpecificOutput.permissionDecision, "deny");
  assert.equal((await gate.canUseTool("Bash", command, opts("1"))).behavior, "allow");
  const changed = preflight("3");
  decide(true);
  await changed;
  const pending = gate.canUseTool("Bash", { command: "printf different" }, opts("3"));
  assert.equal(events.at(-1).tool.input.command, "printf different");
  decide(false);
  assert.equal((await pending).behavior, "deny");
  assert.equal(registry.pending.size, 0);
  gate.close();
});
test("disconnect cancels all outstanding approvals", async () => {
  const { ctrl, preflight } = setup();
  const pending = [preflight("a"), preflight("b")];
  ctrl.abort();
  for (const item of await Promise.all(pending))
    assert.equal(item.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(registry.pending.size, 0);
});
test("stopping a turn invalidates approved preflight grants before the SDK reuses them", async () => {
  for (const stop of ["turn", "sdk", "close"]) {
    const { gate, ctrl, preflight, decide, command } = setup();
    const sdk = new AbortController();
    const pending = preflight("old");
    decide(true);
    assert.deepEqual(await pending, {});
    if (stop === "turn") ctrl.abort();
    if (stop === "sdk") sdk.abort();
    if (stop === "close") gate.close();
    const result = await gate.canUseTool("Bash", command, { toolUseID: "old", signal: sdk.signal });
    assert.equal(result.behavior, "deny", stop);
    gate.close();
  }
});
test("stopping immediately after approval also cancels the queued async continuation", async () => {
  const { gate, preflight, decide, opts, command } = setup();
  const hook = preflight("hook");
  decide(true);
  const request = gate.canUseTool("Bash", command, opts("request"));
  decide(true);
  gate.close();
  assert.equal((await hook).hookSpecificOutput?.permissionDecision, "deny");
  assert.equal((await request).behavior, "deny");
  assert.equal(registry.pending.size, 0);
});
test("timeout rejects instead of authorizing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { preflight } = setup();
  const pending = preflight("timeout");
  t.mock.timers.tick(300000);
  assert.equal((await pending).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(registry.pending.size, 0);
});
test("out-of-order results stay attached to their calls", () => {
  const history = new Transcript();
  history.accept("assistant", {
    content: ["a", "b", "c"].map((id) => ({ type: "tool_use", name: "Read", id, input: {} })),
  });
  history.accept("user", {
    content: [
      { type: "tool_result", tool_use_id: "b", content: "fail", is_error: true },
      { type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "ok" }] },
    ],
  });
  const messages = history.finish();
  assert.deepEqual(
    messages.map((m) => m.tool.status),
    ["done", "error", "error"],
  );
  assert.equal(messages[0].tool.output, "ok");
});

test("native modes defer Bash to CLI, dontAsk rejects unresolved requests", async () => {
  for (const mode of ["default", "acceptEdits", "auto", "dontAsk", "bypassPermissions"]) {
    const { gate, events, preflight, opts, command } = setup(mode);
    assert.deepEqual(await preflight("p"), {});
    assert.equal(events.length, 0);
    if (mode === "dontAsk")
      assert.equal((await gate.canUseTool("Bash", command, opts("d"))).behavior, "deny");
    gate.close();
  }
});

test("dontAsk MCP tools do not prompt; unresolved calls are denied and AskUserQuestion still asks", async () => {
  const { gate, events, opts } = setup("dontAsk");
  const input = { query: "status" };
  const preflightMcp = (id) =>
    gate.hooks.PreToolUse[0].hooks[0](
      {
        hook_event_name: "PreToolUse",
        tool_name: "mcp__demo__search",
        tool_use_id: id,
        tool_input: input,
      },
      id,
      opts(id),
    );
  assert.deepEqual(await preflightMcp("m1"), {});
  assert.equal(events.length, 0);
  const denied = await gate.canUseTool("mcp__demo__search", input, opts("m1"));
  assert.equal(denied.behavior, "deny");
  assert.equal(events.length, 0);
  assert.equal(registry.pending.size, 0);

  const questions = {
    questions: [
      {
        question: "Continue?",
        header: "Confirm",
        options: [
          { label: "Yes", description: "Continue" },
          { label: "No", description: "Stop" },
        ],
        multiSelect: false,
      },
    ],
  };
  const pendingQuestion = gate.canUseTool("AskUserQuestion", questions, opts("q1"));
  assert.equal(events.length, 1);
  assert.equal(events[0].tool.name, "AskUserQuestion");
  assert.equal(registry.pending.get(events[0].requestId)({ allow: true, answers: { "Continue?": "Yes" } }), true);
  assert.deepEqual(await pendingQuestion, {
    behavior: "allow",
    updatedInput: { ...questions, answers: { "Continue?": "Yes" } },
  });
  gate.close();
});

test("other permission modes still ask for MCP tool approval", async () => {
  for (const mode of ["strict", "default", "acceptEdits", "auto", "bypassPermissions"]) {
    const { gate, events, opts } = setup(mode);
    const input = { query: mode };
    const pending = gate.hooks.PreToolUse[0].hooks[0](
      {
        hook_event_name: "PreToolUse",
        tool_name: "mcp__demo__search",
        tool_use_id: "m",
        tool_input: input,
      },
      "m",
      opts("m"),
    );
    assert.equal(events.length, 1, mode);
    assert.equal(events[0].tool.name, "mcp__demo__search", mode);
    registry.pending.get(events[0].requestId)({ allow: true });
    assert.deepEqual(await pending, {}, mode);
    assert.equal((await gate.canUseTool("mcp__demo__search", input, opts("m"))).behavior, "allow", mode);
    gate.close();
  }
});
