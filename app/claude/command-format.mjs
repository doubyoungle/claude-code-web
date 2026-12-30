import { appendTurnEnd } from "./turn-end.mjs";

/** @param {string | undefined} name @param {boolean | undefined} error */
export function commandMarkdown(name, error) {
  return name === "context" && !error;
}

/** Keep command boundaries identical in direct responses and background snapshots.
 * @param {import("./types").Message[]} turn
 * @param {import("./task-types").TaskEvent} event
 */
export function appendDelta(turn, event) {
  const { delta, commandOutput, commandName, commandError } = event;
  if (!delta) {
    if (event.turnEnd) appendTurnEnd(turn, event.turnEnd);
    return;
  }
  const last = turn.at(-1);
  if (commandOutput) {
    turn.push({
      role: "assistant",
      text: delta,
      commandOutput,
      ...(commandName && { commandName }),
      ...(commandError && { commandError }),
    });
  } else if (last && !last.tool && !last.commandOutput && last.role === "assistant") {
    turn[turn.length - 1] = { ...last, text: last.text + delta };
  } else turn.push({ role: "assistant", text: delta });
  if (event.turnEnd) appendTurnEnd(turn, event.turnEnd);
}
