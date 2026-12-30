import { commandMarkdown } from "@/app/claude/command-format.mjs";
import { commandHistory } from "@/lib/claude-history";
import { userContent, sessionTitle } from "@/lib/claude-command.mjs";
import { searchIndex } from "@/lib/claude-index";
import { isAbsolute } from "node:path";
import {
  deleteSession,
  forkSession,
  getSessionMessages,
  renameSession,
  type SDKSessionInfo,
  type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { allowed } from "../access";
import { cliBusy } from "../cli-busy";
import { registry } from "../permissions";
import { currentJob, dismiss } from "../tasks/store";
import { sessionIdPattern } from "../watch/observer";
import { contentDisposition } from "@/lib/content-disposition";
import { removeClaudeUiState } from "@/lib/claude-ui-state";
import { ambiguousSessionMessage, resolveClaudeSession } from "@/lib/claude-session-location";
import { cwdAccessRefusal } from "@/lib/file-access";

export const runtime = "nodejs";

function failure(error: string, status = 400) {
  return Response.json({ error }, { status });
}

function fenced(value: unknown) {
  const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
  const fence = "`".repeat((text.match(/`{3,}/g) ?? []).reduce((max, m) => Math.max(max, m.length + 1), 3));
  return [fence, text, fence].join("\n");
}

function markdown(info: SDKSessionInfo, messages: SessionMessage[]) {
  const lines = [
    "# " + (sessionTitle(info.summary, info.customTitle) || "Claude Code").replace(/[\r\n]+/g, " "),
    "会话 ID  " + info.sessionId,
  ];
  for (const { type, message } of messages) {
    const content =
      type === "user"
        ? userContent(message as { content?: unknown })
        : (message as { content?: unknown })?.content;
    const parts: string[] = [];
    const speaker = type;
    const meta = message as {
      commandOutput?: boolean;
      commandName?: string;
      commandError?: boolean;
    };
    const addText = (value: string) => {
      if (value)
        parts.push(
          meta.commandOutput && !commandMarkdown(meta.commandName, meta.commandError) ? fenced(value) : value,
        );
    };
    if (typeof content === "string") addText(content);
    if (Array.isArray(content))
      for (const part of content) {
        if (part?.type === "text") addText(part.text);
        if (part?.type === "tool_use") parts.push("### 工具 · " + part.name, fenced(part.input));
        if (part?.type === "tool_result")
          parts.push(part.is_error ? "### 工具错误" : "### 工具结果", fenced(part.content));
        if (part?.type === "image") {
          const source = part.source;
          if (
            source?.type === "base64" &&
            /^image\/(png|jpeg|webp|gif)$/.test(source.media_type) &&
            /^[a-zA-Z0-9+/=]+$/.test(source.data)
          ) {
            parts.push("![图片](data:" + source.media_type + ";base64," + source.data + ")");
          } else parts.push("[图片，完整记录见 JSON]");
        }
        if (part?.type === "document") parts.push("[文档，完整记录见 JSON]");
      }
    if (parts.length)
      lines.push(
        speaker === "assistant" ? "## Claude" : speaker === "user" ? "## 用户" : "## 系统",
        ...parts,
      );
  }
  return lines.join("\n\n") + "\n";
}

async function exportSession(info: SDKSessionInfo, format: "markdown" | "json") {
  const messages = await commandHistory(info.sessionId, info.cwd!, format === "json");
  const json = format === "json";
  const name = "claude-" + info.sessionId + (json ? ".json" : ".md");
  return new Response(
    json ? JSON.stringify({ session: info, messages }, null, 2) : markdown(info, messages),
    {
      headers: {
        "Content-Type": (json ? "application/json" : "text/markdown") + "; charset=utf-8",
        "Content-Disposition": contentDisposition("attachment", name, name),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    },
  );
}

export async function POST(request: Request) {
  if (!allowed(request)) return failure("仅限本机工作区", 403);
  const body = await request.json().catch(() => null);
  const { action, id, cwd, format, title, confirmId, messageId, before } = body ?? {};
  if (action === "fork" && (messageId !== undefined || before !== undefined)) {
    if (
      typeof messageId !== "string" ||
      !sessionIdPattern.test(messageId) ||
      (before !== undefined && typeof before !== "boolean")
    )
      return failure("无效的分支位置");
  }
  if (typeof id !== "string" || !sessionIdPattern.test(id) || typeof cwd !== "string" || !isAbsolute(cwd))
    return failure("无效的会话或项目");
  if (!["rename", "delete", "fork", "export"].includes(action)) return failure("不支持的会话操作");
  if (action === "delete" && confirmId !== id) return failure("需要确认删除此会话");
  if (action === "export" && format !== "json" && format !== "markdown") return failure("不支持的导出格式");
  if (action === "rename" || (action === "fork" && title !== undefined)) {
    if (typeof title !== "string" || !title.trim() || title.trim().length > 200 || /[\r\n]/.test(title))
      return failure("请输入 1 至 200 个字符的单行名称");
  }
  const mutate = action !== "export";
  if (mutate && (registry.active.has(id) || currentJob(id)))
    return failure("会话正在运行或处理中，请稍后重试", 409);
  // Reserve before the first await so a second operation cannot start between lookup and mutation.
  if (mutate) registry.active.add(id);
  try {
    const location = await resolveClaudeSession(id, cwd);
    if (!location)
      return failure("找不到该项目的会话", 404);
    const { info, ambiguous } = location;
    if (ambiguous) {
      if (mutate) return failure(ambiguousSessionMessage, 409);
      const denied = await cwdAccessRefusal(location.cwd);
      if (denied) return denied;
    }
    const options = { dir: location.cwd };
    if (action === "export") return await exportSession(info, format);
    // The Web reservation does not cover a separate CLI writing the same transcript.
    if (await cliBusy(id)) return failure("CLI 正在处理此会话，请稍后重试", 409);
    if (action === "fork") {
      let upToMessageId: string | undefined;
      if (messageId) {
        const history = await getSessionMessages(id, options);
        const index = history.findIndex((m) => m.uuid === messageId);
        if (index < 0) return failure("找不到这条消息，请刷新会话", 404);
        if (before && history[index].type !== "user") return failure("只能从用户消息重新发送");
        // No earlier context exists for a replacement of the very first turn.
        if (before && index === 0) return Response.json({ id: null });
        upToMessageId = history[before ? index - 1 : index].uuid;
        if (await cliBusy(id)) return failure("CLI 正在处理此会话，请稍后重试", 409);
      }
      const result = await forkSession(id, { ...options, title: title?.trim(), upToMessageId });
      return Response.json({ id: result.sessionId });
    }
    if (action === "rename") await renameSession(id, title.trim(), options);
    else {
      await deleteSession(id, options);
      await searchIndex().remove(id);
      dismiss(id);
      // Deletion has already succeeded. A stale pin must not invite a retry.
      await removeClaudeUiState(id).catch(() => {
        console.warn("会话已删除，但未能清理本机侧栏状态");
      });
    }
    return Response.json({ id });
  } catch {
    return failure("会话操作失败，请刷新后检查本机会话及目录权限", 500);
  } finally {
    if (mutate) registry.active.delete(id);
  }
}
