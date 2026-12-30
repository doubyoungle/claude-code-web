import type { SDKAssistantMessage, SDKPartialAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import { assistantFailure } from "../../claude/turn-end.mjs";

function apiError(frame: SDKAssistantMessage | SDKPartialAssistantMessage) {
  return ("isApiErrorMessage" in frame && frame.isApiErrorMessage === true) ||
    ("error" in frame && !!frame.error);
}

// SDK streams deltas by block index and can also emit either a completed
// single block or the entire response. A tool start does not invalidate
// earlier text. Never deduplicate unrelated messages by matching prose.
export function replyText(prompt: string, emit: (delta: string) => void) {
  const sent = new Map<number, string>();
  let id: string | undefined, index = 0, blocked = false;
  let afterTool = false;
  let lastText = "";
  // A slash prefix can also be a file path or a model-backed skill.
  // Hold only non-streamed text until the CLI identifies a local command.
  const pending = new Map<string, string>();
  let mayBeCommand = /^\s*\//.test(prompt);
  function flush(local = false) {
    if (!local) for (const value of pending.values()) emit(value);
    pending.clear();
    mayBeCommand = false;
  }

  function begin(messageId: string) {
    id = messageId;
    sent.clear();
    index = 0;
    blocked = false;
  }

  return {
    flush,
    // The replacement snapshot contains completed blocks, not speculative
    // stream prefixes. Replay the replacing block in full when it arrives.
    retract(ids: readonly string[]) {
      for (const uuid of ids) pending.delete(uuid);
      sent.clear();
      afterTool = false;
      lastText = "";
    },
    pending(uuid: string) { return pending.has(uuid); },
    needsResult(result: string) {
      return afterTool && !!result && result !== lastText;
    },
    stream(frame: SDKPartialAssistantMessage) {
      const event = frame.event;
      if (event.type === "message_start") {
        begin(event.message.id);
        blocked = !!assistantFailure(event.message);
      }
      if (apiError(frame)) blocked = true;
      if (event.type === "content_block_start") index = event.index;
      if (blocked || event.type !== "content_block_delta" || event.delta.type !== "text_delta") return;
      index = event.index ?? index;
      const value = event.delta.text;
      sent.set(index, (sent.get(index) ?? "") + value);
      if (value) {
        afterTool = false;
        flush();
        emit(value);
      }
    },
    assistant(frame: SDKAssistantMessage, commandOutput: boolean) {
      if (id && frame.message.id && id !== frame.message.id) begin(frame.message.id);
      id ??= frame.message.id;
      const message = {
        ...frame.message,
        ...(frame.error && { error: frame.error }),
        ...(frame.aborted && { aborted: true }),
        ...((blocked || apiError(frame)) && { isApiErrorMessage: true }),
      };
      if (commandOutput || assistantFailure(message) || !Array.isArray(message.content)) return message;
      const hasTool = message.content.some((block) => block.type === "tool_use");
      if (hasTool) flush();
      message.content.forEach((block, i) => {
        if (block.type !== "text" || !block.text) return;
        lastText = block.text;
        afterTool = false;
        const slot = message.content.length === 1 ? index : i;
        const prefix = sent.get(slot) ?? "";
        sent.delete(slot);
        const suffix = block.text.startsWith(prefix) ? block.text.slice(prefix.length) : block.text;
        if (!suffix || prefix.startsWith(block.text)) return;
        if (mayBeCommand) pending.set(frame.uuid, (pending.get(frame.uuid) ?? "") + suffix);
        else emit(suffix);
      });
      if (hasTool || message.stop_reason === "tool_use") afterTool = true;
      return message;
    },
    get blocked() { return blocked; },
  };
}
