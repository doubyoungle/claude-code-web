import assert from "node:assert/strict";
import test from "node:test";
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

test("Transcript only sanitizes assistant text; user messages keep literal DSML", () => {
  const transcript = new Transcript();
  transcript.accept("assistant", { content: [{ type: "text", text: leaked }] }, "assistant-dsml");
  transcript.accept("user", { content: [{ type: "text", text: leaked }] }, "user-dsml");
  assert.equal(transcript.messages.length, 2);
  assert.match(transcript.messages[0].text, /DSML 工具调用（Read、Glob）/);
  assert.ok(!transcript.messages[0].text.includes("invoke"));
  assert.equal(transcript.messages[1].text, leaked);
});
