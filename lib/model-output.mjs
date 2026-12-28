import { unified } from "unified";
import remarkParse from "remark-parse";

// Only a view of the text. History and copies of the original must remain lossless.
const markdown = unified().use(remarkParse);
const marker = /<\s*(\/?)\s*[｜|]\s*DSML\s*[｜|]\s*(calls|invoke|parameter)\b([^<>\r\n]*)>|<[｜|]tool[▁_]calls?[▁_](begin|end)[｜|]>/g;
const nameAttribute = /(?:^|\s)name\s*=\s*["']([A-Za-z0-9_.:-]{1,80})["']/;

/** CommonMark handles indentation, nested containers, CRLF and multi-line code spans.
 * @param {string} text
 */
function codeRanges(text) {
  /** @type {[number, number][]} */
  const ranges = [];
  // A plain sequence of protocol tags needs no Markdown parser, even as
  // later deltas extend it. Look for possible code / HTML boundaries first.
  if (!/[`\t]| {4}|~~~|<[a-zA-Z!]/.test(text)) return ranges;
  /** @param {import("mdast").Nodes} node */
  function visit(node) {
    if (node.type === "code" || node.type === "inlineCode" || node.type === "html") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) ranges.push([start, end]);
    } else if ("children" in node) node.children.forEach(visit);
  }
  // Leave ambiguous input intact on unusually large or deeply nested Markdown.
  if (text.length > 100_000) return [[0, text.length]];
  try {
    visit(markdown.parse(text));
  } catch {
    return [[0, text.length]];
  }
  return ranges;
}

/** @param {string} text */
function tokens(text) {
  // Avoid parsing ordinary responses, and parse at most once per candidate.
  const ranges = codeRanges(text);
  let range = 0;
  const result = [];
  for (const match of text.matchAll(marker)) {
    const start = match.index;
    const end = start + match[0].length;
    while (range < ranges.length && ranges[range][1] <= start) range++;
    if (ranges[range]?.[0] < end || text[start - 1] === "\\") continue;
    const kind = match[2] || "tool";
    const close = !!match[1] || match[4] === "end";
    const attrs = match[3]?.trim();
    const name = attrs?.match(nameAttribute)?.[1];
    if (attrs && (close || kind === "calls")) continue;
    if (!close && (kind === "invoke" || kind === "parameter") && !name) continue;
    result.push({ start, end, kind, close, name, range });
  }
  return result;
}

/** @param {string[]} names */
function notice(names) {
  const unique = [...new Set(names)];
  const detail = unique.length ? `（${unique.join("、")}）` : "";
  return `> 模型返回了无法解析的 DSML 工具调用${detail}，这些调用没有执行。请重试，或切换模型。`;
}

/**
 * Fold adjacent protocol tokens. Hide argument bodies only between paired
 * tags, never from an incomplete opener to the end of a streaming response.
 * @param {string} text
 */
export function sanitizeAssistantText(text) {
  if (!text || !/<\s*\/?\s*[｜|]\s*(?:DSML\s*[｜|]|tool[▁_]call)/.test(text)) return text;
  const tags = tokens(text);
  let cursor = 0;
  let result = "";
  for (let i = 0; i < tags.length; i++) {
    const first = tags[i];
    if (first.close || first.kind === "parameter") continue;
    /** @type {string[]} */
    const names = [];
    let current = first;
    for (;;) {
      if (!current.close && current.kind === "invoke" && current.name) names.push(current.name);
      const next = tags[i + 1];
      if (!next || current.range !== next.range) break;
      const between = text.slice(current.end, next.start);
      const pair = !current.close && next.close && current.kind === next.kind;
      if (between.trim() && (!pair || current.kind === "calls" || between.includes("DSML"))) break;
      current = next;
      i++;
    }
    const before = text.slice(cursor, first.start);
    // A single marker mentioned in running prose is not a tool call.
    if (first === current && /\S/.test(before.slice(before.lastIndexOf("\n") + 1))) continue;
    result += before.replace(/[\r\n]+$/, "");
    if (result) result += "\n\n";
    result += notice(names);
    cursor = current.end;
    if (cursor < text.length && !/^\r?\n\r?\n/.test(text.slice(cursor, cursor + 4))) result += "\n\n";
  }
  return cursor ? result + text.slice(cursor) : text;
}
