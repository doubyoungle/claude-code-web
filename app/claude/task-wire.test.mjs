import { test } from "node:test";
import assert from "node:assert/strict";
import { taskEncoder, taskDecoder } from "./task-wire.ts";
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
