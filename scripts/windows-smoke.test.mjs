import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { waitForWindowsStartup } from "../packaging/windows/smoke-startup.mjs";

const server = () => ({ pid: 17312, exitCode: null, signalCode: null });

test("Windows smoke retries transport failures, returns the original 200 and stops on HTTP errors", async () => {
  const response = { status: 200 };
  const delays = [];
  const ready = await waitForWindowsStartup(server(), async (signal) => {
    assert.ok(signal instanceof AbortSignal);
    if (!delays.length) throw new Error("busy");
    return response;
  }, { delay: (ms) => delays.push(ms) });
  assert.equal(ready, response);
  assert.deepEqual(delays, [150]);
  await assert.rejects(waitForWindowsStartup(server(), () => ({ status: 503 })), /"attempts":1,"last":"HTTP 503"/);
});

test("Windows smoke reports the retry limit without logging private error details", async () => {
  let attempts = 0;
  await assert.rejects(waitForWindowsStartup(server(), () => {
    attempts++;
    throw new Error("private-path", { cause: { code: "private-token" } });
  }, { delay: () => {} }), (error) => {
    assert.match(error.message, /"elapsedMs":\d+,"attempts":120,"last":"fetch-error"/);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  assert.equal(attempts, 120);
});

test("Windows smoke distinguishes failed spawn from a process exiting during startup", async () => {
  await assert.rejects(waitForWindowsStartup({ ...server(), pid: undefined }, assert.fail), /"stage":"spawn","pid":null/);
  const child = server();
  await assert.rejects(waitForWindowsStartup(child, () => {
    child.exitCode = 17;
    throw new Error("fetch failed", { cause: { code: "ECONNREFUSED" } });
  }, { delay: () => {} }), /"pid":17312,"exitCode":17,.*"attempts":1,"last":"ECONNREFUSED"/);
});

test("Windows smoke identifies the loopback listener on a failed probe", { skip: process.platform !== "win32" }, async (t) => {
  const listener = createServer().listen(0, "127.0.0.1");
  t.after(() => listener.close());
  await once(listener, "listening");
  const options = { port: listener.address().port, delay: () => {} };
  const probe = () => { throw new DOMException("private", "TimeoutError"); };
  await assert.rejects(waitForWindowsStartup({ ...server(), pid: process.pid }, probe, options),
    /"last":"timeout","listener":"child"/);
  await assert.rejects(waitForWindowsStartup({ ...server(), pid: process.pid + 1 }, probe, options),
    /"last":"timeout","listener":"other"/);
});
