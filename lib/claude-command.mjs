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
    .filter((p) => p.text.trim().length)
    .map((p) => ({
      delta: p.text,
      commandOutput: true,
      ...(commandName && { commandName }),
      ...((p.error || failed) && { commandError: true }),
    }));
}

const taskEnd = "</task-notification>";
const reminderEnd = "</system-reminder>";

/** Scan in document order. An outer protocol envelope owns its contents,
 * including any Markdown in its summary. Markdown examples own theirs too.
 * @param {string} text
 * @param {(body:string)=>void} [onBody]
 * @param {boolean} [protocol] mixed text explicitly identified by the SDK
 * @param {boolean} [search] omit historical reminder metadata from the index
 */
export function stripTaskNotifications(text, onBody, protocol = true, search = false) {
  if (!text.includes("<task-notification>") && !text.includes("<system-reminder>")) return text;
  const standalone = !protocol ? text.trim() : "";
  const tokens = /^ {0,3}(`{3,}|~{3,})(.*)$|`+|<task-notification>|<system-reminder>/gm;
  let fence = "",
    inline = "",
    start = 0;
  const parts = [];
  for (let match; (match = tokens.exec(text)); ) {
    const [token, marker, tail] = match;
    if (marker) {
      inline = "";
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && !tail.trim()) fence = "";
      continue;
    }
    if (fence) continue;
    if (token[0] === "`") {
      if (inline === token) inline = "";
      else if (!inline) inline = token;
      continue;
    }
    if (inline) continue;
    const reminder = token === "<system-reminder>";
    const closing = reminder ? reminderEnd : taskEnd;
    const at = text.indexOf(closing, tokens.lastIndex);
    if (at < 0) continue;
    const body = text.slice(tokens.lastIndex, at);
    const end = at + closing.length;
    if (reminder) {
      const visible = stripTaskNotifications(body, onBody, true);
      if (visible.trim() && !search && !protocol) {
        if (visible === body) continue;
        parts.push(text.slice(start, match.index), visible);
        start = tokens.lastIndex = end;
        continue;
      }
    } else {
      if (
        !/<task-id>[^<>\s]+<\/task-id>/.test(body) ||
        !/<status>(?:completed|running|failed|stopped|paused|killed|cancelled|canceled|success|complete|pending|error|in_progress)<\/status>/.test(
          body,
        )
      )
        continue;
      // Legacy rows without provenance used a standalone task envelope.
      if (!protocol && (standalone.length !== end - match.index || !body.includes("<summary>"))) continue;
      onBody?.(body);
    }
    // Remove a dedicated protocol line, leaving surrounding Markdown intact.
    const line = text.lastIndexOf("\n", match.index - 1) + 1;
    const after = /^[ \t]*(?:\r?\n|$)/.exec(text.slice(end));
    if (line >= start && after && !text.slice(line, match.index).trim()) {
      parts.push(text.slice(start, line));
      start = end + after[0].length;
    } else {
      parts.push(text.slice(start, match.index));
      start = end;
    }
    tokens.lastIndex = start;
  }
  if (!parts.length) return text;
  const result = parts.join("") + text.slice(start);
  return result.trim() ? result.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "") : "";
}

/** Normalize adjacent protocol blocks together without crossing files or tool results.
 * @param {{content?:unknown, literalInput?:boolean, taskProtocol?:boolean}} message
 * @param {(body:string)=>void} [onBody]
 * @param {boolean} [search]
 */
export function userContent(message, onBody, search = false) {
  const content = message?.content;
  if (message?.literalInput) return content;
  const clean = (/** @type {string} */ text) =>
    stripTaskNotifications(text, onBody, message?.taskProtocol === true, search);
  if (typeof content === "string") return clean(content);
  if (!Array.isArray(content)) return content;
  const ordinary = (/** @type {any} */ block) =>
    block?.type === "text" &&
    typeof block.text === "string" &&
    !block.text.startsWith("[Claude Web attachment] ");
  const result = [];
  for (let i = 0; i < content.length; ) {
    const first = content[i++];
    if (!ordinary(first)) {
      result.push(first);
      continue;
    }
    const from = i - 1;
    while (ordinary(content[i])) i++;
    const run = content.slice(from, i);
    const text = run.map((block) => block.text).join("\n");
    const value = clean(text);
    if (value === text) {
      for (const block of run) result.push(block);
    } else if (value) result.push({ ...first, text: value });
  }
  return result;
}

/** CLI-generated summaries can repeat an entire harness event or command.
 * @param {string} value
 * @param {string} [customTitle] */
export function sessionTitle(value, customTitle) {
  if (customTitle) return customTitle;
  const command = commandText(value);
  if (command !== value || command.startsWith("/")) return command;
  return stripTaskNotifications(value, undefined, true, true);
}
