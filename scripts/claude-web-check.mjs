import { checkedCli } from "./claude-cli-runner.mjs";
// Run against the local Next server. Only inspect the newly generated session.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "claude-web-http-")));
process.once("exit", () => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
const endpoint = "http://127.0.0.1:30142/api/claude";
const headers = {
  "x-claude-web": "1",
  "content-type": "application/json",
  origin: new URL(endpoint).origin,
};
const a = randomUUID().slice(0, 8),
  b = randomUUID().slice(0, 8);
const { run } = await checkedCli(cwd);
const res = await fetch(endpoint, {
  method: "POST",
  signal: AbortSignal.timeout(90000),
  headers,
  body: JSON.stringify({
    cwd,
    prompt: "Remember marker A=" + a + ". Reply with only its value.",
  }),
});
assert.equal(res.status, 200);
const events = (await res.text())
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const id = events.at(-1).id;
assert(
  events.at(-1).done &&
    id &&
    events
      .map((e) => e.delta)
      .join("")
      .includes(a),
);
console.log("Web created isolated session and replied with the requested marker");
const result = await run([
  "-p",
  "--output-format",
  "json",
  "--tools",
  "",
  "--strict-mcp-config",
  "--resume",
  id,
  "Remember marker B=" + b + ". Reply with only the remembered value of A.",
]);
assert(result.session_id === id && result.result.includes(a));
const history = await (await fetch(endpoint + "?" + new URLSearchParams({ cwd, id }), { headers, signal: AbortSignal.timeout(30000) })).json();
assert(history.messages.some((m) => m.role === "user" && m.text.includes(b)));
console.log("CLI recalled web marker and web read CLI message");
const resumed = await fetch(endpoint, {
  method: "POST",
  signal: AbortSignal.timeout(90000),
  headers,
  body: JSON.stringify({ cwd, id, prompt: "Reply with only the remembered value of B. Do not use tools." }),
});
assert.equal(resumed.status, 200);
const replies = (await resumed.text()).trim().split("\n").map((line) => JSON.parse(line));
assert(replies.at(-1).done && replies.at(-1).id === id, "Web did not finish on the same session");
assert(replies.map((event) => event.delta).join("").includes(b), "Web failed to recall CLI marker");
console.log("Web resumed the same CLI session and recalled its marker");
