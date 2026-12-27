import { stripVTControlCharacters } from "node:util";

// Only decode whole CLI records. Keep examples embedded in prose and code intact.
/** @param {string} text */
export function commandText(text) {
  const match =
    /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>\s*\/?([^<>\s]+)\s*<\/command-name>\s*(?:<command-message>[^<]*<\/command-message>\s*)?(?:<command-args>([\s\S]*)<\/command-args>)?\s*$/.exec(
      text,
    );
  if (!match) return text;
  const args = match[2]?.trim();
  return "/" + match[1] + (args ? " " + args : "");
}

/** @param {string} text */
export function commandParts(text) {
  const parts = [];
  const pattern = /\s*<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/gy;
  let offset = 0;
  for (;;) {
    const match = pattern.exec(text);
    if (!match) break;
    parts.push({ text: stripVTControlCharacters(match[2]), error: match[1] === "stderr" });
    offset = pattern.lastIndex;
  }
  return text.slice(offset).trim() ? [] : parts;
}

/** Only call for outputs identified by the SDK, never arbitrary assistant Markdown.
 * @param {string} raw
 * @param {string | undefined} name
 * @param {boolean} [failed]
 * @returns {import("../app/claude/task-types").TaskEvent[]}
 */
export function commandEvents(raw, name, failed = false) {
  const parts = commandParts(raw);
  if (!parts.length) parts.push({ text: stripVTControlCharacters(raw), error: false });
  const commandName = name?.replace(/^\//, "");
  return parts
    .filter((p) => p.text.length)
    .map((p) => ({
      delta: p.text,
      commandOutput: true,
      ...(commandName && { commandName }),
      ...((p.error || failed) && { commandError: true }),
    }));
}

/** Match complete notifications, never XML inside prose, code fences or logs.
 * @param {string} text
 * @param {(body:string)=>void} [onBody]
 */
export function stripTaskNotifications(text, onBody) {
  if (!/^\s*<(?:task-notification|system-reminder)>/.test(text)) return text;
  const reminder = /^\s*<system-reminder>([\s\S]*?)<\/system-reminder>(?:\s*\n|$)/.exec(text);
  const source = reminder ? reminder[1] : text;
  const bodies = [];
  const rest = source.replace(/<task-notification>([\s\S]*?)<\/task-notification>/g, (whole, body) => {
    if (!/<task-id>[^<>\s]+<\/task-id>/.test(body) || !/<status>[^<>\s]+<\/status>/.test(body)) return whole;
    bodies.push(body);
    return "";
  });
  if (!bodies.length || rest.trim()) return text;
  if (onBody) bodies.forEach(onBody);
  return reminder ? text.slice(reminder[0].length) : "";
}
