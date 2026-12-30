import { sliceUtf16 } from "../../../lib/utf16.mjs";
import { userContent } from "../../../lib/claude-command.mjs";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeAttachment, ClaudeTool, Message, TurnEnd } from "@/app/claude/types";
import { appendTurnEnd, assistantFailure, turnEndReason } from "../../claude/turn-end.mjs";
import { images, maxFiles, maxTotal, maxText } from "../../claude/attachment-content.mjs";

type AgentState = NonNullable<ClaudeTool["agent"]>;
type TaskStatus = AgentState["status"];
type TaskEvent = {
  subtype: "task_started" | "task_progress" | "task_notification" | "task_updated";
  task_id?: unknown;
  tool_use_id?: unknown;
  task_type?: unknown;
  subagent_type?: unknown;
  description?: unknown;
  spawn_depth?: unknown;
  is_backgrounded?: unknown;
  run_id?: unknown;
  summary?: unknown;
  status?: unknown;
  usage?: unknown;
  patch?: unknown;
  ambient?: unknown;
};
type Notification = { status?: TaskStatus; progress?: string; error?: string };
type StoredNotification = Notification & { toolId?: string };

const MAX_TOOL_OUTPUT_CHARS = 120_000;

// Only inline sources are safe to preview. Never fetch URLs from CLI transcripts.
function userFiles(content: unknown[]): ClaudeAttachment[] {
  const files: ClaudeAttachment[] = [];
  let remaining = maxTotal;
  for (const item of content) {
    if (!item || typeof item !== "object" || files.length >= maxFiles) continue;
    const block = item as {
      type?: string;
      title?: unknown;
      source?: { type?: string; media_type?: string; data?: unknown };
    };
    const source = block.source;
    if (!source || typeof source.data !== "string" || !source.data) continue;
    const mimeType = source.media_type;
    const image = block.type === "image" && source.type === "base64" && images.includes(mimeType ?? "");
    const pdf = block.type === "document" && source.type === "base64" && mimeType === "application/pdf";
    const text = block.type === "document" && source.type === "text" && mimeType === "text/plain";
    if (!image && !pdf && !text) continue;
    const bytes = Buffer.byteLength(source.data, text ? "utf8" : "base64");
    if (bytes > remaining || (text && bytes > maxText)) continue;
    remaining -= bytes;
    const name =
      typeof block.title === "string" && block.title
        ? block.title.slice(0, 255)
        : image
          ? "图片 " + (files.length + 1)
          : pdf
            ? "附件.pdf"
            : "附件.txt";
    const data = text ? Buffer.from(source.data).toString("base64") : source.data;
    files.push({ name, data, mimeType: mimeType as ClaudeAttachment["mimeType"] });
  }
  return files;
}

function outputText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content.map((part) => (part?.type === "text" ? part.text : "[非文本内容]")).join("\n");
  return "";
}

function isAgent(tool: ClaudeTool | undefined) {
  return tool?.name === "Agent" || tool?.name === "Task";
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function hasPrompt(content: unknown) {
  if (typeof content === "string") return !!content.trim();
  return Array.isArray(content) && content.some((block) =>
    block?.type === "image" || block?.type === "document" ||
    (block?.type === "text" && text(block.text)),
  );
}

function parseAgentId(output?: string) {
  return (
    output?.match(/["']?agentId["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i)?.[1] ??
    output?.match(/<task-id>\s*([A-Za-z0-9_-]+)\s*<\/task-id>/i)?.[1]
  );
}

function statusOf(value: unknown): TaskStatus | undefined {
  switch (text(value).toLowerCase()) {
    case "completed":
    case "complete":
    case "success":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "stopped":
    case "killed":
    case "cancelled":
    case "canceled":
      return "stopped";
    case "paused":
      return "paused";
    case "running":
    case "in_progress":
    case "pending":
      return "running";
    default:
      return undefined;
  }
}

function terminal(status?: TaskStatus) {
  return status === "completed" || status === "failed" || status === "stopped";
}

function toolStatus(status: TaskStatus): ClaudeTool["status"] {
  if (status === "completed") return "done";
  if (status === "failed" || status === "stopped") return "error";
  return "running";
}

function usageOf(value: unknown) {
  const usage = record(value);
  if (!usage) return {};
  const calls = typeof usage.tool_uses === "number" ? usage.tool_uses : undefined;
  const tokens = typeof usage.total_tokens === "number" ? usage.total_tokens : undefined;
  const duration = typeof usage.duration_ms === "number" ? usage.duration_ms : undefined;
  return {
    ...(calls !== undefined && { calls }),
    ...(tokens !== undefined && { tokens }),
    ...(duration !== undefined && { duration }),
  };
}

const XML_ENTITIES: Record<string, string> = { amp: "&", apos: "'", gt: ">", lt: "<", quot: '"' };
function xmlText(value: string) {
  return value.replace(/&(amp|apos|gt|lt|quot);/g, (_, key: string) => XML_ENTITIES[key]);
}

function parseNotification(body: string): { id?: string; toolId?: string } & Notification {
  const tag = (name: string) =>
    body.match(new RegExp("<" + name + ">([\\s\\S]*?)</" + name + ">"))?.[1]?.trim();
  const id = tag("task-id");
  const toolId = tag("tool-use-id") ?? tag("tool_use_id");
  const status = statusOf(tag("status"));
  const summary = xmlText(tag("summary") ?? "");
  const error = status === "failed" || status === "stopped" ? summary || undefined : undefined;
  return {
    ...(id && { id: xmlText(id) }),
    ...(toolId && { toolId: xmlText(toolId) }),
    ...(status && { status }),
    ...(summary && { progress: summary }),
    ...(error && { error }),
  };
}

// Reuse the same tool_use_id join for live SDK messages and persisted JSONL.
export class Transcript {
  readonly messages: Message[] = [];
  private readonly tools = new Map<string, Message>();
  private readonly emit?: (tool: ClaudeTool) => void;
  private readonly parents = new Map<string, string>();
  private readonly resultIds = new Map<string, string>();
  private readonly tasks = new Map<string, string>();
  private readonly pendingNotifications = new Map<string, StoredNotification>();
  private pendingTaskEvents: TaskEvent[] = [];
  private flushing = false;
  private readonly lookup?: (uuid: string, reply?: string) => TurnEnd | undefined;
  private turn?: { from: number; end: TurnEnd; id?: string; prompt?: string };
  constructor(emit?: (tool: ClaudeTool) => void, lookup?: (uuid: string, reply?: string) => TurnEnd | undefined) {
    this.emit = emit;
    this.lookup = lookup;
  }

  get lastEnd() {
    return this.turn?.end;
  }

  // Only the active SDK turn is mutable. An assistant can replace its tool
  // calls and user-side results, never a human prompt or a different turn.
  retract(ids: readonly string[]) {
    const removed = new Set(ids);
    const dropped = new Set<string>();
    let changed = false;
    for (const [id, row] of this.tools) {
      const parent = this.parents.get(id);
      if ((row.uuid && removed.has(row.uuid)) || (parent && dropped.has(parent))) {
        dropped.add(id);
        this.tools.delete(id);
        this.parents.delete(id);
        this.resultIds.delete(id);
        changed = true;
      } else if (row.tool && removed.has(this.resultIds.get(id) ?? "")) {
        this.resultIds.delete(id);
        row.tool = { id, name: row.tool.name, input: row.tool.input, status: "running" };
        changed = true;
      }
    }
    for (const [task, id] of this.tasks) if (dropped.has(id)) this.tasks.delete(task);
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const row = this.messages[i];
      if (row.role === "assistant" && row.uuid && removed.has(row.uuid)) {
        this.messages.splice(i, 1);
        changed = true;
      }
    }
    if (changed) this.turn = undefined;
    return changed;
  }

  private finishTurn() {
    if (!this.turn) return;
    const { from, end } = this.turn;
    appendTurnEnd(this.messages, end, from);
    this.turn = undefined;
  }

  private findAgent(taskId: string, toolId?: string) {
    if (toolId) {
      const named = this.tools.get(toolId)?.tool;
      if (isAgent(named)) return named;
    }
    return [...this.tools.values()]
      .map((entry) => entry.tool)
      .find(
        (tool) =>
          !!tool && isAgent(tool) && (tool.agent?.id === taskId || parseAgentId(tool.output) === taskId),
      );
  }

  private notifyAgent(event: StoredNotification, taskId: string) {
    const tool = this.findAgent(taskId, event.toolId);
    if (!tool) {
      this.pendingNotifications.set(taskId, event);
      return;
    }
    if (event.status) {
      const previous = tool.agent ?? { id: taskId, status: "running" as const };
      const status = event.status;
      // The SDK can emit the structured event before echoing its XML envelope.
      if (
        tool.agent?.id === taskId &&
        previous.status === status &&
        (!event.progress || previous.progress === event.progress) &&
        (!event.error || previous.error === event.error)
      )
        return;
      this.update({
        ...tool,
        status: toolStatus(status),
        agent: {
          ...previous,
          id: taskId,
          status,
          ...(event.progress && { progress: event.progress }),
          ...(status === "failed" || status === "stopped"
            ? { error: event.error ?? previous.error }
            : { error: undefined }),
        },
      });
    }
  }

  private applyTaskEvent(event: TaskEvent, toolUseId: string): boolean {
    const tool = this.tools.get(toolUseId)?.tool;
    if (!tool || !isAgent(tool)) return false;
    const taskId = text(event.task_id) || tool.agent?.id || toolUseId;
    const previous: AgentState = tool.agent ?? {
      id: taskId,
      status: "running",
      ...(typeof tool.input.description === "string" && { progress: tool.input.description }),
    };
    const incomingRun = text(event.run_id) || undefined;
    if (previous.runId && incomingRun && incomingRun < previous.runId) return true;
    const newerRun = !!incomingRun && !!previous.runId && incomingRun !== previous.runId;
    if (terminal(previous.status) && !newerRun && event.subtype !== "task_notification") return true;
    const next: AgentState = {
      ...previous,
      id: taskId,
      ...(incomingRun && { runId: incomingRun }),
    };
    const usage = usageOf(event.usage);
    Object.assign(next, usage);
    if (typeof event.subagent_type === "string" && event.subagent_type) next.type = event.subagent_type;
    if (typeof event.spawn_depth === "number") next.depth = event.spawn_depth;
    if (typeof event.is_backgrounded === "boolean") next.background = event.is_backgrounded;
    if (typeof event.description === "string" && event.description) {
      next.progress = event.description;
    }
    if (event.subtype === "task_started") {
      if (!terminal(next.status) || newerRun) next.status = "running";
    } else if (event.subtype === "task_progress") {
      if (!terminal(next.status) || newerRun) next.status = "running";
      const summary = text(event.summary);
      const lastTool = text((event as { last_tool_name?: unknown }).last_tool_name);
      if (summary) next.progress = summary;
      else if (lastTool) next.progress = "正在调用 " + lastTool;
      if (lastTool) next.lastTool = lastTool;
      delete next.error;
    } else if (event.subtype === "task_updated") {
      const patch = record(event.patch);
      if (patch) {
        const status = statusOf(patch.status);
        if (status) next.status = status;
        if (typeof patch.is_backgrounded === "boolean") next.background = patch.is_backgrounded;
        if (typeof patch.description === "string" && patch.description.trim() && !next.progress)
          next.progress = patch.description.trim();
        if (typeof patch.error === "string" && patch.error) next.error = patch.error;
      }
    } else if (event.subtype === "task_notification") {
      const status = statusOf(event.status) ?? "stopped";
      next.status = status;
      const summary = text(event.summary);
      if (summary) next.progress = summary;
      if (status === "failed" || status === "stopped") next.error = summary || undefined;
      else delete next.error;
    }
    this.update({ ...tool, status: toolStatus(next.status), agent: next });
    return true;
  }

  private handleTaskEvent(event: TaskEvent) {
    if (event.ambient === true) return true;
    const taskId = text(event.task_id);
    const explicitTool = text(event.tool_use_id);
    if (taskId && explicitTool) this.tasks.set(taskId, explicitTool);
    const toolId = explicitTool || (taskId && this.tasks.get(taskId)) || "";
    if (toolId && this.applyTaskEvent(event, toolId)) return true;
    if (taskId && this.findAgent(taskId)) {
      const named = this.findAgent(taskId)!;
      if (this.applyTaskEvent(event, named.id)) return true;
    }
    this.pendingTaskEvents.push(event);
    if (this.pendingTaskEvents.length > 128) this.pendingTaskEvents.shift();
    return true;
  }

  private flushPendingTasks(tool: ClaudeTool) {
    if (this.flushing || !isAgent(tool)) return;
    this.flushing = true;
    try {
      const queued = this.pendingTaskEvents;
      this.pendingTaskEvents = [];
      for (const event of queued) {
        const explicit = text(event.tool_use_id);
        const taskId = text(event.task_id);
        if (explicit && explicit !== tool.id) {
          this.pendingTaskEvents.push(event);
          continue;
        }
        if (!explicit && taskId && this.tasks.get(taskId) !== tool.id) {
          this.pendingTaskEvents.push(event);
          continue;
        }
        if (!this.applyTaskEvent(event, tool.id)) this.pendingTaskEvents.push(event);
      }
      if (this.pendingTaskEvents.length > 128) this.pendingTaskEvents = this.pendingTaskEvents.slice(-128);
    } finally {
      this.flushing = false;
    }
  }

  handleSubagent(m: SDKMessage): boolean {
    if (
      m.type === "system" &&
      (m.subtype === "task_started" ||
        m.subtype === "task_progress" ||
        m.subtype === "task_notification" ||
        m.subtype === "task_updated")
    ) {
      return this.handleTaskEvent(m as unknown as TaskEvent);
    }
    if ("parent_tool_use_id" in m && m.parent_tool_use_id) {
      if (m.type === "assistant" || m.type === "user") {
        const content = m.message.content;
        const singleResult =
          m.type === "user" &&
          Array.isArray(content) &&
          content.filter((block) => block?.type === "tool_result").length === 1;
        this.accept(
          m.type,
          m.message,
          m.uuid,
          m.parent_tool_use_id,
          singleResult && "tool_use_result" in m ? m.tool_use_result : undefined,
        );
      }
      return true;
    }
    return false;
  }

  async restoreSubagents(session: string, cwd: string) {
    if (!this.messages.some((m) => isAgent(m.tool))) return;
    const { listSubagents, getSubagentMessages } = await import("@anthropic-ai/claude-agent-sdk");
    const ids = await listSubagents(session, { dir: cwd }).catch(() => []);
    const pending = new Map<string, Awaited<ReturnType<typeof getSubagentMessages>>>();
    for (const id of ids) {
      const rows = await getSubagentMessages(session, id, { dir: cwd }).catch(() => []);
      if (rows.length) pending.set(id, rows);
    }
    // Children may precede their parents in listSubagents. Never infer ownership by position.
    for (let depth = 0; depth < 12 && pending.size; depth++) {
      const before = pending.size;
      for (const [id, rows] of pending) {
        const parent =
          rows.find((row) => row.parent_tool_use_id)?.parent_tool_use_id ??
          [...this.tools.values()].find(
            (m) =>
              !!m.tool && isAgent(m.tool) && (m.tool.agent?.id === id || parseAgentId(m.tool.output) === id),
          )?.tool?.id;
        const parentTool = parent ? this.tools.get(parent)?.tool : undefined;
        if (!parent || !parentTool || !isAgent(parentTool)) continue;
        pending.delete(id);
        if (parentTool.agent && parentTool.agent.id !== id)
          this.update({ ...parentTool, agent: { ...parentTool.agent, id } });
        for (const row of rows) this.accept(row.type, row.message, row.uuid, parent, undefined);
      }
      if (pending.size === before) break;
    }
  }

  update = (tool: ClaudeTool, uuid?: string) => {
    let entry = this.tools.get(tool.id);
    const created = !entry;
    if (!entry) {
      entry = { role: "assistant", text: "", tool, ...(uuid && { uuid }) };
      if (!this.parents.has(tool.id)) this.messages.push(entry);
      this.tools.set(tool.id, entry);
    }
    if (uuid) entry.uuid = uuid;
    entry.tool = { ...entry.tool, ...tool };
    const parent = this.tools.get(this.parents.get(tool.id) ?? "")?.tool;
    if (!parent) {
      this.emit?.(entry.tool);
      if (created) this.flushPendingTasks(entry.tool);
      return;
    }
    const children = [...(parent.children ?? [])];
    const i = children.findIndex((t) => t.id === tool.id);
    children[i < 0 ? children.length : i] = entry.tool;
    this.update({ ...parent, children });
  };

  private toolResult(tool: ClaudeTool, output: string, isError: boolean, structuredResult: unknown) {
    const denied =
      tool.status === "denied" ||
      (isError && /Web approval denied|user (?:denied|rejected|doesn't want)/i.test(output));
    if (denied) return { ...tool, output, status: "denied" as const };
    if (!isAgent(tool)) {
      return {
        ...tool,
        output,
        status:
          isError || tool.agent?.status === "failed" || tool.agent?.status === "stopped"
            ? ("error" as const)
            : ("done" as const),
      };
    }
    const structured = record(structuredResult);
    const agentId = text(structured?.agentId) || parseAgentId(output) || tool.agent?.id || tool.id;
    const previous: AgentState = tool.agent ?? { id: agentId, status: "running" as const };
    const asyncLaunch =
      structured?.isAsync === true ||
      structured?.status === "async_launched" ||
      /Async agent launched|agent is working in the background/i.test(output);
    const description = text(structured?.description);
    let status: TaskStatus = previous.status;
    let error = previous.error;
    if (isError) {
      status = "failed";
      error = sliceUtf16(output.trim(), 0, 500) || "子代理调用失败";
    } else if (!terminal(previous.status)) {
      status = asyncLaunch ? "running" : "completed";
    }
    let agent: AgentState = {
      ...previous,
      id: agentId,
      status,
      ...(description && !previous.progress && { progress: description }),
      ...(error && { error }),
    };
    const pending = this.pendingNotifications.get(agentId);
    if (pending) {
      this.pendingNotifications.delete(agentId);
      if (pending.status) {
        agent = {
          ...agent,
          status: pending.status,
          ...(pending.progress && { progress: pending.progress }),
          ...(pending.error && { error: pending.error }),
        };
      }
    }
    if (!error) delete agent.error;
    return { ...tool, output, status: toolStatus(agent.status), agent };
  }

  accept(role: string, message: unknown, uuid?: string, parent?: string | null, structuredResult?: unknown) {
    if (role !== "assistant" && role !== "user") return;
    const identity = uuid ? { uuid } : {};
    if (parent && !isAgent(this.tools.get(parent)?.tool)) return;
    const original = (message as { content?: unknown })?.content;
    const raw =
      !parent && role === "user"
        ? userContent(message as { content?: unknown }, (body) => {
            const item = parseNotification(body);
            if (item.id) this.notifyAgent(item, item.id);
          })
        : original;
    if (!parent) {
      const fields = record(message) ?? {};
      const confirmed = uuid && this.lookup ? this.lookup(uuid) : undefined;
      // A tool_result, subagent or hidden task update is not a new prompt.
      if (role === "user" && !fields.taskProtocol && hasPrompt(raw)) {
        this.finishTurn();
        if (confirmed) this.turn = { from: this.messages.length, end: confirmed, prompt: uuid };
      } else if (role === "assistant" && fields.commandOutput) {
        this.finishTurn();
      } else if (role === "assistant") {
        // Several blocks can share the same message.id. Only the last model
        // call in the turn decides the outcome, even after a failed attempt.
        const id = text(fields.id);
        const previous = this.turn;
        const fallback = previous?.prompt && uuid
          ? this.lookup?.(previous.prompt, uuid)
          : id && previous?.id === id ? previous.end : undefined;
        this.turn = {
          from: previous?.from ?? this.messages.length,
          id,
          end: confirmed ?? turnEndReason(fields, fallback),
        };
        if (assistantFailure(fields)) return;
      }
    }
    const pushText = (value: string) => {
      const meta = message as Message;
      if (value)
        this.messages.push({
          role,
          text: value,
          ...identity,
          ...(role === "assistant" && meta.commandOutput
            ? {
                commandOutput: true as const,
                ...(meta.commandName && { commandName: meta.commandName }),
                ...(meta.commandError && { commandError: true as const }),
              }
            : {}),
        });
    };
    if (!parent && typeof raw === "string" && raw) pushText(raw);
    if (!Array.isArray(raw) || !raw.length) return;
    let content = raw;
    if (role === "user" && content.length > 1) {
      content = content.map((b, i, blocks) => {
        if (
          i === blocks.length - 1 ||
          b?.type !== "text" ||
          typeof b.text !== "string" ||
          !b.text.startsWith("[Claude Web attachment] ")
        )
          return b;
        const end = b.text.indexOf("\n");
        if (end < 0) return b;
        try {
          const title = JSON.parse(b.text.slice("[Claude Web attachment] ".length, end));
          if (typeof title === "string")
            return {
              type: "document",
              title,
              source: { type: "text", media_type: "text/plain", data: b.text.slice(end + 1) },
            };
        } catch {}
        return b;
      });
    }

    const fileBlocks =
      role === "user" ? content.filter((b) => b?.type === "image" || b?.type === "document").length : 0;
    if (!parent && fileBlocks) {
      const attachments = userFiles(content);
      const text = content
        .filter((b) => b?.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
      this.messages.push({
        role,
        text: text || (attachments.length ? "附件" : "[未载入的附件]"),
        attachments,
        ...(attachments.length < fileBlocks && { attachmentsUnavailable: true }),
        ...identity,
      });
    }
    for (const block of content) {
      if (!parent && !fileBlocks && block?.type === "text" && typeof block.text === "string" && block.text) {
        pushText(block.text);
      } else if (block?.type === "tool_use" && typeof block.id === "string" && !this.tools.has(block.id)) {
        if (parent) this.parents.set(block.id, parent);
        this.update(
          {
            id: block.id,
            name: block.name,
            input: block.input ?? {},
            status: "running",
          },
          uuid,
        );
      } else if (block?.type === "tool_result") {
        const id = block.tool_use_id;
        const tool = this.tools.get(id)?.tool;
        if (!tool || (parent ?? undefined) !== this.parents.get(id)) continue;
        if (this.emit && uuid) this.resultIds.set(id, uuid);
        const rawOutput = outputText(block.content);
        const output = rawOutput.length > MAX_TOOL_OUTPUT_CHARS
          ? sliceUtf16(rawOutput, 0, MAX_TOOL_OUTPUT_CHARS) + "\n… 输出已截断"
          : rawOutput;
        this.update(this.toolResult(tool, output, block.is_error === true, structuredResult));
      }
    }
  }

  finish({ awaitNotifications = false } = {}) {
    this.finishTurn();
    for (const { tool } of this.tools.values()) {
      // The SDK can report a completed background agent after the main
      // result. Its launch output already arrived, so wait for that notice.
      if (awaitNotifications && tool?.agent?.status === "running" && tool.output !== undefined) continue;
      if (tool && (tool.status === "running" || tool.status === "pending"))
        this.update({
          ...tool,
          status: "error",
          output: tool.output ?? "未收到工具结果，任务可能已中断。",
          ...(tool.agent &&
            !terminal(tool.agent.status) && { agent: { ...tool.agent, status: "stopped" as const, inferred: true } }),
        });
    }
    return this.messages;
  }
}
