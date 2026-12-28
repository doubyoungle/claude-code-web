// Real independent CLI, isolated home and loopback-only dummy provider. No Next server required.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, realpath, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";
import { probeVersion } from "../lib/claude-probe.mjs";
import { claudeExecutable } from "../lib/claude-env.mjs";

const executable = claudeExecutable();
const cwd = await realpath(await mkdtemp(join(tmpdir(), "cli-active-")));
const config = join(cwd, "config");
const id = randomUUID(), other = randomUUID();
let pending = false;
const sink = createServer((req) => {
  req.resume();
  if (req.url.startsWith("/v1/messages")) pending = true;
});
sink.listen(0, "127.0.0.1");
await once(sink, "listening");
const env = {
  HOME: cwd, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ANTHROPIC_API_KEY: "local-fixture",
  ANTHROPIC_BASE_URL: "http://127.0.0.1:" + sink.address().port,
};
let child, exited;
try {
  const version = await probeVersion(executable, cwd, 8000, env);
  console.log(JSON.stringify({ stage: "version", ...version }));
  assert.equal(version.status, "ok");
  const started = performance.now();
  child = spawn(executable, ["-p", "--session-id", id, "--tools", "", "--strict-mcp-config", "fixture"], {
    cwd, stdio: "ignore", env,
  });
  exited = once(child, "close");
  const cli = join(cwd, "fixture");
  Object.assign(process.env, { HOME: cwd, CLAUDE_CONFIG_DIR: config, CLAUDE_WEB_AUTH: "native", CLAUDE_WEB_CLI: cli });
  await writeFile(cli, `#!/usr/bin/env node
const emit = o => console.log(JSON.stringify(o));
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const m = JSON.parse(line);
  if (m.type === "control_request") emit({type:"control_response",response:{
    subtype:"success",request_id:m.request_id,response:{settings_applied:true,hooks_applied:true}
  }});
  if (m.type === "user") emit({type:"result",subtype:"success",session_id:process.argv[process.argv.indexOf("--resume")+1],
    uuid:crypto.randomUUID(),is_error:false,result:"fixture"});
});
`, { mode: 0o700 });
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
  const { POST } = await jiti.import("../app/api/claude/route.ts");
  const { GET } = await jiti.import("../app/api/claude/watch/route.ts");
  const headers = { host: "127.0.0.1:30142", "x-claude-web": "1" };
  const url = "http://127.0.0.1:30142/api/claude";
  const submit = async (id, status) => {
    const response = await POST(new Request(url, {
      method: "POST", headers, body: JSON.stringify({ id, cwd, prompt: "fixture" }),
    }));
    const body = await response.text();
    assert.equal(response.status, status);
    if (status === 200) assert.equal(JSON.parse(body.trim().split("\n").at(-1)).done, true);
    else assert.match(body, /CLI/);
  };
  const file = (id) => join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), id + ".jsonl");
  for (let n = 0; n < 200; n++) {
    assert.equal(child.exitCode, null, "CLI terminated during startup");
    const entry = await readFile(join(config, "sessions", child.pid + ".json"), "utf8").then(JSON.parse).catch(() => null);
    if (pending && entry?.status === "busy" &&
        (await readFile(file(id), "utf8").catch(() => "")).includes('"type":"user"')) break;
    assert.ok(n < 199, "CLI startup timed out before busy marker and transcript");
    await delay(50);
  }
  console.log(JSON.stringify({ stage: "startup", status: "busy", elapsedMs: Math.round(performance.now() - started) }));
  await writeFile(file(other), (await readFile(file(id), "utf8")).replaceAll(id, other));
  await submit(id, 409);
  await submit(other, 200);
  const response = GET(new Request(url + "/watch?id=" + id, { headers, signal: AbortSignal.timeout(8000) }));
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const until = async (state) => {
    for (;;) {
      const { done, value } = await reader.read();
      assert.ok(!done, "timeout waiting for CLI status");
      if (JSON.parse(value).cliBusy === state) return;
    }
  };
  try {
    await until(true);
    child.kill();
    const [exitCode, signal] = await exited;
    console.log(JSON.stringify({ stage: "stop", exitCode, signal }));
    await until(false);
    await submit(id, 200);
    console.log("External CLI busy blocked same session, allowed other session, restored after exit");
  } finally {
    await reader.cancel();
  }
} finally {
  child?.kill("SIGKILL");
  await exited;
  sink.closeAllConnections();
  sink.close();
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
}
