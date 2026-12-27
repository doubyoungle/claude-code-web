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
export function localOutput(text) {
  const match = /^\s*<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>\s*$/.exec(text);
  return match ? stripVTControlCharacters(match[2]).trim() : undefined;
}

/** @param {string} text */
export function commandDisplay(text) {
  if (/^\s*<local-command-caveat>[\s\S]*<\/local-command-caveat>\s*$/.test(text))
    return { role: "user", text: "" };
  const output = localOutput(text);
  return output === undefined
    ? { role: "user", text: commandText(text) }
    : { role: "assistant", text: output };
}
