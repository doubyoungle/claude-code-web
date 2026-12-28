import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { sanitizeAssistantText } from "../../../lib/model-output.mjs";
import { Transcript } from "./messages.ts";

const leaked =
  '\n\n<\uFF5CDSML\uFF5C calls>\n<\uFF5CDSML\uFF5C invoke name="Read">\n<\uFF5CDSML\uFF5C parameter name="file_path" string="true">C:\\Users\\Administrator\\.claude\\projects\\C--Users-Administrator\\memory\\deepseek-vscode-codex-config.md</\uFF5CDSML\uFF5C parameter>\n</\uFF5CDSML\uFF5C invoke>\n<\uFF5CDSML\uFF5C invoke name="Glob">\n<\uFF5CDSML\uFF5C parameter name="pattern" string="true">**/*magpie*</\uFF5CDSML\uFF5C parameter>\n</\uFF5CDSML\uFF5C invoke>\n</\uFF5CDSML\uFF5C calls>';

test("assistant DSML leaks become a readable notice with called tool names", () => {
  const clean = sanitizeAssistantText(leaked);
  assert.match(clean, /模型返回了无法解析的 DSML 工具调用（Read、Glob）/);
  assert.match(clean, /这些调用没有执行/);
  assert.ok(!clean.includes("DSML｜") && !clean.includes("invoke"));
  assert.equal(sanitizeAssistantText(clean), clean, "sanitizing the notice again is a no-op");
});

test("surrounding prose is kept and incomplete leaks still produce a notice", () => {
  assert.equal(
    sanitizeAssistantText("先检查一下配置文件。\n\n" + leaked),
    "先检查一下配置文件。\n\n> 模型返回了无法解析的 DSML 工具调用（Read、Glob），这些调用没有执行。请重试，或切换模型。",
  );
  const truncated = "前文\n<｜DSML｜ invoke name=\"Read\">\n<｜DSML｜ parameter name=\"file_path\">a.txt";
  const clean = sanitizeAssistantText(truncated);
  assert.match(clean, /^前文\n\n> 模型返回了无法解析的 DSML 工具调用（Read），这些调用没有执行/);
  assert.ok(!clean.includes("parameter"));
});

test("DSML examples inside fenced and inline code are left untouched", () => {
  const example = "普通示例：\n```xml\n" + leaked + "\n```\n行内 `" + leaked.replace(/\n/g, " ") + "` 也不改。";
  assert.equal(sanitizeAssistantText(example), example);
  const mixed = example + "\n\n" + leaked;
  const clean = sanitizeAssistantText(mixed);
  assert.ok(clean.startsWith(example), "the code example must stay intact");
  assert.match(clean.slice(example.length), /DSML 工具调用（Read、Glob）/);
  assert.ok(!clean.slice(example.length).includes("invoke"));
});

test("Transcript retains the original text for history, export and copy", () => {
  const transcript = new Transcript();
  transcript.accept("assistant", { content: [{ type: "text", text: leaked }] }, "assistant-dsml");
  transcript.accept("user", { content: [{ type: "text", text: leaked }] }, "user-dsml");
  assert.equal(transcript.messages.length, 2);
  assert.equal(transcript.messages[0].text, leaked);
  assert.equal(transcript.messages[1].text, leaked);
});

const call = '<｜DSML｜invoke name="Read">arg</｜DSML｜invoke>';

test("CommonMark code, escaped markers and unknown tags stay literal", () => {
  for (const sample of [
    "    " + call,
    "> ~~~xml\r\n> " + call + "\r\n> ~~~",
    "- example\n\n      " + call,
    "`code\n" + call + "`",
    "\\<｜DSML｜calls>",
    "plain <｜DSML｜test> and </｜DSML｜test>",
    "这里介绍 <｜DSML｜calls> 标记",
    "header <｜DSML｜parameter name=\"text\">example</｜DSML｜parameter>",
    "a single unmatched closing </｜DSML｜invoke>",
  ]) assert.equal(sanitizeAssistantText(sample), sample, sample);
});

test("incomplete calls never discard trailing prose or a protected example", () => {
  const suffix = "\n\n后续正文\n\n~~~xml\n" + call + "\n~~~";
  for (const start of ['<｜DSML｜calls>', '<｜DSML｜invoke name="Read">', '<|tool_calls_begin|>']) {
    const visible = sanitizeAssistantText(start + suffix);
    assert.ok(visible.includes("后续正文"));
    assert.ok(visible.includes(call));
  }
  const mixed = sanitizeAssistantText("引言\n\n" + call + "\n\n尾声");
  assert.match(mixed, /DSML 工具调用/);
  assert.ok(mixed.indexOf("DSML 工具调用") < mixed.indexOf("尾声"));
  assert.ok(mixed.startsWith("引言"));
});

test("search hides leaked assistant markup while retaining code, prose and user examples", async () => {
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
  const { extractClaudeSearchUnits } = await jiti.import("@/lib/claude-search.ts");
  const rows = [
    { type: "assistant", message: { content: leaked } },
    { type: "assistant", message: { content: "    " + call } },
    { type: "assistant", message: { content: '<｜DSML｜invoke name="Read">\n\n保留后文' } },
    { type: "user", message: { content: call } },
    { type: "assistant", message: { content: call, commandOutput: true } },
  ];
  const units = extractClaudeSearchUnits(rows);
  assert.match(units[0].text, /DSML 工具调用/);
  assert.doesNotMatch(units[0].text, /invoke|magpie/);
  assert.ok(units[1].text.includes(call));
  assert.match(units[2].text, /保留后文/);
  assert.equal(units[3].text, call);
  assert.equal(units[4].text, call);
});
