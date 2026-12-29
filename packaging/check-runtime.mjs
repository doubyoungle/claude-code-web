import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** Check that the copied native PTY runs commands in the copied standalone server. */
export async function verifyDesktopTerminal(endpoint, cwd, shutdownTest) {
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
  assert.equal((await post("/api/terminal", { cwd, id, cols: 200, rows: 40 })).id, id);
  const path = "/api/terminal/" + id;
  const signal = AbortSignal.timeout(shutdownTest ? 90000 : 15000);
  let reader;
  let output = "";
  try {
    const events = await fetch(endpoint + "/api/terminal/events?t=" + id, { signal });
    assert.equal(events.status, 200);
    assert.ok(events.body);
    reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
    const send = (data) => post(path, { type: "input", data });
    const command = `node -p "'claude-stage-'+'pty-ok'"\r`;
    // PowerShell can discard input sent before its interactive prompt opens.
    let sent = process.platform !== "win32";
    if (sent) await send(command);
    let pending = "";
    let buffer = "";
    while (!output.includes("claude-stage-pty-ok")) {
      const { done, value } = await reader.read();
      assert.equal(done, false, "Terminal stream ended before command output");
      const lines = (buffer + value).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const frame = JSON.parse(line.slice(6));
        if (frame.type === "exit" || frame.type === "missing") assert.fail("Unexpected PTY " + frame.type + " " + (frame.exitCode ?? ""));
        if (frame.type !== "output") continue;
        output = (output + frame.data).slice(-65536);
        if (process.platform === "win32") {
          // ConPTY may query the terminal cursor before presenting a prompt.
          pending += frame.data;
          if (pending.includes("\x1b[6n")) {
            await send("\x1b[1;1R");
            pending = "";
          }
          pending = pending.slice(-3);
          if (!sent && output.includes(">")) {
            sent = true;
            await send(command);
          }
        }
      }
    }
    console.log("Bundled native terminal command and event delivery passed");
    if (shutdownTest) await shutdownTest(send);
  } catch (error) {
    console.error("Staged terminal tail", JSON.stringify(output.slice(-800)));
    throw error;
  } finally {
    if (reader) await reader.cancel().catch(() => {});
    // A lifecycle probe must observe the server taking its PTY down on its
    // own. A separate DELETE could mask a leak or target a replacement.
    if (!shutdownTest) {
      const response = await fetch(endpoint + path + "?" + new URLSearchParams({ cwd }), {
        method: "DELETE",
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200);
    }
  }
}
