import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeAttachment } from "@/app/claude/types";
import { attachmentLimit, attachmentType, maxFiles, maxTotal } from "../../claude/attachment-content.mjs";
import { normalizeCommandAlias } from "../../claude/command-alias.mjs";

export function validateAttachments(value: unknown): ClaudeAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxFiles) throw Error("单次最多发送 10 个附件");
  let total = 0;
  return value.map((file) => {
    const { name, data, mimeType } = file ?? {};
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 255 ||
      /[\\/\r\n]/.test(name) ||
      typeof data !== "string" ||
      !data ||
      data.length > Math.ceil((maxTotal - total) / 3) * 4
    ) {
      throw Error("附件格式有误或总大小超过 10 MiB");
    }
    const buffer = Buffer.from(data, "base64");
    total += buffer.byteLength;
    if (total > maxTotal || data !== buffer.toString("base64"))
      throw Error("附件编码无效或总大小超过 10 MiB");
    const issue = attachmentLimit(mimeType, buffer.length);
    if (issue) throw Error(issue);
    const detected = attachmentType(buffer);
    if (!detected || detected !== mimeType) throw Error("不支持该附件类型，或附件内容与格式不符");
    return { name, mimeType: detected, data };
  });
}

export function attachmentPrompt(
  prompt: string,
  files: ClaudeAttachment[],
  sessionId?: string,
  keepAlias = false,
): string | AsyncIterable<SDKUserMessage> {
  const normalized = keepAlias ? prompt : normalizeCommandAlias(prompt);
  if (!files.length) return normalized;
  async function* input(): AsyncGenerator<SDKUserMessage> {
    const content: Exclude<SDKUserMessage["message"]["content"], string> = [];
    for (const { name, mimeType, data } of files) {
      if (mimeType === "text/plain") {
        content.push({
          type: "text",
          text:
            "[Claude Web attachment] " +
            JSON.stringify(name) +
            "\n" +
            Buffer.from(data, "base64").toString("utf8"),
        });
      } else if (mimeType === "application/pdf") {
        content.push({
          type: "document",
          title: name,
          source: { type: "base64", media_type: mimeType, data },
        });
      } else {
        content.push({ type: "image", source: { type: "base64", media_type: mimeType, data } });
      }
    }
    // The CLI checks the final text block for a command, including after file blocks.
    content.push({ type: "text", text: normalized.trim() || "请查看所附文件。" });
    yield {
      type: "user",
      session_id: sessionId,
      parent_tool_use_id: null,
      message: { role: "user", content },
    };
  }
  return input();
}
