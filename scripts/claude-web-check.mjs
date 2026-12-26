import { claudeEnvironment } from "../lib/claude-env.mjs";
// Run against the local Next server. Only inspect the newly generated session.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "claude-web-http-")));
const endpoint = "http://127.0.0.1:30142/api/claude";
const headers = {
  "x-claude-web": "1",
  "content-type": "application/json",
  origin: new URL(endpoint).origin,
};
const a = randomUUID().slice(0, 8),
  b = randomUUID().slice(0, 8);
const res = await fetch(endpoint, {
  method: "POST",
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
console.log("Web created session", id, cwd);
const env = claudeEnvironment();
const result = JSON.parse(
  execFileSync(
    "claude",
    [
      "-p",
      "--output-format",
      "json",
      "--tools",
      "",
      "--strict-mcp-config",
      "--resume",
      id,
      "Remember marker B=" + b + ". Reply with only the remembered value of A.",
    ],
    {
      cwd,
      env,
      timeout: 90000,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    },
  ),
);
assert(result.session_id === id && result.result.includes(a));
const history = await (await fetch(endpoint + "?" + new URLSearchParams({ cwd, id }), { headers })).json();
assert(history.messages.some((m) => m.role === "user" && m.text.includes(b)));
console.log("CLI recalled web marker and web read CLI message");
