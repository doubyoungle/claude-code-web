import { foldSearchText, searchTerms } from "./search-text";
import { commandHistory } from "./claude-history";
import { userContent, sessionTitle, stripTaskNotifications } from "./claude-command.mjs";
import { makeFilter, mayMatch, searchIndex } from "./claude-index";
import { sanitizeAssistantText } from "./model-output.mjs";
import { listSessions } from "@anthropic-ai/claude-agent-sdk";
import { getClaudeUiState } from "./claude-ui-state";
import { sliceUtf16 } from "./utf16.mjs";

export const claudeSearchKinds = ["user", "assistant", "tool", "project", "title"] as const;
export type ClaudeSearchKind = (typeof claudeSearchKinds)[number];

export type ClaudeSearchResult = {
  sessionId: string;
  cwd: string;
  summary: string;
  kind: ClaudeSearchKind;
  uuid?: string;
  toolUseId?: string;
  snippet: string;
  score: number;
  lastModified: number;
};

export type ClaudeSearchResponse = {
  query: string;
  archived: boolean;
  matches: ClaudeSearchResult[];
  truncated: boolean;
};

type SearchUnit = {
  kind: "user" | "assistant" | "tool";
  text: string;
  uuid?: string;
  toolUseId?: string;
  clipped?: true;
};
type SearchBatch = { units: SearchUnit[]; truncated: boolean; unverified?: boolean };
type CacheEntry = SearchBatch & { chars: number; expiresAt: number };

const MAX_QUERY_CHARS = 200;
const MAX_QUERY_TERMS = 8;

const MAX_UNITS_PER_SESSION = 2000;
const MAX_CHARS_PER_UNIT = 50_000;
const MAX_TOTAL_CHARS_PER_SESSION = 2_000_000;
const MAX_MATCHES = 100;
const MAX_MATCHES_PER_SESSION = 12;
const SNIPPET_CORE_CHARS = 150;
const CACHE_TTL_MS = 60_000;
const CACHE_CHARS = 8_000_000;
const SCAN_CONCURRENCY = 6;

declare global {
  var __claudeWebSearchCache: Map<string, CacheEntry> | undefined;
}

function cache(): Map<string, CacheEntry> {
  return (globalThis.__claudeWebSearchCache ??= new Map());
}

function cleanText(value: string): string {
  return value
    .replace(/\0/g, "")

    .replace(/\s+/g, " ")
    .trim();
}

function toolResultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const block = part as { type?: unknown; text?: unknown };
      return block.type === "text" && typeof block.text === "string" ? block.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function inputText(value: unknown): string {
  if (value === undefined) return "";
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return "";
  }
}

/** Convert native transcript messages into bounded, searchable text units. */
export function extractClaudeSearchUnits(messages: readonly unknown[]): SearchUnit[] {
  return searchBatch(messages).units;
}

function searchBatch(messages: readonly unknown[]): SearchBatch {
  const units: SearchUnit[] = [];
  let totalChars = 0;
  let truncated = false;
  let unverified = false;
  const add = (kind: SearchUnit["kind"], raw: string, uuid?: string, toolUseId?: string, literal = false) => {
    if (units.length >= MAX_UNITS_PER_SESSION || totalChars >= MAX_TOTAL_CHARS_PER_SESSION) return;
    if (kind === "assistant" && !literal) raw = sanitizeAssistantText(raw);
    if (kind !== "user" && raw.includes("<system-reminder>"))
      raw = stripTaskNotifications(raw, undefined, false, true);
    const clean = cleanText(raw);
    const limit = Math.min(MAX_CHARS_PER_UNIT, MAX_TOTAL_CHARS_PER_SESSION - totalChars);
    // A split surrogate reduces the visible length by one. Charge the original
    // window and retain the limit signal even when the last pair does not fit.
    if (clean.length >= limit) truncated = true;
    totalChars += Math.min(clean.length, limit);
    const text = sliceUtf16(clean, 0, limit);
    if (!text) return;
    units.push({
      kind,
      text,
      ...(text.length < clean.length && { clipped: true }),
      ...(typeof uuid === "string" && { uuid }),
      ...(typeof toolUseId === "string" && { toolUseId }),
    });
  };

  for (const item of messages) {
    if (!item || typeof item !== "object") continue;
    const row = item as {
      type?: unknown;
      uuid?: unknown;
      message?: { content?: unknown; literalInput?: boolean; commandOutput?: boolean; historyUnverified?: boolean };
    };
    if (row.type === "assistant" && row.message?.historyUnverified) {
      unverified = true;
      continue;
    }
    const uuid = typeof row.uuid === "string" ? row.uuid : undefined;
    const content =
      row.type === "user" ? userContent(row.message ?? {}, undefined, true) : row.message?.content;
    if (row.type === "user") {
      if (typeof content === "string") {
        add("user", content, uuid);
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        const block = part as { type?: unknown; text?: unknown; tool_use_id?: unknown; content?: unknown };
        if (block.type === "text" && typeof block.text === "string") add("user", block.text, uuid);
        else if (block.type === "tool_result") {
          const output = toolResultText(block.content);
          if (output)
            add("tool", output, uuid, typeof block.tool_use_id === "string" ? block.tool_use_id : undefined);
        }
      }
    } else if (row.type === "assistant" && typeof content === "string") {
      add("assistant", content, uuid, undefined, row.message?.commandOutput);
    } else if (row.type === "assistant" && Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        const block = part as {
          type?: unknown;
          text?: unknown;
          id?: unknown;
          name?: unknown;
          input?: unknown;
        };
        if (block.type === "text" && typeof block.text === "string") add("assistant", block.text, uuid, undefined, row.message?.commandOutput);
        else if (block.type === "tool_use") {
          const name = typeof block.name === "string" ? block.name : "tool";
          const input = inputText(block.input);
          add("tool", name + " " + input, uuid, typeof block.id === "string" ? block.id : undefined);
        }
      }
    }
  }
  return { units, unverified, truncated: unverified || truncated || units.length >= MAX_UNITS_PER_SESSION };
}

function redactSecrets(text: string, clipped = false): string {
  // Clipping can leave a credential shorter than the normal detection threshold.
  if (clipped) {
    text = text
      .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]{1,15}$/, "[密钥已隐藏]")
      .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{1,7}$/i, "$1[密钥已隐藏]")
      .replace(
        /((?:token|secret|password|passwd|api[_-]?key|credential|authorization)["']?\s*[:=]\s*["']?)[^\s"',;}]{1,3}$/i,
        "$1[密钥已隐藏]",
      );
  }
  return text
    .replace(/\bsk-(?:ant-)?[A-Za-z0-9_-]{10,}\b/g, "[密钥已隐藏]")
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
      "[密钥已隐藏]",
    )
    .replace(/\bAKIA[A-Z0-9]{16}\b/g, "[密钥已隐藏]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[密钥已隐藏]")
    .replace(
      /((?:token|secret|password|passwd|api[_-]?key|credential|authorization)["']?\s*[:=]\s*["']?)[^\s"',;}]{4,}/gi,
      "$1[密钥已隐藏]",
    );
}

function normalizedTerms(query: string): { raw: string; terms: string[] } | null {
  const raw = query.trim().replace(/\s+/g, " ");
  if (!raw || raw.length > MAX_QUERY_CHARS) return null;
  const terms = searchTerms(raw);
  return terms.length && terms.length <= MAX_QUERY_TERMS ? { raw, terms } : null;
}

function occurrences(lower: string, term: string): number {
  let count = 0;
  let from = 0;
  while (count < 20) {
    const i = lower.indexOf(term, from);
    if (i < 0) break;
    count++;
    from = i + Math.max(1, term.length);
  }
  return count;
}

function score(text: string, terms: string[], rawQuery: string, weight: number): number | null {
  const lower = foldSearchText(text);
  let total = 0;
  for (const term of terms) {
    const count = occurrences(lower, term);
    if (!count) return null;
    total += count;
  }
  const phrase = foldSearchText(rawQuery);
  const starts = lower.startsWith(phrase) ? 2 : lower.includes(phrase) ? 1 : 0;
  return weight + Math.min(total, 20) * 0.35 + starts;
}

function summary(title: string, cwd: string): string {
  return sliceUtf16(redactSecrets(cleanText(title) || cleanText(cwd)), 0, 200);
}

function snippet(text: string, terms: string[], clipped = false): string {
  const clean = redactSecrets(text.replace(/\s+/g, " ").trim(), clipped);
  if (clean.length <= SNIPPET_CORE_CHARS) return clean;
  const lower = foldSearchText(clean);
  const first = terms
    .map((term) => lower.indexOf(term))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  const anchor = first === undefined ? 0 : first;
  const start = Math.max(0, Math.min(anchor - 42, clean.length - SNIPPET_CORE_CHARS));
  const end = start + SNIPPET_CORE_CHARS;
  return (start > 0 ? "…" : "") + sliceUtf16(clean, start, end) + (end < clean.length ? "…" : "");
}

const indexing = new Map<string, Promise<SearchBatch>>();
async function sessionUnits(
  sessionId: string,
  cwd: string,
  lastModified: number,
  fileSize: number | undefined,
  terms: string[],
) {
  const key = JSON.stringify([
    "local-command-v9-search-verified",
    sessionId,
    cwd,
    lastModified,
    fileSize,
    Intl.DateTimeFormat().resolvedOptions().locale,
  ]);
  const entries = cache(),
    now = Date.now();
  const hit = entries.get(key);
  if (hit && hit.expiresAt > now) return hit;
  const index = searchIndex();
  const filter = await index.read(sessionId, key);
  if (filter && !mayMatch(filter.bits, terms)) return { units: [], truncated: filter.truncated };
  const pending = indexing.get(key);
  if (pending) return pending;
  const work = (async () => {
    const batch = searchBatch(await commandHistory(sessionId, cwd));
    // File verification can recover without a change to size or mtime.
    // Return verified hits for this query only, then recheck on the next one.
    if (batch.unverified) return batch;
    if (!filter) await index.put(sessionId, key, makeFilter(batch.units), batch.truncated);
    const chars = batch.units.reduce((n, u) => n + u.text.length, 0);
    let used = chars;
    for (const [k, v] of entries)
      if (v.expiresAt <= now || k === key) entries.delete(k);
      else used += v.chars;
    for (const [k, v] of entries) {
      if (used <= CACHE_CHARS && entries.size < 256) break;
      entries.delete(k);
      used -= v.chars;
    }
    entries.set(key, { chars, ...batch, expiresAt: now + CACHE_TTL_MS });
    return batch;
  })();
  indexing.set(key, work);
  try {
    return await work;
  } finally {
    indexing.delete(key);
  }
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const result = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      result[index] = await work(items[index]);
    }
  });
  await Promise.all(workers);
  return result;
}

export async function searchClaudeSessions(
  query: string,
  archived: boolean,
  signal?: AbortSignal,
): Promise<ClaudeSearchResponse | null> {
  const parsed = normalizedTerms(query);
  if (!parsed) return null;
  const { raw, terms } = parsed;
  const state = await getClaudeUiState();
  const archivedIds = new Set(state.archived);
  const all = await listSessions();
  const sessions = all.filter(
    (session) => !!session.cwd && createdForArchiveFilter(session.sessionId, archivedIds, archived),
  );

  const results: ClaudeSearchResult[] = [];
  let truncatedMatches = false;

  for (const session of sessions) {
    const cwd = session.cwd!;
    const titles = [
      ...new Set(
        [sessionTitle(session.summary), session.customTitle, sessionTitle(session.firstPrompt ?? "")]
          .filter((value): value is string => typeof value === "string")
          .map(cleanText)
          .filter(Boolean),
      ),
    ];
    const titleText = titles.join(" ");
    const displaySummary = summary(
      sessionTitle(session.summary || session.firstPrompt || cwd, session.customTitle), cwd,
    );
    const titleScore = titleText ? score(titleText, terms, raw, 4.2) : null;
    if (titleScore !== null) {
      results.push({
        sessionId: session.sessionId,
        cwd,
        summary: displaySummary,
        kind: "title",
        snippet: snippet(titleText, terms),
        score: titleScore,
        lastModified: session.lastModified,
      });
    }
    const projectScore = score(cwd, terms, raw, 4);
    if (projectScore !== null) {
      results.push({
        sessionId: session.sessionId,
        cwd,
        summary: displaySummary,
        kind: "project",
        snippet: snippet(cwd, terms),
        score: projectScore + 0.5,
        lastModified: session.lastModified,
      });
    }
  }

  await mapLimited(sessions, SCAN_CONCURRENCY, async (session) => {
    signal?.throwIfAborted();
    let batch: SearchBatch;
    try {
      batch = await sessionUnits(
        session.sessionId,
        session.cwd!,
        session.lastModified,
        session.fileSize,
        terms,
      );
    } catch {
      truncatedMatches = true;
      return;
    }
    if (batch.truncated) truncatedMatches = true;
    const cwd = session.cwd!;
    const displaySummary = summary(
      sessionTitle(session.summary || session.firstPrompt || cwd, session.customTitle), cwd,
    );
    const weights: Record<SearchUnit["kind"], number> = { user: 3.2, assistant: 2.8, tool: 2.2 };
    let perSession = 0;
    for (const unit of batch.units) {
      const value = score(unit.text, terms, raw, weights[unit.kind]);
      if (value === null) continue;
      if (perSession >= MAX_MATCHES_PER_SESSION) {
        truncatedMatches = true;
        break;
      }
      perSession++;
      results.push({
        sessionId: session.sessionId,
        cwd,
        summary: displaySummary,
        kind: unit.kind,
        ...(unit.uuid && { uuid: unit.uuid }),
        ...(unit.toolUseId && { toolUseId: unit.toolUseId }),
        snippet: snippet(unit.text, terms, unit.clipped),
        score: value,
        lastModified: session.lastModified,
      });
    }
  });

  results.sort(
    (a, b) =>
      b.score - a.score ||
      b.lastModified - a.lastModified ||
      a.kind.localeCompare(b.kind) ||
      a.sessionId.localeCompare(b.sessionId),
  );
  if (results.length > MAX_MATCHES) truncatedMatches = true;
  return {
    query: raw,
    archived,
    matches: results.slice(0, MAX_MATCHES),
    truncated: truncatedMatches,
  };
}

function createdForArchiveFilter(id: string, archived: Set<string>, wantArchived: boolean): boolean {
  return archived.has(id) === wantArchived;
}
