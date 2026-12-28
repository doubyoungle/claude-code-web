import type {
  SDKInformationalMessage,
  SDKLocalCommandOutputMessage,
  SDKResultSuccess,
} from "@anthropic-ai/claude-agent-sdk";
import { commandEvents } from "../../../../lib/claude-command.mjs";

type Banner = SDKInformationalMessage | SDKLocalCommandOutputMessage;

/** Per turn. The SDK may replay a banner or repeat its UUID on the final
 * result. Neither matching text nor tool_use_id proves two events identical. */
export function turnOutput(prompt: string) {
  const seen = new Set<string>();
  const command = prompt.trim().match(/^\/([^\s]+)/)?.[1];
  function first(message: Pick<SDKResultSuccess, "session_id" | "uuid">) {
    if (!message.uuid) return true;
    const key = message.session_id + ":" + message.uuid;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }
  return {
    banner(message: Banner) {
      if (message.subtype === "informational" && message.level === "info") return [];
      if (!message.content.trim() || !first(message)) return [];
      return message.subtype === "local_command_output"
        ? commandEvents(message.content, command)
        : commandEvents(message.content, undefined, message.level === "warning");
    },
    firstResult: first,
  };
}
