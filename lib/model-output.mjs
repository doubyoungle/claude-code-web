// Some OpenAI-compatible DeepSeek gateways occasionally pass raw DSML tool-call
// markup through as assistant text instead of structured tool_use blocks. Claude
// Code then records the markup as a normal reply. Keep user text and code
// examples untouched; only turn protocol leaks outside code into a clear notice.

const BAR = "｜|";
const DSML_TAG = new RegExp(`<\\s*(\\/?)\\s*[${BAR}]\\s*DSML\\s*[${BAR}]\\s*([^>]*)>`, "g");
const TOOL_BEGIN = new RegExp(`<[${BAR}]tool[▁_]calls?[▁_]begin[${BAR}]>`, "g");
const TOOL_END = /<[｜|]tool[▁_]calls?[▁_]end[｜|]>/;
const INVOKE_NAME = /\binvoke\s+name\s*=\s*["']([^"']+)["']/g;

/**
 * @typedef {{ start: number; end: number; names: string[] }} Leak
 */

/** @param {string} name */
function closePattern(name) {
  return new RegExp(`<\\s*\\/\\s*[${BAR}]\\s*DSML\\s*[${BAR}]\\s*${name}\\s*>`);
}

/** @param {string} block @returns {string[]} */
function toolNames(block) {
  const names = [];
  for (const match of block.matchAll(INVOKE_NAME)) {
    const name = match[1].trim();
    if (/^[A-Za-z0-9_.:-]{1,80}$/.test(name)) names.push(name);
  }
  return names;
}

/** @param {RegExp} pattern @param {string} text @param {number} from */
function nextMatch(pattern, text, from) {
  pattern.lastIndex = from;
  return pattern.exec(text);
}

/** @param {string} text @param {number} index @returns {boolean} */
function inCode(text, index) {
  let fence = "";
  let lineStart = 0;
  while (lineStart <= index) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const target = index >= lineStart && index <= lineEnd;
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open) {
        if (target) return true;
        fence = open[1];
        lineStart = lineEnd + 1;
        continue;
      }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = "";
      if (target) return !!fence;
      lineStart = lineEnd + 1;
      continue;
    }
    if (target) {
      // Count matching backtick runs before `index` on this line. An unmatched
      // run opens an inline code span; the same run length closes it.
      let open = 0;
      for (let i = 0; i < index - lineStart; ) {
        if (line[i] !== "`") {
          i++;
          continue;
        }
        let end = i;
        while (line[end] === "`") end++;
        const run = end - i;
        if (!open) open = run;
        else if (open === run) open = 0;
        i = end;
      }
      return open !== 0;
    }
    lineStart = lineEnd + 1;
  }
  return false;
}

/** @param {string} text @returns {Leak[]} */
function leaks(text) {
  /** @type {Leak[]} */
  const found = [];
  let cursor = 0;
  for (;;) {
    const dsml = nextMatch(DSML_TAG, text, cursor);
    const tool = nextMatch(TOOL_BEGIN, text, cursor);
    const next = !dsml ? tool : !tool ? dsml : dsml.index <= tool.index ? dsml : tool;
    if (!next) break;
    const start = next.index;
    const tagEnd = start + next[0].length;
    if (inCode(text, start)) {
      cursor = tagEnd;
      continue;
    }
    if (next === tool) {
      const rest = text.slice(tagEnd);
      const endTag = TOOL_END.exec(rest);
      const end = endTag ? tagEnd + endTag.index + endTag[0].length : text.length;
      found.push({ start, end, names: [] });
      cursor = end;
      continue;
    }
    const closing = next[1] === "/";
    const tag = next[2].trim().split(/\s+/)[0].toLowerCase();
    if (!closing && (tag === "calls" || tag === "invoke" || tag === "parameter")) {
      const close = closePattern(tag).exec(text.slice(tagEnd));
      const end = close ? tagEnd + close.index + close[0].length : text.length;
      found.push({ start, end, names: toolNames(text.slice(start, end)) });
      cursor = end;
      continue;
    }
    found.push({ start, end: tagEnd, names: [] });
    cursor = Math.max(tagEnd, start + 1);
  }
  return found;
}

/** @param {string[]} names */
function notice(names) {
  const unique = [...new Set(names)];
  const detail = unique.length ? `（${unique.join("、")}）` : "";
  return `> 模型返回了无法解析的 DSML 工具调用${detail}，这些调用没有执行。请重试，或切换模型。`;
}

/**
 * Replace raw DSML tool-call blocks outside Markdown code with a readable notice.
 * @param {string} text
 * @returns {string}
 */
export function sanitizeAssistantText(text) {
  if (!text || (!text.includes("DSML") && !text.includes("tool▁") && !text.includes("tool_"))) return text;
  const blocks = leaks(text);
  if (!blocks.length) return text;
  let result = "";
  let cursor = 0;
  /** @type {string[]} */
  const names = [];
  for (const block of blocks) {
    result += text.slice(cursor, block.start);
    names.push(...block.names);
    cursor = block.end;
  }
  result += text.slice(cursor);
  result = result.trim();
  return result ? result + "\n\n" + notice(names) : notice(names);
}
