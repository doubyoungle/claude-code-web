import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const { createTerminalStream } = await createJiti(import.meta.url).import("../../../lib/terminal-stream.ts");
const id = (n) => n.toString(16).padStart(32, "0");
const flush = () => new Promise((resolve) => queueMicrotask(resolve));

function fixture() {
  const sources = [],
    received = [],
    failed = [];
  const stream = createTerminalStream(
    (url) => {
      const source = {
        ids: new URL(url, "http://localhost").searchParams.getAll("t"),
        close() {
          this.closed = true;
        },
        emit(n, offset) {
          this.onmessage({ data: JSON.stringify({ type: "output", id: id(n), offset }) });
        },
      };
      sources.push(source);
      return source;
    },
    () => true,
  );
  const attach = (n) => {
    let cursor;
    return stream.subscribe(id(n), {
      open() {},
      down(exhausted) {
        if (exhausted) failed.push(n);
      },
      offset() {
        return cursor;
      },
      event(e) {
        cursor = e.offset;
        received.push([n, cursor]);
      },
    });
  };
  return { sources, received, attach, failed, live: () => sources.filter((s) => !s.closed) };
}

test("64, 65 and 129 terminals retain ordered output and independent reconnect offsets", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sources, attach, received, live } = fixture();
  const remove = Array.from({ length: 64 }, (_, i) => attach(i));
  await flush();
  assert.equal(sources[0].ids.length, 64);
  remove.push(attach(64));
  await flush();
  assert.deepEqual(
    live().map((s) => s.ids.length),
    [64, 1],
  );
  for (let i = 65; i < 129; i++) remove.push(attach(i));
  await flush();
  assert.deepEqual(
    live().map((s) => s.ids.length),
    [64, 64, 1],
  );
  const [a, b, c] = live();
  a.emit(1, 1);
  b.emit(64, 7);
  const late = b.onmessage;
  b.onerror();
  late({ data: JSON.stringify({ type: "output", id: id(64), offset: 8 }) });
  a.emit(1, 2);
  c.emit(128, 19);
  t.mock.timers.tick(2000);
  assert.equal(sources.at(-1).ids[0], id(64) + ":7");
  sources.at(-1).emit(64, 8);
  assert.deepEqual(received, [
    [1, 1],
    [64, 7],
    [1, 2],
    [128, 19],
    [64, 8],
  ]);
  remove[1]();
  const replacement = attach(1);
  remove[1]();
  await flush();
  assert.ok(live().some((s) => s.ids.includes(id(1))));
  remove.forEach((fn) => fn());
  await flush();
  assert.equal(live().length, 1);
  replacement();
  await flush();
  assert.equal(live().length, 0);
});

test("persistent failure stops retrying and manual attachment restarts the stream", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sources, attach, failed, live } = fixture();
  const off = attach(1);
  await flush();
  for (let i = 0; i < 12 && live().length; i++) {
    live()[0].onerror();
    t.mock.timers.tick(60000);
  }
  assert.ok(sources.length < 12);
  assert.deepEqual(failed, [1]);
  const stop = attach(1);
  off();
  await flush();
  assert.equal(live().length, 1);
  stop();
  await flush();
  assert.equal(live().length, 0);
});
