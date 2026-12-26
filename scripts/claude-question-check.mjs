import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const url = "http://127.0.0.1:30142/api/claude";
const headers = { "x-claude-web": "1", "content-type": "application/json" };
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "claude-questions-")));
const response = await fetch(url, {
  method: "POST",
  headers,
  body: JSON.stringify({
    cwd,
    trusted: true,
    prompt:
      "Call AskUserQuestion exactly once to ask which color I prefer. Give just two options Azure and Coral. Do not use other tools. After I answer reply only with the chosen color.",
  }),
  signal: AbortSignal.timeout(90000),
});
let buffer = "",
  asked = false,
  reply = "";
for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
  const lines = (buffer + chunk).split("\n");
  buffer = lines.pop();
  for (const line of lines) {
    const e = JSON.parse(line);
    if (e.tool) console.log(e.tool.name, e.tool.status);
    if (e.error) throw Error(e.error);
    if (e.delta) reply += e.delta;
    if (!e.approval) continue;
    const { tool, requestId } = e.approval;
    assert.equal(tool.name, "AskUserQuestion");
    const q = tool.input.questions[0];
    assert(q.options.some((o) => o.label === "Coral"));
    const decide = (answers) =>
      fetch(url + "/approval", {
        method: "POST",
        headers,
        body: JSON.stringify({ requestId, allow: true, answers }),
      });
    assert.equal((await decide({})).status, 400);
    assert.equal((await decide({ [q.question]: "Coral" })).status, 200);
    asked = true;
  }
}
assert(asked && reply.includes("Coral"));
console.log("Question validated and answered");
