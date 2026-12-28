import assert from "node:assert/strict";
import test from "node:test";
import { turnOutput } from "./output.ts";
import { menuCommands } from "./catalog.ts";

test("SDK banners deduplicate by event identity, not text, level or tool use", () => {
  const turn = turnOutput("/compact");
  const event = {
    type: "system",
    subtype: "informational",
    session_id: "one",
    tool_use_id: "tool",
    uuid: "1",
    level: "info",
    content: "same text",
  };
  assert.deepEqual(turn.banner(event), []);
  const notice = { ...event, level: "notice" };
  assert.equal(turn.banner(notice)[0].delta, event.content);
  assert.deepEqual(turn.banner(notice), []);
  assert.equal(turn.firstResult({ ...notice, type: "result", result: event.content }), false);
  assert.equal(turn.firstResult({ ...notice, uuid: "2" }), true);
  assert.equal(turn.banner({ ...event, level: "warning", uuid: "3" })[0].commandError, true);
  assert.equal(turn.banner({ ...event, level: "suggestion", uuid: "4" })[0].delta, event.content);
  assert.equal(turn.banner({ ...notice, session_id: "two" })[0].delta, event.content);
  assert.equal(turnOutput("/compact").banner(notice).length, 1);
  const local = {
    ...event,
    subtype: "local_command_output",
    uuid: "5",
    content: "<local-command-stderr>failure</local-command-stderr>",
  };
  const [error] = turn.banner(local);
  assert.equal(error.commandName, "compact");
  assert.equal(error.commandError, true);
  assert.deepEqual(turn.banner(local), []);
  assert.equal(turn.firstResult({ ...event, uuid: "6" }), true);
});

test("Claude CLI handshake samples: plugin namespace, MCP display suffix, explicit sources and aliases", async () => {
  // Captured from isolated fixture-tools/commands/draw.md and a local
  // prompts/list handler returning fixture-list, without a model turn.
  const commands = [
    { name: "fixture-tools:draw", description: "(fixture-tools) fixture draw", argumentHint: "" },
    { name: "fixture:fixture-list (MCP)", description: "test fixture", argumentHint: "" },
    { name: "sample", source: "plugin", aliases: ["sample-alias"] },
    { name: "server:runner", source: "mcp" },
    { name: "new-kind", source: "future" },
    { name: "not-classified" },
    { name: "usage", builtin: true, aliases: ["sample"] },
  ];
  const rows = await menuCommands(commands, "/unknown", { HOME: "/unknown" });
  assert.deepEqual(Object.fromEntries(rows.map((c) => [c.name, c.source])), {
    "fixture-tools:draw": "plugin",
    "fixture:fixture-list": "mcp",
    sample: "plugin",
    "sample-alias": "plugin",
    "server:runner": "mcp",
    "new-kind": "unknown",
    "not-classified": "unknown",
    usage: "prompt",
  });
});
