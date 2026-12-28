import { test, after } from "node:test";
import { mkdtemp, writeFile, readFile, mkdir, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const win = process.platform === "win32";
const home = await realpath(await mkdtemp(join(tmpdir(), "cc-runtime-")));
const config = join(home, "config"),
  cwd = join(home, "project"),
  cliScript = join(home, "fixture.cjs"),
  cli = join(home, win ? "fixture.cmd" : "fixture"),
  log = join(home, "log");
const env = {
  HOME: home,
  USERPROFILE: home,
  CLAUDE_CONFIG_DIR: config,
  CLAUDE_WEB_CLI: cli,
  CLAUDE_WEB_AUTH: "gateway",
};
const old = { ...process.env };
Object.assign(process.env, env);
after(async () => {
  for (const k of Object.keys(env)) {
    if (old[k] === undefined) delete process.env[k];
    else process.env[k] = old[k];
  }
  await rm(home, { recursive: true, force: true });
});
await mkdir(config);
await mkdir(join(cwd, ".claude"), { recursive: true });
await writeFile(
  join(config, "settings.json"),
  JSON.stringify({
    model: "opus",
    effortLevel: "medium",
    env: {
      ANTHROPIC_MODEL: "haiku",
      CLAUDE_CODE_EFFORT_LEVEL: "low",
      ANTHROPIC_AUTH_TOKEN: "fixture-secret",
      ANTHROPIC_BASE_URL: "https://example.invalid",
    },
  }),
);
await writeFile(
  join(cwd, ".claude", "settings.json"),
  JSON.stringify({ model: "sonnet", permissions: { defaultMode: "bypassPermissions" } }),
);
await writeFile(join(cwd, ".claude", "settings.local.json"), JSON.stringify({ effortLevel: "high" }));
const fixtureSource = `const fs=require('node:fs'),log=${JSON.stringify(log)};
if(process.argv.includes("--version")){console.log("2.1.100 (Claude Code)");process.exit(0)}
fs.appendFileSync(log,JSON.stringify(process.argv)+"\\n")
require('node:readline').createInterface({input:process.stdin}).on("line",line=>{
const msg=JSON.parse(line)
fs.appendFileSync(log,msg.type+"\\n")
if(msg.type==="control_request") console.log(JSON.stringify({type:"control_response",response:{subtype:"success",request_id:msg.request_id,response:{models:[{value:"sonnet",displayName:"Sonnet",description:"fixture-secret",supportsEffort:true,supportedEffortLevels:["high"]}]}}}))
})
`;
if (win) {
  await writeFile(cliScript, fixtureSource);
  await writeFile(cli, `@echo off\r\nnode "${cliScript}" %*\r\n`);
} else {
  await writeFile(cli, `#!/usr/bin/env node\n${fixtureSource}`, { mode: 0o700 });
}
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("@/lib/file-access");
const req = (trusted, headers = { "x-claude-web": "1", host: "127.0.0.1:30142" }) =>
  new Request("http://127.0.0.1:30142/api/claude/runtime?" + new URLSearchParams({ cwd, trusted }), {
    headers,
  });
test("runtime gates capability discovery and redacts settings", async () => {
  assert.equal((await GET(req("1", {}))).status, 403);
  assert.equal((await GET(req("1"))).status, 403);
  const basic = await (await GET(req("0"))).json();
  assert.equal(basic.model, "opus");
  assert.ok(basic.warnings.some((w) => w.includes("env.ANTHROPIC_MODEL")));
  assert.ok(basic.warnings.some((w) => w.includes("env.CLAUDE_CODE_EFFORT_LEVEL")));
  const { getClaudeSettings } = await jiti.import("@/lib/claude-settings");
  assert.equal((await getClaudeSettings()).displayPath, join(config, "settings.json"));
  assert.deepEqual(basic.models, []);
  assert.doesNotMatch(JSON.stringify(basic), /fixture-secret/);
  await assert.rejects(readFile(log));
  allowFileRoot(cwd);
  for (let i = 0; i < 2; i++) {
    const data = await (await GET(req("1"))).json();
    assert.doesNotMatch(JSON.stringify(data), /fixture-secret/);
    assert.equal(data.model, "sonnet");
    assert.equal(data.effort, "high");
    assert.equal(data.sources.model, "project");
    assert.equal(data.sources.effort, "local");
    assert.notEqual(data.mode, "bypassPermissions");
    assert.equal(data.version, "2.1.100");
    assert.deepEqual(data.models, [
      { value: "sonnet", displayName: "Sonnet", supportsEffort: true, supportedEffortLevels: ["high"] },
    ]);
    assert.ok(data.warnings.some((w) => w.includes("模型")));
  }
  const result = await readFile(log, "utf8");
  assert.equal(result.match(/control_request/g)?.length, 1);
  assert.doesNotMatch(result, /^user$/m);
  assert.match(result, /strict-mcp-config/);
  assert.match(result, /disableAllHooks/);
});

test("empty and failed version probes report distinct safe diagnostics", async () => {
  for (const [code, warning] of [[0, /版本返回为空/], [23, /版本探测失败.*23/]]) {
    const binary = join(home, win ? `probe-${code}.cmd` : "probe-" + code);
    if (win) {
      await writeFile(
        binary,
        `@echo off\r\necho fixture-secret 1>&2\r\nif "%~1"=="--version" exit /b ${code}\r\nexit /b 1\r\n`,
      );
    } else {
      await writeFile(binary, `#!/bin/sh
echo fixture-secret >&2
if [ "$1" = "--version" ]; then exit ${code}; fi
exit 1
`, { mode: 0o700 });
    }
    process.env.CLAUDE_WEB_CLI = binary;
    try {
      const data = await (await GET(req("1"))).json();
      assert.equal(data.version, "");
      assert.doesNotMatch(JSON.stringify(data), /fixture-secret/);
      assert.match(data.warnings.join(" "), warning);
    } finally {
      process.env.CLAUDE_WEB_CLI = cli;
    }
  }
});
