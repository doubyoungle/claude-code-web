import { test } from "node:test";
import assert from "node:assert/strict";
import { taskEncoder, taskDecoder, receiveTaskEvents } from "./task-wire.ts";
test("stream patches avoid resending previous text, preserve tools and reconnect", () => {
  const encode = taskEncoder(),
    decode = taskDecoder();
  const live = { runId: "a", id: "id", turn: [{ role: "assistant", text: "x".repeat(50000) }] };
  const update = { tasks: [], live };
  const initial = decode(structuredClone(encode(update)));
  live.turn[0] = { ...live.turn[0], text: live.turn[0].text + "完成" };
  live.turn.push({ role: "assistant", text: "", tool: { id: "t" } });
  const wire = encode(update);
  assert.ok(JSON.stringify(wire).length < 400);
  assert.deepEqual(decode(wire), update);
  assert.equal(initial.live.turn[0].text.length, 50000);
  assert.throws(() => taskDecoder()(wire));
  assert.deepEqual(taskDecoder()(taskEncoder()(update)), update);
});

test("same-prefix metadata, multiple growth rows and truncation round-trip losslessly", () => {
  const encode = taskEncoder(), decode = taskDecoder();
  const row = (text) => ({ role: "assistant", text });
  const live = { runId: "run", id: "id", turn: [row("a"), row("b"), row("c"), row("d")] };
  const update = { tasks: [], live };
  const roundTrip = () => {
    const wire = structuredClone(encode(update));
    assert.deepEqual(decode(wire), update);
    return wire;
  };
  roundTrip();
  live.turn = [
    { ...row("a"), commandOutput: true },
    { role: "status", text: "b+", turnEnd: "output_limit" },
    row("c+"), row("d+"),
  ];
  live.turnEnd = "output_limit";
  const { patch } = roundTrip();
  assert.deepEqual(patch.append, [2, "+"]);
  assert.equal(patch.changes.length, 3);
  live.turn = [row("a")];
  assert.equal(roundTrip().patch, undefined);
});

test("direct NDJSON delivers typed failures to the transcript once, untyped errors still reject", async () => {
  const terminal = { turnEnd: "output_limit", error: "输出上限" };
  const input = [{ delta: "kept" }, terminal, terminal];
  const response = new Response(input.map((row) => JSON.stringify(row) + "\n").join(""));
  const events = [];
  await receiveTaskEvents(response, (row) => events.push(row));
  assert.deepEqual(events, input.slice(0, 2));
  const invalid = new Response(JSON.stringify({ error: "读取失败" }) + "\n");
  await assert.rejects(receiveTaskEvents(invalid, () => {}), /读取失败/);
});
