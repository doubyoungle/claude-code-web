import { claudeEnvironment } from "../lib/claude-env.mjs";
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const cwd = mkdtempSync(join(tmpdir(), "claude-web-check-"));
process.once("exit", () => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
const env = claudeEnvironment();
const cli = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
const code = () => randomUUID().slice(0, 8);
const a = code(),
  b = code();
function run(args, prompt, expected) {
  const result = JSON.parse(
    execFileSync(
      cli,
      ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", ...args, prompt],
      {
        cwd,
        env,
        encoding: "utf8",
        timeout: 90000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ),
  );
  assert(!result.is_error && result.result.includes(expected), "CLI reply mismatch");
  return result.session_id;
}
try {
  const id = run([], "Remember marker A=" + a + ". Reply with only its value.", a);
  console.log("CLI authenticated without inherited provider variables. Test session:", id, cwd);
  const { query, listSessions, getSessionMessages } = await import("@anthropic-ai/claude-agent-sdk");
  const listed = async () => (await listSessions({ dir: cwd })).some((s) => s.sessionId === id);
  assert(await listed());
  console.log("SDK listed CLI session");
  let reply = "";
  for await (const m of query({
    prompt: "Remember marker B=" + b + ". Reply with only the previously remembered value of A.",
    options: {
      cwd,
      env,
      pathToClaudeCodeExecutable: cli,
      resume: id,
      settingSources: ["user"],
      tools: [],
      strictMcpConfig: true,
      persistSession: true,
      includePartialMessages: true,
      systemPrompt: { type: "preset", preset: "claude_code" },
    },
  })) {
    if (m.type === "result") {
      assert.equal(m.session_id, id);
      if (m.subtype === "success") reply = m.result;
    }
  }
  assert(reply.includes(a), "SDK failed to recall A");
  console.log("SDK resumed CLI and recalled A");
  assert.equal(run(["--resume", id], "Reply with only the remembered value of B.", b), id);
  const history = await getSessionMessages(id, { dir: cwd });
  assert(history.filter((m) => m.type === "user").length >= 3);
  console.log("CLI resumed SDK and recalled B; SDK read all three turns");
} catch (e) {
  console.error(
    "Check failed",
    e.code,
    e.status,
    String(e.stdout || e.message).match(
      /401|403|429|502|503|timeout|mismatch|failed to recall A|MODULE_NOT_FOUND|Invalid model|not found/i,
    )?.[0],
  );
  process.exitCode = 1;
}
