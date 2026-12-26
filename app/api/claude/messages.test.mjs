import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Transcript } from "./messages.ts";

test("live subagent lifecycle keeps background Agent running and nests child tools", () => {
  const transcript = new Transcript();
  transcript.accept(
    "assistant",
    {
      content: [
        {
          type: "tool_use",
          id: "call_agent",
          name: "Agent",
          input: { description: "Inspect project", prompt: "Read files" },
        },
      ],
    },
    "assistant-1",
  );
  assert.equal(transcript.messages.length, 1);
  assert.equal(transcript.messages[0].tool.status, "running");

  transcript.handleSubagent({
    type: "system",
    subtype: "task_started",
    task_id: "agent-1",
    tool_use_id: "call_agent",
    description: "Inspect project",
    subagent_type: "Explore",
    spawn_depth: 1,
    is_backgrounded: true,
  });
  transcript.accept(
    "user",
    {
      content: [
        {
          type: "tool_result",
          tool_use_id: "call_agent",
          content: "Async agent launched successfully. agentId: agent-1",
        },
      ],
    },
    "result-1",
    null,
    { isAsync: true, status: "async_launched", agentId: "agent-1", description: "Inspect project" },
  );
  let parent = transcript.messages[0].tool;
  assert.equal(parent.status, "running", "async launch placeholder must not mark the Agent done");
  assert.deepEqual(
    [parent.agent.id, parent.agent.status, parent.agent.type, parent.agent.depth, parent.agent.background],
    ["agent-1", "running", "Explore", 1, true],
  );

  transcript.handleSubagent({
    type: "assistant",
    uuid: "child-assistant",
    parent_tool_use_id: "call_agent",
    message: {
      content: [{ type: "tool_use", id: "call_read", name: "Read", input: { file_path: "/tmp/a.txt" } }],
    },
  });
  assert.equal(transcript.messages.length, 1, "child tool cards stay nested under their parent");
  parent = transcript.messages[0].tool;
  assert.deepEqual(
    parent.children.map((tool) => [tool.id, tool.name, tool.status]),
    [["call_read", "Read", "running"]],
  );

  transcript.handleSubagent({
    type: "system",
    subtype: "task_progress",
    task_id: "agent-1",
    tool_use_id: "call_agent",
    description: "Inspect project",
    last_tool_name: "Read",
    usage: { total_tokens: 321, tool_uses: 1, duration_ms: 1250 },
  });
  parent = transcript.messages[0].tool;
  assert.equal(parent.status, "running");
  assert.equal(parent.agent.progress, "正在调用 Read");
  assert.equal(parent.agent.lastTool, "Read");
  assert.deepEqual([parent.agent.tokens, parent.agent.calls, parent.agent.duration], [321, 1, 1250]);

  transcript.handleSubagent({
    type: "system",
    subtype: "task_updated",
    task_id: "agent-1",
    tool_use_id: "call_agent",
    patch: { status: "paused" },
  });
  parent = transcript.messages[0].tool;
  assert.equal(parent.agent.status, "paused");
  assert.equal(parent.status, "running");

  transcript.handleSubagent({
    type: "user",
    uuid: "child-result",
    parent_tool_use_id: "call_agent",
    message: { content: [{ type: "tool_result", tool_use_id: "call_read", content: "file contents" }] },
  });
  parent = transcript.messages[0].tool;
  assert.equal(parent.children[0].status, "done");
  assert.equal(parent.children[0].output, "file contents");

  transcript.handleSubagent({
    type: "system",
    subtype: "task_notification",
    task_id: "agent-1",
    tool_use_id: "call_agent",
    status: "completed",
    summary: "Read complete",
    output_file: "/tmp/out",
    usage: { total_tokens: 400, tool_uses: 1, duration_ms: 2000 },
  });
  parent = transcript.messages[0].tool;
  assert.equal(parent.status, "done");
  assert.equal(parent.agent.status, "completed");
  assert.equal(parent.agent.progress, "Read complete");
  assert.equal(parent.agent.tokens, 400);
});

test("task events arriving before tool registration are replayed", () => {
  const transcript = new Transcript();
  transcript.handleSubagent({
    type: "system",
    subtype: "task_started",
    task_id: "late-agent",
    tool_use_id: "call_late",
    description: "Late tool",
    subagent_type: "general-purpose",
  });
  transcript.accept(
    "assistant",
    { content: [{ type: "tool_use", id: "call_late", name: "Agent", input: { description: "Late tool" } }] },
    "assistant-late",
  );
  const tool = transcript.messages[0].tool;
  assert.equal(tool.status, "running");
  assert.equal(tool.agent.id, "late-agent");
  assert.equal(tool.agent.type, "general-purpose");
});

test("persisted task notifications update Agent state without rendering as user text", () => {
  const transcript = new Transcript();
  transcript.accept(
    "assistant",
    {
      content: [
        { type: "tool_use", id: "call_agent", name: "Agent", input: { description: "Inspect project" } },
      ],
    },
    "assistant-2",
  );
  transcript.accept(
    "user",
    {
      content: [
        {
          type: "tool_result",
          tool_use_id: "call_agent",
          content: "Async agent launched successfully. agentId: agent-persist",
        },
      ],
    },
    "result-2",
  );
  assert.equal(transcript.messages[0].tool.agent.status, "running");
  transcript.accept(
    "user",
    {
      role: "user",
      content: `<task-notification>
<task-id>agent-persist</task-id>
<status>completed</status>
<summary>Finished the review</summary>
</task-notification>`,
    },
    "notification",
  );
  assert.equal(transcript.messages.length, 1);
  assert.equal(transcript.messages[0].tool.status, "done");
  assert.equal(transcript.messages[0].tool.agent.status, "completed");
  assert.equal(transcript.messages[0].tool.agent.progress, "Finished the review");

  const stopped = new Transcript();
  stopped.accept(
    "assistant",
    { content: [{ type: "tool_use", id: "call_stop", name: "Agent", input: { description: "Stop test" } }] },
    "assistant-3",
  );
  stopped.accept(
    "user",
    {
      content: [
        {
          type: "tool_result",
          tool_use_id: "call_stop",
          content: "Async agent launched. agentId: agent-stop",
        },
      ],
    },
    "result-3",
  );
  stopped.accept(
    "user",
    {
      role: "user",
      content:
        "<task-notification><task-id>agent-stop</task-id><status>stopped</status><summary>Session ended</summary></task-notification>",
    },
    "notification-3",
  );
  assert.equal(stopped.messages.length, 1);
  assert.equal(stopped.messages[0].tool.status, "error");
  assert.equal(stopped.messages[0].tool.agent.status, "stopped");
  assert.equal(stopped.messages[0].tool.agent.error, "Session ended");
  stopped.accept(
    "user",
    {
      role: "user",
      content:
        "<task-notification><task-id>agent-stop</task-id><status>completed</status><summary>Resumed and finished</summary></task-notification>",
    },
    "notification-4",
  );
  assert.equal(stopped.messages[0].tool.status, "done");
  assert.equal(stopped.messages[0].tool.agent.status, "completed");
  assert.equal(stopped.messages[0].tool.agent.error, undefined);

  const embedded = new Transcript();
  embedded.accept(
    "user",
    {
      role: "user",
      content:
        "<system-reminder>\n<task-notification>\n<task-id>early</task-id>\n<status>completed</status>\n<summary>Done</summary>\n</task-notification>\n</system-reminder>\n\n继续",
    },
    "user-4",
  );
  assert.deepEqual(embedded.messages, [{ role: "user", text: "继续", uuid: "user-4" }]);
});

test("finish marks active subagents as stopped rather than leaving spinners", () => {
  const transcript = new Transcript();
  transcript.accept(
    "assistant",
    { content: [{ type: "tool_use", id: "call_finish", name: "Agent", input: { description: "Running" } }] },
    "assistant-4",
  );
  transcript.handleSubagent({
    type: "system",
    subtype: "task_started",
    task_id: "agent-finish",
    tool_use_id: "call_finish",
    description: "Running",
  });
  const [message] = transcript.finish();
  assert.equal(message.tool.status, "error");
  assert.equal(message.tool.agent.status, "stopped");
});

test("restores nested subagent tool cards from native transcripts", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-subagent-history-")));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  const config = join(root, ".claude");
  const cwd = join(root, "project");
  await mkdir(cwd);
  process.env.CLAUDE_CONFIG_DIR = config;
  t.after(async () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const id = randomUUID();
  const agentId = "a0123456789abcdef";
  const projectDir = join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const dir = join(projectDir, id, "subagents");
  await mkdir(dir, { recursive: true });
  await writeFile(join(projectDir, id + ".jsonl"), "{}\n");
  const now = new Date().toISOString();
  const toolUse = randomUUID();
  const result = randomUUID();
  const side = {
    isSidechain: true,
    userType: "external",
    cwd,
    sessionId: id,
    version: "2.1.358",
    timestamp: now,
  };
  await writeFile(
    join(dir, "agent-" + agentId + ".jsonl"),
    [
      {
        ...side,
        type: "user",
        uuid: randomUUID(),
        parentUuid: null,
        message: { role: "user", content: "Inspect the file" },
      },
      {
        ...side,
        type: "assistant",
        uuid: toolUse,
        parentUuid: null,
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "call_child", name: "Read", input: { file_path: "/tmp/example.txt" } },
          ],
        },
      },
      {
        ...side,
        type: "user",
        uuid: result,
        parentUuid: toolUse,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_child", content: "NESTED_OK" }],
        },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n") + "\n",
  );
  await writeFile(
    join(dir, "agent-" + agentId + ".meta.json"),
    JSON.stringify({
      agentType: "general-purpose",
      description: "Inspect",
      toolUseId: "call_parent",
      spawnDepth: 1,
    }),
  );
  const transcript = new Transcript();
  transcript.accept(
    "assistant",
    { content: [{ type: "tool_use", id: "call_parent", name: "Agent", input: { description: "Inspect" } }] },
    "assistant-parent",
  );
  transcript.accept(
    "user",
    {
      content: [
        {
          type: "tool_result",
          tool_use_id: "call_parent",
          content: "Async agent launched successfully. agentId: " + agentId,
        },
      ],
    },
    "result-parent",
  );
  await transcript.restoreSubagents(id, cwd);
  const tool = transcript.messages[0].tool;
  assert.equal(tool.children.length, 1);
  assert.deepEqual(
    [tool.children[0].name, tool.children[0].status, tool.children[0].output],
    ["Read", "done", "NESTED_OK"],
  );
});
