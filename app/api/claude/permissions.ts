import type { Mode } from "../../claude/permission-mode";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CanUseTool, HookCallback, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeApproval, ClaudeTool } from "@/app/claude/types";

type Decision = { allow: boolean; answers?: Record<string, string> };
type Handler = (decision: Decision) => boolean;
type Registry = { pending: Map<string, Handler>; active: Set<string> };
// Next bundles the stream and decision endpoints separately. Only opaque,
// single-use capabilities are shared between them, never a blanket grant.
const host = globalThis as typeof globalThis & { claudeWebRegistry?: Registry };
export const registry: Registry = (host.claudeWebRegistry ??= {
  pending: new Map(),
  active: new Set(),
});

export function createPermissions(
  cwd: string,
  signal: AbortSignal,
  send: (event: { approval: ClaudeApproval | null }) => void,
  update: (tool: ClaudeTool) => void,
  mode: Mode = "strict",
) {
  const grants = new Map<string, ClaudeTool>();
  const queue = new Map<string, () => void>();
  const lifetime = new AbortController();
  // A stop may arrive after the user responds but before the SDK receives the grant.
  const stopped = (sdkSignal: AbortSignal) => signal.aborted || sdkSignal.aborted || lifetime.signal.aborted;
  function ask(tool: ClaudeTool, sdkSignal: AbortSignal): Promise<Decision> {
    const stop = AbortSignal.any([signal, sdkSignal, lifetime.signal]);
    if (stop.aborted) return Promise.resolve({ allow: false });
    return new Promise((resolve) => {
      const requestId = randomUUID();
      const request = {
        requestId,
        cwd,
        tool: { ...tool, status: "pending" as const },
      };
      function cancel() {
        finish({ allow: false });
      }
      function finish(decision: Decision) {
        const visible = registry.pending.delete(requestId);
        if (!queue.delete(requestId)) return;
        clearTimeout(timer);
        stop.removeEventListener("abort", cancel);
        if (!signal.aborted && !lifetime.signal.aborted) {
          update({ ...tool, status: decision.allow ? "running" : "denied" });
          if (visible) send({ approval: null });
        }
        resolve(decision);
        if (visible) queue.values().next().value?.();
      }
      function show() {
        if (stop.aborted) return cancel();
        registry.pending.set(requestId, (decision) => {
          if (decision.allow && tool.name === "AskUserQuestion") {
            const questions = tool.input.questions;
            if (
              !Array.isArray(questions) ||
              !questions.every(
                (q) =>
                  typeof decision.answers?.[q.question] === "string" && decision.answers[q.question].trim(),
              )
            )
              return false;
          }
          finish(decision);
          return true;
        });
        send({ approval: request });
      }
      stop.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(cancel, 5 * 60 * 1000);
      queue.set(requestId, show);
      update(request.tool);
      if (queue.size === 1) show();
    });
  }
  const preflight: HookCallback = async (event, _id, options) => {
    if (event.hook_event_name !== "PreToolUse") return {};
    const isMcpTool = event.tool_name.startsWith("mcp__");
    // dontAsk means never prompt: unresolved MCP calls are denied by canUseTool
    // (or by the CLI's own rules), so do not open a web approval for them.
    if (isMcpTool && mode === "dontAsk") return {};
    if (!isMcpTool && (mode !== "strict" || !["Bash", "Write", "Edit", "NotebookEdit"].includes(event.tool_name)))
      return {};
    const tool: ClaudeTool = {
      id: event.tool_use_id,
      name: event.tool_name,
      input: event.tool_input as Record<string, unknown>,
      status: "running",
    };
    const decision = await ask(tool, options.signal);
    if (!decision.allow || stopped(options.signal))
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "Web approval denied or expired",
        },
      };
    grants.set(tool.id, tool);
    // Passing through preserves native CLI policy, including explicit denies.
    return {};
  };
  const canUseTool: CanUseTool = async (name, input, options): Promise<PermissionResult> => {
    const id = options.toolUseID;
    const prior = grants.get(id);
    grants.delete(id);
    if (prior?.name === name && !stopped(options.signal) && isDeepStrictEqual(prior.input, input))
      return { behavior: "allow" };
    if (mode === "dontAsk" && name !== "AskUserQuestion")
      return { behavior: "deny", message: "Permission not pre-approved" };
    const decision = await ask({ id, name, input, status: "running" }, options.signal);
    if (!decision.allow || stopped(options.signal))
      return { behavior: "deny", message: "Web approval denied or expired" };
    if (name === "AskUserQuestion")
      return {
        behavior: "allow",
        updatedInput: { ...input, answers: decision.answers },
      };
    return { behavior: "allow" };
  };
  return {
    canUseTool,
    hooks: {
      PreToolUse: [
        {
          matcher: mode !== "strict" ? "^mcp__.*$" : "^(Bash|Write|Edit|NotebookEdit|mcp__.*)$",
          hooks: [preflight],
          timeout: 310,
          onFailure: "block" as const,
        },
      ],
    },
    close: () => lifetime.abort(),
  };
}
