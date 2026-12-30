import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { claudeProjectDirName } from "../../../lib/claude-transcript.mjs";
import { Transcript } from "./messages.ts";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { extractClaudeSearchUnits, searchClaudeSessions } = await jiti.import("../../../lib/claude-search.ts");

function toolResult(content, isError = false) {
  const transcript = new Transcript();
  const name = isError ? "Agent" : "Read";
  transcript.accept("assistant", { content: [{ type: "tool_use", id: "call", name, input: {} }] });
  transcript.accept("user", {
    content: [{ type: "tool_result", tool_use_id: "call", content, is_error: isError }],
  });
  return transcript.messages[0].tool;
}

test("120K tool output drops a split pair only when truncated", () => {
  const fit = "x".repeat(119_998) + "𠮷";
  const suffix = "\n… 输出已截断";
  assert.ok(toolResult(fit).output === fit);
  assert.ok(toolResult(fit + "!").output === fit + suffix);
  const head = "a".repeat(119_999);
  assert.ok(toolResult(head + "🚀").output === head + suffix);
});

test("the 500-unit subagent error preview is well formed", () => {
  const head = "错".repeat(499);
  assert.ok(toolResult(head + "𠮷", true).agent.error === head);
});

const row = (content) => ({ type: "assistant", message: { content } });

test("search drops partial pairs at 50K per unit and 2M per session without skipping valid text", () => {
  const fit = "文".repeat(49_998) + "𠮷";
  const head = "文".repeat(49_999);
  const [a, b] = extractClaudeSearchUnits([row(fit + "!"), row(head + "𠮷")]);
  assert.ok(a.text === fit);
  assert.ok(b.text === head);
  const prefix = Array(39).fill(row(fit));
  const units = extractClaudeSearchUnits([...prefix, row("文"), row(head.slice(1) + "🚀"), row("x")]);
  assert.equal(units.length, 41);
  assert.equal(units.at(-1).text.length, 49_998);
  assert.ok(units.at(-1).text.isWellFormed());
  assert.equal(units.reduce((n, unit) => n + unit.text.length, 0), 1_999_999);
});

test("search masks secrets before cropping both snippet edges and title, and reports clipped cached units", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "search-unicode-")));
  const cwd = join(root, "project");
  const config = join(root, ".claude");
  const { HOME, USERPROFILE, CLAUDE_CONFIG_DIR } = process.env;
  const previous = { HOME, USERPROFILE, CLAUDE_CONFIG_DIR };
  const cache = globalThis.__claudeWebSearchCache;
  t.after(async () => {
    for (const key of ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    globalThis.__claudeWebSearchCache = cache;
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  Object.assign(process.env, { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: config });
  globalThis.__claudeWebSearchCache = undefined;
  await mkdir(cwd);
  const dir = join(config, "projects", claudeProjectDirName(cwd));
  await mkdir(dir, { recursive: true });
  const sessionId = randomUUID();
  const common = { cwd, sessionId, timestamp: new Date().toISOString(), isSidechain: false };
  const user = {
    ...common,
    uuid: randomUUID(),
    parentUuid: null,
    type: "user",
    message: { role: "user", content: "prompt" },
  };
  const reveal = (text) => text.replace("[密钥已隐藏]", "example-secret-9876");
  const title = "boundarytitle API_KEY=[密钥已隐藏] ".padEnd(199, "文");
  // The first and last code units of the 150-unit snippet would be half of a pair.
  const center = ("文".repeat(41) + "needletest API_KEY=[密钥已隐藏] ").padEnd(148, "字");
  // The 50K limit falls inside the last pair, leaving just three characters of a credential.
  const tail = " tailmark API_KEY=abc";
  const blocks = [
    "示例🚀" + reveal(center) + "𠮷结尾",
    "文".repeat(49_999 - tail.length) + tail + "🚀123456789",
  ].map((text) => ({ type: "text", text }));
  const assistant = {
    ...common,
    uuid: randomUUID(),
    parentUuid: user.uuid,
    type: "assistant",
    message: { role: "assistant", content: blocks },
  };
  const custom = { type: "custom-title", sessionId, customTitle: reveal(title) + "🚀!" };
  const jsonl = [user, assistant, custom].map((r) => JSON.stringify(r) + "\n").join("");
  await writeFile(join(dir, sessionId + ".jsonl"), jsonl);
  for (const [query, kind] of [
    ["needletest", "assistant"],
    ["boundarytitle", "title"],
    ["tailmark", "assistant"],
  ]) {
    const result = await searchClaudeSessions(query, false);
    const match = result.matches.find((m) => m.kind === kind && m.sessionId === sessionId);
    assert.ok(match, query);
    assert.equal(result.truncated, true);
    assert.equal(match.summary, title);
    assert.ok(match.snippet.isWellFormed());
    assert.ok(match.snippet.length <= 152);
    assert.doesNotMatch(JSON.stringify(result), /example-secret|API_KEY=abc/);
    if (query === "needletest") assert.equal(match.snippet, "…" + center + "…");
    if (query === "tailmark") assert.ok(match.snippet.endsWith("tailmark API_KEY=[密钥已隐藏]"));
  }
});
