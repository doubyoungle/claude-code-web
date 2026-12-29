// Real independent CLI, isolated home and loopback-only dummy provider. No Next server required.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readlink, realpath, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";
import { probeVersion } from "../lib/claude-probe.mjs";
import { claudeExecutable, windowsEnvironmentValue } from "../lib/claude-env.mjs";
import { spawnClaudeCodeProcess } from "../lib/claude-spawn.mjs";
import { claudeProjectDir } from "../lib/claude-transcript.mjs";
import { writeCliFixture } from "./claude-cli-fixture.mjs";

const executable = process.argv.includes("--bundled")
  ? await realpath(join(process.cwd(), `node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`,
    process.platform === "win32" ? "claude.exe" : "claude"))
  : claudeExecutable();
const cwd = realpathSync.native(await mkdtemp(join(tmpdir(), "cli-active-")));
const config = join(cwd, "config");
const id = randomUUID(), other = randomUUID();
let pending = false;
const sink = createServer((req) => {
  req.resume();
  if (req.url.startsWith("/v1/messages")) pending = true;
});
let child, exited, launchError;
try {
  sink.listen(0, "127.0.0.1");
  await once(sink, "listening");
  const profile = { HOME: cwd, USERPROFILE: cwd, CLAUDE_CONFIG_DIR: config };
  if (process.platform === "win32") {
    profile.APPDATA = join(cwd, "AppData", "Roaming");
    profile.LOCALAPPDATA = join(cwd, "AppData", "Local");
    await mkdir(profile.APPDATA, { recursive: true });
    await mkdir(profile.LOCALAPPDATA, { recursive: true });
  }
  // Keep executable discovery available without inheriting the user's
  // provider, proxy, plugin, hook or authentication settings.
  const env = {
    ...profile,
    PATH: windowsEnvironmentValue(process.env, "PATH") || "",
    TMP: cwd, TEMP: cwd, TMPDIR: cwd,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ANTHROPIC_API_KEY: "local-fixture",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:" + sink.address().port,
  };
  if (process.platform === "win32") {
    for (const name of ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", "CLAUDE_CODE_GIT_BASH_PATH"]) {
      const value = windowsEnvironmentValue(process.env, name);
      if (value) env[name] = value;
    }
  }
  const version = await probeVersion(executable, cwd, 8000, env);
  console.log(JSON.stringify({ stage: "version", ...version }));
  assert.equal(version.status, "ok");
  const started = performance.now();
  child = spawnClaudeCodeProcess({
    command: executable,
    args: ["-p", "--session-id", id, "--tools", "", "--strict-mcp-config", "fixture"],
    cwd, env,
  });
  child.once("error", error => { launchError = error; });
  exited = new Promise(resolve => child.once("close", (...result) => resolve(result)));
  child.stdout.resume();
  child.stderr.resume();
  child.stdin.end();
  const cli = writeCliFixture(cwd, `
const emit = o => console.log(JSON.stringify(o));
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const m = JSON.parse(line);
  if (m.type === "control_request") emit({type:"control_response",response:{
    subtype:"success",request_id:m.request_id,response:{settings_applied:true,hooks_applied:true}
  }});
  if (m.type === "user") emit({type:"result",subtype:"success",session_id:process.argv[process.argv.indexOf("--resume")+1],
    uuid:crypto.randomUUID(),is_error:false,result:"fixture"});
});
`);
  Object.assign(process.env, profile, { CLAUDE_WEB_AUTH: "native", CLAUDE_WEB_CLI: cli });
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
  const project = await claudeProjectDir(cwd, config);
  const file = (id) => join(project, id + ".jsonl");
  const sessions = join(config, "sessions");
  // A custom .cmd wrapper can have a different PID from the real Claude
  // executable. Identify its marker by the unique ID in this test profile.
  async function isBusy() {
    for (const name of await readdir(sessions).catch(() => [])) {
      if (!/^\d+\.json$/.test(name)) continue;
      const entry = await readFile(join(sessions, name), "utf8").then(JSON.parse).catch(() => null);
      if (entry?.sessionId === id && entry.status === "busy") {
        if (process.platform === "linux") {
          const [, token, ...ns] = String(entry.pidDomain).split(":");
          const boot = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
          const machine = (await readFile("/etc/machine-id", "utf8").catch(() => "")).trim();
          const stat = await readFile(`/proc/${entry.pid}/stat`, "utf8");
          console.log(JSON.stringify({
            tokenLength: token?.length,
            namespaceMatches: ns.join(":") === await readlink("/proc/self/ns/pid"),
            bootMatches: boot.startsWith(token),
            machineMatches: machine.startsWith(token),
            startMatches: entry.procStart === stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19],
          }));
        }
        console.log(JSON.stringify({
          stage: "marker",
          pidMatches: entry.pid === Number(name.slice(0, -5)),
          childMatches: entry.pid === child.pid,
          domainKind: String(entry.pidDomain).split(":")[0],
          startType: typeof entry.procStart,
        }));
        return true;
      }
    }
    return false;
  }
  for (let n = 0; n < 200; n++) {
    if (launchError) throw Error("CLI fixture process could not start");
    assert.equal(child.exitCode, null, "CLI terminated during startup");
    if (pending &&
        (await readFile(file(id), "utf8").catch(() => "")).includes('"type":"user"') && await isBusy()) break;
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
  if (sink.listening) {
    const closed = once(sink, "close");
    sink.close();
    sink.closeAllConnections();
    await closed;
  }
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
}
