import type { TaskSnapshot, TaskUpdate } from "./task-types";
import type { Message } from "./types";

type Patch = { runId: string; changes: [number, Message][]; append?: [number, string] };
type Wire = TaskUpdate & { patch?: Patch };
// Per connection. A reconnect always starts with a complete snapshot.
export function taskEncoder() {
  let run: string | undefined,
    previous: Message[] = [];
  return (update: TaskUpdate): Wire => {
    const live = update.live;
    if (!live || run !== live.runId) {
      run = live?.runId;
      previous = live?.turn.slice() ?? [];
      return update;
    }
    const patch: Patch = { runId: live.runId, changes: [] };
    live.turn.forEach((message, index) => {
      const old = previous[index];
      if (old === message) return;
      if (old && !old.tool && !message.tool && message.text.startsWith(old.text))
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
