import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { createTerminal } = await jiti.import("../../../lib/terminal-manager.ts");
const { GET } = await jiti.import("./events/route.ts");

// Feed deterministic chunks through the real backlog and SSE code without shell startup output.
function terminal(t) {
  const old = globalThis.__claudeWebTerminals;
  const shell = process.env.SHELL;
  const records = (globalThis.__claudeWebTerminals = new Map());
  process.env.SHELL = "/bin/sh";
  t.after(() => {
    for (const record of records.values()) clearTimeout(record.cleanupTimer);
    globalThis.__claudeWebTerminals = old;
    if (shell === undefined) delete process.env.SHELL;
    else process.env.SHELL = shell;
  });
  let output;
  t.mock.method(createRequire(import.meta.url)("node-pty"), "spawn", () => ({
    onData(listener) { output = listener; },
    onExit() {},
  }));
  const id = createTerminal(process.cwd(), 80, 24);
  const replay = async (after, expected, offset, reset = false) => {
    const cursor = after === undefined ? "" : ":" + after;
    const response = await GET(new Request("http://127.0.0.1:30142/api/terminal/events?t=" + id + cursor));
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    try {
      await reader.read(); // SSE preamble
      const frame = new TextDecoder().decode((await reader.read()).value);
      assert.ok(frame.startsWith("data: "));
      const event = JSON.parse(frame.slice(6));
      assert.deepEqual([event.id, event.type, event.offset, event.reset], [id, "output", offset, reset]);
      assert.ok(event.data.isWellFormed());
      assert.ok(event.data === expected, "replay must contain the exact suffix");
      return event.offset;
    } finally {
      await reader.cancel();
    }
  };
  return { record: records.get(id), output, replay };
}

const limit = 128 * 1024;

test("SSE replay starts on a whole character and resets cursors before the adjusted 128K window", async (t) => {
  const { output, replay } = terminal(t);
  const tail = "a".repeat(limit - 1);
  output("x🚀" + tail);
  await replay(undefined, tail, limit + 2, true);
  await replay(2, tail, limit + 2, true);
  await replay(3, tail, limit + 2);

  const whole = "🚀" + "b".repeat(limit - 2);
  output(whole);
  await replay(undefined, whole, 2 * limit + 2, true);
});

test("the internal 256K trim excludes a split prompt icon without changing the absolute offset", async (t) => {
  const { record, output, replay } = terminal(t);
  const tail = "q".repeat(limit - 1);
  output("p".repeat(limit + 1) + "\u{f02a2}"); // Nerd Font prompt
  output(tail);
  assert.ok(record.backlog.isWellFormed());
  assert.ok(record.backlog === tail);
  await replay(undefined, tail, 2 * limit + 2, true);
  await replay(limit + 3, tail, 2 * limit + 2);
});

test("reconnecting before and inside a pair preserves later UTF-16 cursors without duplicate output", async (t) => {
  const { output, replay } = terminal(t);
  output("a🚀$ ");
  await replay(1, "🚀$ ", 5);
  let offset = await replay(2, "$ ", 5);
  for (const chunk of ["𠮷", "中文🚀", "\u{f02a2}$ "]) {
    output(chunk);
    offset = await replay(offset, chunk, offset + chunk.length);
    await replay(offset, "", offset);
  }
});
