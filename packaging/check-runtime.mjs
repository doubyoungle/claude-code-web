import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** Check that the copied native PTY runs commands in the copied standalone server. */
export async function verifyDesktopTerminal(endpoint, cwd) {
  async function post(path, body) {
    const response = await fetch(endpoint + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) assert.fail(path + " " + response.status + " " + await response.text());
    return response.json();
  }
  await post("/api/cwd/validate", { cwd });
  const id = randomBytes(16).toString("hex");
  assert.equal((await post("/api/terminal", { cwd, id })).id, id);
  const path = "/api/terminal/" + id;
  const signal = AbortSignal.timeout(15000);
  let reader;
  try {
    const events = await fetch(endpoint + "/api/terminal/events?t=" + id, { signal });
    assert.equal(events.status, 200);
    assert.ok(events.body);
    reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
    await post(path, { type: "input", data: `node -p "'claude-stage-'+'pty-ok'"\r` });
    let output = "";
    let buffer = "";
    while (!output.includes("claude-stage-pty-ok")) {
      const { done, value } = await reader.read();
      assert.equal(done, false, "Terminal stream ended before command output");
      const lines = (buffer + value).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const frame = JSON.parse(line.slice(6));
        if (frame.type === "output") output = (output + frame.data).slice(-65536);
      }
    }
    console.log("Bundled native terminal command and event delivery passed");
  } finally {
    if (reader) await reader.cancel().catch(() => {});
    const response = await fetch(endpoint + path + "?" + new URLSearchParams({ cwd }), {
      method: "DELETE",
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
  }
}
