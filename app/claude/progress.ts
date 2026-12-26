import type { ClaudeTool } from "./types";
import type { Message } from "./types";

type TaskStatus = "pending" | "in_progress" | "completed";
type Item = { id: string; subject: string; active: string; status: TaskStatus };

function label(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function state(value: unknown): TaskStatus | undefined {
  return value === "pending" || value === "in_progress" || value === "completed" ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJson(output: string): unknown {
  const value = output.trim();
  if (!value.startsWith("{") && !value.startsWith("[")) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function explicitFailure(output: string, parsed: unknown) {
  const data = record(parsed);
  if (data?.success === false || data?.ok === false) return true;
  return /^(?:error\b|failed\b|unable\b|cannot\b|invalid\b)/i.test(output.trim());
}

function createdId(output: string, parsed: unknown, fallback: string) {
  const data = record(parsed);
  const task = record(data?.task);
  const fromJson = task?.id ?? data?.taskId;
  if (typeof fromJson === "string" && fromJson.trim()) return fromJson.trim();
  if (typeof fromJson === "number") return String(fromJson);
  const match = output.match(
    /\bTask\s*#?\s*([A-Za-z0-9_-]+)\s+(?:created|added|successfully)|\b(?:created|added)\s+task\s*#?\s*([A-Za-z0-9_-]+)/i,
  );
  return match?.[1] ?? match?.[2] ?? fallback;
}

function listedTasks(output: string) {
  const parsed = parseJson(output);
  const rows = Array.isArray(parsed)
    ? parsed
    : Array.isArray(record(parsed)?.tasks)
      ? (record(parsed)!.tasks as unknown[])
      : undefined;
  if (rows) {
    return rows.flatMap((value): Item[] => {
      const row = record(value);
      if (!row) return [];
      const subject = label(row.subject ?? row.content ?? row.title);
      const status = state(row.status);
      if (!subject || !status) return [];
      return [
        {
          id: String(row.id ?? row.taskId ?? "").trim() || "listed-" + subject,
          subject,
          active: label(row.activeForm),
          status,
        },
      ];
    });
  }
  if (/\bno\s+(?:tasks?|todos?)\s+found\b|\bno\s+tasks?\b/i.test(output)) return [];
  const items: Item[] = [];
  const pattern =
    /^\s*(?:[#*\-]\s*)?(?:Task\s*#?)?([A-Za-z0-9_-]+)\s*[.)]?\s*(?:\[|\()(pending|in_progress|completed)(?:\]|\))[\s:–—-]+(.+)$/gim;
  for (const match of output.matchAll(pattern)) {
    const subject = match[3].trim();
    if (subject) items.push({ id: match[1], subject, active: "", status: match[2] as TaskStatus });
  }
  return items.length ? items : undefined;
}

function remember(list: Map<string, Item>, item: Item) {
  list.set(item.id, item);
}

function taskGet(items: Map<string, Item>, input: Record<string, unknown>, output: string) {
  const id = String(input.taskId ?? "").trim();
  if (!id) return;
  const parsed = parseJson(output);
  const root = record(parsed);
  const hasTask = root && Object.hasOwn(root, "task");
  const task = record(root?.task);
  if (hasTask && task === undefined) {
    items.delete(id);
    return;
  }
  if (task) {
    const subject = label(task.subject ?? task.content ?? task.title);
    const status = state(task.status);
    if (subject && status)
      remember(items, { id: String(task.id ?? id), subject, active: label(task.activeForm), status });
    return;
  }
  const plain = output.match(/^\s*Task\s*#?([A-Za-z0-9_-]+)\s*:\s*(.+)$/im);
  const status = output.match(/^\s*Status\s*:\s*(pending|in_progress|completed)\b/im)?.[1];
  if (plain && state(status)) {
    const itemId = plain[1] || id;
    const existing = items.get(itemId);
    remember(items, {
      id: itemId,
      subject: plain[2].trim() || existing?.subject || id,
      active: existing?.active ?? "",
      status: status as TaskStatus,
    });
  }
}

// Replay only successful tool results. A rejected update must not mark work complete.
export function taskProgress(messages: Message[]): Item[] {
  const items = new Map<string, Item>();
  let todos: Item[] = [];
  for (const { tool } of messages) {
    if (!tool || tool.status !== "done") continue;
    const { name, input, output = "" } = tool as ClaudeTool;
    if (name === "TodoWrite" && Array.isArray(input.todos)) {
      todos = input.todos.flatMap((todo, index) => {
        const row = record(todo);
        const subject = label(row?.content ?? row?.subject);
        const status = state(row?.status);
        return subject && status
          ? [{ id: "todo-" + index, subject, active: label(row?.activeForm), status }]
          : [];
      });
    }
    if (name === "TaskCreate") {
      const parsed = parseJson(output);
      if (explicitFailure(output, parsed)) continue;
      const subject = label(input.subject);
      if (!subject) continue;
      const id = createdId(output, parsed, tool.id);
      // Task IDs are scoped to one task list. Seeing an ID again means a new
      // list started, potentially at #1 in the same Claude Code session.
      if (items.has(id)) items.clear();
      remember(items, { id, subject, active: label(input.activeForm), status: "pending" });
    }
    if (name === "TaskUpdate") {
      const parsed = parseJson(output);
      if (explicitFailure(output, parsed)) continue;
      const id = String(input.taskId ?? "").trim();
      if (!id) continue;
      if (input.status === "deleted") {
        items.delete(id);
        continue;
      }
      const previous = items.get(id);
      const subject = label(input.subject) || previous?.subject;
      const status = state(input.status) ?? previous?.status ?? "pending";
      if (!subject) continue;
      remember(items, {
        id,
        subject,
        active: label(input.activeForm) || previous?.active || "",
        status,
      });
    }
    if (name === "TaskList") {
      const list = listedTasks(output);
      if (list) {
        items.clear();
        for (const item of list) remember(items, item);
      }
    }
    if (name === "TaskGet") taskGet(items, input, output);
  }
  return [...items.values(), ...todos];
}
