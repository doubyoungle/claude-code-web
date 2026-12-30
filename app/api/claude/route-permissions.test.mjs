import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createJiti } from "jiti";
import { writeCliFixture } from "../../../scripts/claude-cli-fixture.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const headers = { host: "localhost:30142", "x-claude-web": "1" };
const url = "http://localhost:30142/api/claude";

async function fixture(t, settings, source) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "cc-permission-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = join(home, ".claude");
  const cwd = join(home, "project");
  await mkdir(config);
  await mkdir(cwd);
  await writeFile(join(config, "settings.json"), JSON.stringify(settings));
  const env = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: config,
    CLAUDE_WEB_AUTH: "native",
    CLAUDE_WEB_CLI: writeCliFixture(home, source),
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  return { cwd, ...(await jiti.import("./route.ts")) };
}

test("initial catalog omits credentials accidentally pasted into model settings", async (t) => {
  const sample = "sk-synthetic-fixture-only";
  const alias = "gateway/claude-sonnet-4-6[1m]";
  const { GET } = await fixture(
    t,
    { model: sample, env: { ANTHROPIC_DEFAULT_OPUS_MODEL: sample, ANTHROPIC_MODEL: alias } },
    'console.log("2.1.100 (Claude Code)")',
  );
  const response = await GET(new Request(url, { headers }));
  assert.equal(response.status, 200);
  const catalog = await response.json();
  assert.equal(catalog.defaultModel, "");
  assert.ok(catalog.models.includes(alias));
  assert.ok(!JSON.stringify(catalog).includes(sample));
});

test("inherited dontAsk skips web prompts for MCP and denies unresolved calls", async (t) => {
  // Exercise the real SDK with a local CLI fixture. Run both callbacks even
  // if the real CLI would normally reject the tool after the first one.
  const cli = `
    const emit = data => console.log(JSON.stringify(data));
    const tool_name = "mcp__fixture__status", tool_use_id = "fixture";
    const session_id = crypto.randomUUID();
    let callback_id;
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const msg = JSON.parse(line);
      if (msg.type === "control_request") {
        if (msg.request.subtype === "initialize")
          callback_id = msg.request.hooks.PreToolUse[0].hookCallbackIds[0];
        emit({type:"control_response",response:{subtype:"success",request_id:msg.request_id,
          response:{settings_applied:true,hooks_applied:true,hook_on_failure_supported:true}}});
      }
      if (msg.type === "user")
        emit({type:"control_request",request_id:"hook",request:{subtype:"hook_callback",callback_id,
          tool_use_id,input:{hook_event_name:"PreToolUse",session_id,cwd:process.cwd(),transcript_path:"",
            tool_name,tool_use_id,tool_input:{}}}});
      if (msg.type !== "control_response" || msg.response.subtype !== "success") return;
      if (msg.response.request_id === "hook")
        emit({type:"control_request",request_id:"tool",request:{subtype:"can_use_tool",tool_name,tool_use_id,input:{}}});
      if (msg.response.request_id === "tool")
        emit({type:"result",subtype:"success",session_id,uuid:crypto.randomUUID(),is_error:false,
          result:process.argv.includes("--permission-mode") ? "overridden" : msg.response.response.behavior});
    });
  `;
  const { cwd, POST } = await fixture(t, { permissions: { defaultMode: "dontAsk" } }, cli);
  const response = await POST(new Request(url, {
    method: "POST", headers, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ cwd, trusted: true, prompt: "fixture", permissionMode: "inherit" }),
  }));
  assert.equal(response.status, 200);
  const events = [];
  for await (const chunk of response.body) {
    const event = JSON.parse(new TextDecoder().decode(chunk));
    assert.ok(!event.approval, "unexpected approval request");
    events.push(event);
  }
  assert.equal(events.at(-1)?.done, true);
  assert.ok(events.some((event) => event.delta === "deny"));
});
