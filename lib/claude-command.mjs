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

/** Preserve fenced examples, including an unfinished fence while typing.
 * @param {string} text @param {(part:string)=>string} transform */
export function outsideFences(text, transform) {
  if (!text.includes("```") && !text.includes("~~~")) return transform(text);
  let result = "",
    start = 0,
    fence = "";
  for (const m of text.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)) {
    if (!fence) {
      result += transform(text.slice(start, m.index));
      start = m.index;
      fence = m[1];
    } else if (m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) {
      result += text.slice(start, m.index + m[0].length);
      start = m.index + m[0].length;
      fence = "";
    }
  }
  return result + (fence ? text.slice(start) : transform(text.slice(start)));
}

/** @param {string} text @param {(body:string)=>void} [onBody] */
export function stripTaskNotifications(text, onBody) {
  if (!text.includes("<task-notification>") && !text.includes("<system-reminder>")) return text;
  return outsideFences(text, (part) => {
    let changed = false;
    const clean = part
      .replace(/<task-notification>([\s\S]*?)<\/task-notification>/g, (all, body, offset) => {
        if (
          !/<task-id>[^<>\s]+<\/task-id>/.test(body) ||
          !/<status>(?:completed|running|failed|stopped|paused|killed|cancelled|canceled|success|complete|pending|error|in_progress)<\/status>/.test(
            body,
          )
        )
          return all;
        if (part[offset - 1] === "`" || part[offset + all.length] === "`") return all;
        changed = true;
        onBody?.(body);
        return "";
      })
      .replace(/<system-reminder>\s*<\/system-reminder>/g, () => {
        changed = true;
        return "";
      });
    return changed ? clean.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "") : clean;
  });
}
