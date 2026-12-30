import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const url = "http://127.0.0.1:30142/api/claude";
const headers = { "x-claude-web": "1", "content-type": "application/json" };
const decide = (requestId, allow) =>
  fetch(url + "/approval", { method: "POST", headers, body: JSON.stringify({ requestId, allow }) });
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "claude-tools-")));
console.log("Isolated tool approval project ready");
for (const mode of process.argv.slice(2)) {
  const controller = new AbortController();
  const file = join(cwd, mode + ".txt");
  const edit = mode === "allow";
  if (edit) writeFileSync(file, "before\n");
  const prompt = edit
    ? "Use Read to open " +
      file +
      " then Edit that file once replacing before with after. Do not use other tools. If denied stop. Reply only DONE."
    : "Use Write exactly once to create " +
      file +
      " containing only sample. If denied do not retry. Use no other tools. Reply only DONE.";
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ cwd, trusted: true, toolPreset: edit ? ["Read", "Edit"] : ["Write"], prompt }),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
  });
  assert.equal(response.status, 200);
  let buffer = "",
    count = 0,
    id,
    requestId,
    done = false;
  const tools = new Map();
  outer: for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + part).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const e = JSON.parse(line);
      if (e.id) id = e.id;
      if (e.error) throw Error(e.error);
      if (e.done) done = true;
      if (e.tool) {
        tools.set(e.tool.id, e.tool);
        console.log(mode, e.tool.name, e.tool.status);
      }
      if (!e.approval) continue;
      count++;
      const { tool } = e.approval;
      requestId = e.approval.requestId;
      assert.equal(tool.name, edit ? "Edit" : "Write");
      assert.equal(tool.input.file_path, file);
      if (edit) {
        assert.equal(tool.input.old_string.trim(), "before");
        assert.equal(tool.input.new_string.trim(), "after");
        assert.equal(readFileSync(file, "utf8"), "before\n");
      } else assert(!existsSync(file));
      if (mode === "abort") {
        controller.abort();
        break outer;
      }
      assert.equal((await decide(requestId, edit)).status, 200);
      assert.equal((await decide(requestId, false)).status, 409);
    }
  }
  assert.equal(count, 1);
  if (mode === "abort") {
    await sleep(1500);
    assert.equal((await decide(requestId, false)).status, 409);
    assert(!existsSync(file));
  } else {
    assert(done);
    if (edit) assert.equal(readFileSync(file, "utf8").trim(), "after");
    else assert(!existsSync(file));
    const history = await (await fetch(url + "?" + new URLSearchParams({ id, cwd }), { headers })).json();
    const stored = history.messages.filter((m) => m.tool).map((m) => m.tool);
    console.log(
      "history",
      stored.map((t) => [t.name, t.status]),
    );
    assert(
      stored.some((t) => t.name === (edit ? "Edit" : "Write") && t.status === (edit ? "done" : "denied")),
    );
    assert.equal(stored.length, tools.size);
  }
  console.log(mode, "passed");
}
