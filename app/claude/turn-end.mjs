/** @typedef {import("./types").TurnEnd} TurnEnd */

/** Only explicit SDK signals count. Usage totals and arbitrary error text
 * cannot distinguish a generation limit from an exhausted context window.
 * @param {unknown} code
 * @returns {TurnEnd | undefined}
 */
function limit(code) {
  switch (code) {
    case "max_tokens":
    case "max_output_tokens":
      return "output_limit";
    case "model_context_window_exceeded":
    case "context_length_exceeded":
    case "prompt_too_long":
      return "context_limit";
  }
}

/** @param {{error?:unknown, isApiErrorMessage?:unknown, model?:unknown, stop_reason?:unknown}} message
 * @returns {TurnEnd | undefined}
 */
export function assistantFailure(message) {
  if (message.error || message.isApiErrorMessage === true)
    return limit(message.error) ?? limit(message.stop_reason) ?? "error";
  // The SDK may have discarded the enclosing CLI error record.
  if (message.model === "<synthetic>") return limit(message.stop_reason) ?? "unknown";
}

/** Also accepts the last assistant message when a CLI transcript has no
 * result. Never forward an SDK error string, structured payload or stack.
 * @param {{stop_reason?: unknown, terminal_reason?: unknown, aborted?: unknown,
 *          is_error?:unknown, subtype?:unknown, error?:unknown, isApiErrorMessage?:unknown, model?:unknown}} message
 * @param {TurnEnd} [fallback]
 * @returns {TurnEnd}
 */
export function turnEndReason(message, fallback = "unknown") {
  const stop = message.stop_reason;
  const terminal = message.terminal_reason;
  const bound = limit(stop) ?? limit(terminal);
  if (bound) return bound;
  if (terminal === "aborted_streaming" || terminal === "aborted_tools" ||
      stop === "aborted" || stop === "cancelled" || stop === "canceled") return "stopped";
  const failure = assistantFailure(message);
  if (failure) return failure;
  if (message.is_error || (message.subtype && message.subtype !== "success") ||
      terminal === "api_error" || terminal === "model_error" || stop === "error") {
    return fallback === "output_limit" || fallback === "context_limit" ? fallback : "error";
  }
  if (stop === "end_turn" || stop === "stop_sequence") return "completed";
  // An assistant block flagged aborted can also mean a broken stream.
  if (message.aborted) return "unknown";
  if (stop) return "unknown"; // tool_use, pause_turn and future provider codes
  if (fallback !== "unknown") return fallback;
  return terminal === "completed" ? "completed" : "unknown";
}

/** @param {TurnEnd} end @param {boolean} visible */
export function turnNotice(end, visible) {
  switch (end) {
    case "output_limit": return "已达到本次回复的输出上限，内容可能不完整。";
    case "context_limit": return "上下文窗口已满。可手动执行 /compact 或新建会话。";
    case "stopped": return "本轮已停止。";
    case "permission_denied": return "部分工具未获授权，未执行。";
    case "error": return "Claude Code 请求失败，请检查认证、模型和网络。";
    case "completed": return visible ? "" : "本轮已结束，没有可显示的回复。";
    default: return visible ? "" : "本轮没有可显示的回复，结束原因未知。";
  }
}

/** A status is separate from model text, Markdown, native UUIDs and
 * collapsible tool groups. Emit it only at a confirmed turn boundary.
 * @param {import("./types").Message[]} rows
 * @param {TurnEnd} end
 * @param {number} [from]
 */
export function appendTurnEnd(rows, end, from = 0) {
  let visible = false;
  for (let i = from; i < rows.length; i++) {
    const row = rows[i];
    if (row.role === "assistant" && (row.tool || row.text.trim())) {
      visible = true;
      break;
    }
  }
  const text = turnNotice(end, visible);
  if (text) rows.push({ role: "status", text, turnEnd: end });
}
