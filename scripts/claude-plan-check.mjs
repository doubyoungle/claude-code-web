import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const url = "http://127.0.0.1:30142/api/claude";
const headers = { "x-claude-web": "1", "content-type": "application/json" };
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "claude-plan-")));
const marker = randomUUID().slice(0, 10);
writeFileSync(join(cwd, "sample file.txt"), marker);
const { defaultModel, models } = await (await fetch(url, { headers })).json();
assert(models.length > 0);
const post = (body) =>
  fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ cwd, prompt: "test", ...body }),
    signal: AbortSignal.timeout(90000),
  });
assert.equal((await post({ trusted: false, plan: true })).status, 400);
assert.equal((await post({ effort: "unknown" })).status, 400);
const response = await post({
  trusted: true,
  plan: true,
  effort: "medium",
  model: defaultModel || models[0],
  prompt:
    'Inspect @"sample file.txt" then give a one-line plan including its exact marker. Only read. No questions or edits.',
});
assert.equal(response.status, 200);
let data = "",
  reply = "",
  id,
  usage,
  mode;
for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
  const lines = (data + part).split("\n");
  data = lines.pop();
  for (const line of lines) {
    const event = JSON.parse(line);
    if (event.error) throw Error(event.error);
    if (event.id) id = event.id;
    if (event.mode) mode = event.mode;
    if (event.tool) {
      console.log(event.tool.name, event.tool.status);
      assert(["Read", "Glob", "Grep", "AskUserQuestion"].includes(event.tool.name));
    }
    assert(!event.approval);
    if (event.delta) reply += event.delta;
    if (event.usage) usage = event.usage;
  }
}
console.log({ mode, used: usage?.used, total: usage?.total, marker: reply.includes(marker), id, cwd });
assert.equal(mode, "plan");
assert(reply.includes(marker));
assert(usage?.used > 0);
assert.deepEqual(readdirSync(cwd), ["sample file.txt"]);
const history = await (await fetch(url + "?" + new URLSearchParams({ id, cwd }), { headers })).json();
assert(history.usage?.used > 0);
console.log("Plan, model, effort, @file and usage passed");
