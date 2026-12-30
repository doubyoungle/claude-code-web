import type { TaskEvent, TaskSnapshot, TaskUpdate } from "./task-types";
import type { ClaudeTool, Message } from "./types";

// A result and the disappearance of its live task may share a render. Keep
// just the transient warnings and final agent states for this selected run.
export function finalDetails(live: TaskSnapshot) {
  const agents = new Map<string, NonNullable<ClaudeTool["agent"]>>();
  const warnings: Message[] = [];
  for (const row of live.turn) {
    if (row.commandOutput && row.commandError && !row.commandName) warnings.push(row);
    const agent = row.tool?.agent;
    if (row.tool && agent && !agent.inferred && agent.status !== "running" && agent.status !== "paused")
      agents.set(row.tool.id, agent);
  }
  return { id: live.id, runId: live.runId, agents, warnings };
}

export function reconcileAgents(rows: Message[], details?: ReturnType<typeof finalDetails>) {
  if (!details?.agents.size) return rows;
  return rows.map((row): Message => {
    const tool = row.tool;
    if (!tool?.agent?.inferred) return row;
    const agent = details.agents.get(tool.id);
    if (!agent || agent.id !== tool.agent.id) return row;
    return { ...row, tool: { ...tool, agent, status: agent.status === "completed" ? "done" : "error" } };
  });
}

type Patch = { runId: string; changes: [number, Message][]; append?: [number, string] };
type Wire = TaskUpdate & { patch?: Patch };

function onlyTextGrew(old: Message, next: Message) {
  if (old.tool || next.tool || next.text.length <= old.text.length || !next.text.startsWith(old.text)) return false;
  const fields = Object.keys(old) as (keyof Message)[];
  return fields.length === Object.keys(next).length &&
    fields.every((key) => key === "text" || (Object.hasOwn(next, key) && next[key] === old[key]));
}

// Per connection. A reconnect always starts with a complete snapshot.
export function taskEncoder() {
  let run: string | undefined,
    previous: Message[] = [];
  return (update: TaskUpdate): Wire => {
    const live = update.live;
    if (!live || run !== live.runId || live.turn.length < previous.length) {
      run = live?.runId;
      previous = live?.turn.slice() ?? [];
      return update;
    }
    const patch: Patch = { runId: live.runId, changes: [] };
    live.turn.forEach((message, index) => {
      const old = previous[index];
      if (old === message) return;
      if (old && !patch.append && onlyTextGrew(old, message))
        patch.append = [index, message.text.slice(old.text.length)];
      else patch.changes.push([index, message]);
    });
    previous = live.turn.slice();
    return { ...update, live: { ...live, turn: [] }, patch };
  };
}
export function taskDecoder() {
  let last: TaskSnapshot | undefined;
  return ({ live, patch, tasks }: Wire): TaskUpdate => {
    if (patch) {
      if (!live || !last || last.runId !== patch.runId || live.runId !== patch.runId)
        throw Error("Task stream out of sync");
      const turn = last.turn.slice();
      for (const [i, m] of patch.changes) turn[i] = m;
      if (patch.append) {
        const [i, text] = patch.append;
        turn[i] = { ...turn[i], text: turn[i].text + text };
      }
      live = { ...live, turn };
    }
    last = live;
    return { tasks, live };
  };
}

export async function receiveTaskEvents(res: Response, onEvent: (event: TaskEvent) => void) {
  if (!res.body) throw Error("未收到回复");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) throw Error("连接中断，请刷新会话查看已保存的消息");
    const lines = (buffer + value).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.error && !event.turnEnd) throw Error(event.error);
      onEvent(event);
      if (event.done || event.error) return;
    }
  }
}
