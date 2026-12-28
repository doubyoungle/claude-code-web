"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ModelSelector } from "@/components/ModelSelector";
import { FileIcon, FolderIcon } from "@/components/SidebarIcons";
import { useTokenMenu } from "@/hooks/useTokenMenu";
import { useDebouncedQuery } from "@/hooks/useDebouncedQuery";
import {
  isAbsoluteProjectPath,
  isOutsideCwdPathQuery,
  isWindowsProjectPath,
  lastPathSeparator,
} from "@/lib/at-path";
import { replaceTextareaRange } from "@/lib/composer-textarea";
import {
  AT_RESULT_LIMIT,
  buildEntriesFromFiles,
  extractAtQuery,
  filterFileEntries,
  type FileIndexEntry,
  type PathListingResponse,
} from "@/lib/file-fuzzy";
import { formatCompactCount } from "@/lib/session-stats-format";
import styles from "./ComposerTools.module.css";

type Usage = { used: number; total?: number; model?: string };
type Props = {
  catalog?: { models?: string[]; defaultModel?: string; defaultEffort?: string; levels?: readonly string[] };
  usage?: Usage | null;
  model: string;
  effort: string;
  plan: boolean;
  trusted: boolean;
  busy: boolean;
  onModel: (value: string) => void;
  onEffort: (value: string) => void;
  onPlan: (value: boolean) => void;
};

function ContextUsage({ usage }: { usage?: Usage | null }) {
  const total = usage?.total;
  const percent = usage && total && total > 0 ? Math.round((usage.used / total) * 1000) / 10 : null;
  const detail = usage
    ? [
        usage.model,
        "最近一轮上下文",
        usage.used.toLocaleString() + (total ? " / " + total.toLocaleString() : "") + " tokens",
      ]
        .filter(Boolean)
        .join(" · ")
    : "等待 Claude Code 返回上下文用量";
  return (
    <span className={styles.usage} title={detail} aria-label={detail}>
      {percent !== null && (
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 18 18">
          <circle cx="9" cy="9" r="7" fill="none" stroke="var(--border)" strokeWidth="2.5" />
          <circle
            cx="9"
            cy="9"
            r="7"
            fill="none"
            pathLength="100"
            stroke={percent >= 90 ? "var(--danger)" : "var(--accent)"}
            strokeWidth="2.5"
            strokeDasharray={Math.min(100, percent) + " 100"}
            transform="rotate(-90 9 9)"
          />
        </svg>
      )}
      <span>
        上下文 {usage ? formatCompactCount(usage.used) : "—"}
        {total ? " / " + formatCompactCount(total) : ""}
        {percent !== null ? " · " + percent + "%" : ""}
      </span>
    </span>
  );
}

export function ComposerTools({
  catalog,
  usage,
  model,
  effort,
  plan,
  trusted,
  busy,
  onModel,
  onEffort,
  onPlan,
}: Props) {
  const [custom, setCustom] = useState<string | null>(null);
  const provider = "Claude Code";
  const models = [...new Set([...(catalog?.models ?? []), model].filter(Boolean))];
  const defaults = catalog?.defaultModel ? "默认 · " + catalog.defaultModel : "跟随配置";
  const options = [
    { provider, modelId: "", name: defaults },
    ...models.map((modelId) => ({ provider, modelId, name: modelId })),
    { provider, modelId: "", name: "输入其他模型…", providerName: provider },
  ];
  options[options.length - 1].modelId = "__claude_custom__";
  return (
    <div className={styles.controls}>
      <div className={styles.model}>
        {custom === null ? (
          <ModelSelector
            ariaLabel="模型"
            options={options}
            value={{ provider, modelId: model }}
            selectedLabel={model || defaults}
            disabled={busy}
            onChange={(_, value) => (value === "__claude_custom__" ? setCustom(model) : onModel(value))}
          />
        ) : (
          <div className={styles.custom}>
            <input
              autoFocus
              aria-label="模型 ID"
              placeholder="输入模型 ID"
              value={custom}
              disabled={busy}
              maxLength={200}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setCustom(null);
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  onModel(custom.trim());
                  setCustom(null);
                }
              }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                onModel(custom.trim());
                setCustom(null);
              }}
            >
              确定
            </button>
            <button type="button" aria-label="取消输入模型" onClick={() => setCustom(null)}>
              ×
            </button>
          </div>
        )}
      </div>
      <label className={styles.effort} title="模型推理强度">
        Effort
        <select value={effort} aria-label="Effort" disabled={busy} onChange={(e) => onEffort(e.target.value)}>
          <option value="">默认{catalog?.defaultEffort ? " · " + catalog.defaultEffort : ""}</option>
          {(catalog?.levels ?? []).map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      </label>
      <button
        className={styles.plan}
        type="button"
        aria-label="Plan Mode"
        aria-pressed={trusted && plan}
        disabled={busy || !trusted}
        title={trusted ? "计划模式，仅分析和规划" : "请先启用工具"}
        onClick={() => onPlan(!plan)}
      >
        {trusted && plan ? "✓ " : ""}Plan
      </button>
      <ContextUsage usage={usage} />
    </div>
  );
}

type Index = { cwd: string; entries: FileIndexEntry[]; truncated: boolean; failed?: boolean };

export function useMentions(
  cwd: string,
  draft: string,
  setDraft: (value: string) => void,
  input: RefObject<HTMLTextAreaElement | null>,
  disabled: boolean,
) {
  const [selection, setSelection] = useState<{ value: string; start: number; end: number } | null>(null);
  const [index, setIndex] = useState<Index | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const caret = selection?.value === draft ? selection : { start: draft.length, end: draft.length };
  const token =
    !disabled && cwd && caret.start === caret.end ? extractAtQuery(draft.slice(0, caret.start)) : null;
  const query = token?.query ?? "";
  const windowsCwd = isWindowsProjectPath(cwd);
  const indexQuery = windowsCwd ? query.replace(/\\/g, "/") : query;
  const browsing = isOutsideCwdPathQuery(query, windowsCwd);
  const active = !!token && isAbsoluteProjectPath(cwd);

  useEffect(() => {
    if (!active || browsing) return;
    const ctrl = new AbortController();
    const signal = ctrl.signal;
    async function load() {
      const validate = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwd }),
        signal,
      });
      if (!validate.ok) throw Error();
      const response = await fetch("/api/file-index?" + new URLSearchParams({ cwd }), { signal });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!signal.aborted)
        setIndex({ cwd, entries: buildEntriesFromFiles(data.files ?? []), truncated: !!data.truncated });
    }
    void load().catch(() => {
      if (!signal.aborted) setIndex({ cwd, entries: [], truncated: false, failed: true });
    });
    return () => ctrl.abort();
  }, [active, browsing, cwd]);

  const local = index?.cwd === cwd ? index : null;
  const remote = useDebouncedQuery<PathListingResponse & { matches?: FileIndexEntry[] }>(
    !active
      ? null
      : browsing
        ? "/api/file-index/browse?" + new URLSearchParams({ cwd, path: query })
        : indexQuery && local?.truncated && !local.failed
          ? "/api/file-index?" + new URLSearchParams({ cwd, q: indexQuery })
          : null,
  );
  const matches = useMemo(() => {
    if (!active) return [];
    if (browsing) return (remote.data?.entries ?? []).slice(0, AT_RESULT_LIMIT);
    if (!local) return [];
    return remote.data?.matches ?? filterFileEntries(local.entries, indexQuery);
  }, [active, local, indexQuery, browsing, remote.data]);
  const {
    open,
    index: row,
    select,
    close,
  } = useTokenMenu(token ? cwd + ":" + token.start + ":" + token.query : null, matches.length);
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: PointerEvent) => {
      if (e.target instanceof Node && !menuRef.current?.contains(e.target) && e.target !== input.current)
        close();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open, input, close]);
  useEffect(() => {
    if (open) menuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, row, matches]);

  function onSelect() {
    const el = input.current;
    if (el) setSelection({ value: el.value, start: el.selectionStart, end: el.selectionEnd });
  }
  function insert(path: string, folder = false, closeMention = !folder) {
    const el = input.current;
    if (!el || disabled || !path) return;
    const start = token?.start ?? el.selectionStart;
    const end = el.selectionEnd + (token?.quoted && draft[el.selectionEnd] === '"' ? 1 : 0);
    const prefix = start && !/\s/.test(draft[start - 1]) ? " " : "";
    const hasTrailing = path.endsWith("/") || (windowsCwd && path.endsWith("\\"));
    const name = path + (folder && !hasTrailing ? "/" : "");
    const quoted = !!token?.quoted || /\s/.test(name);
    const text = quoted ? `"${name}"` : name;
    const mention = prefix + "@" + text + (closeMention ? " " : "");
    const cursor = closeMention ? mention.length : mention.length - (folder && quoted ? 1 : 0);
    replaceTextareaRange(el, start, end, mention, cursor);
    setDraft(el.value);
    onSelect();
    if (closeMention) close();
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !open ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      e.shiftKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey
    )
      return false;
    const n = matches.length;
    if (e.key === "Escape") close();
    else if (n && (e.key === "ArrowDown" || e.key === "ArrowUp"))
      select((row + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    else if (e.key === "Tab" || e.key === "Enter") {
      const entry = matches[row];
      if (entry) insert(entry.path, entry.isDir);
      else if ((browsing || local) && !remote.loading) {
        close();
        return false;
      }
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  const loading = (!browsing && !local) || remote.loading;
  const menu = open && (
    <div className={styles.menu} ref={menuRef}>
      <div className={styles.title}>
        <span>引用文件</span>
        <span>↑ ↓ 选择 · Tab / Enter 插入</span>
      </div>
      <div role="listbox" aria-label="引用文件" className={styles.options}>
        {!matches.length && (
          <div className={styles.message}>
            {(!browsing && local?.failed) || remote.failed
              ? "无法读取目录，请检查项目路径"
              : loading
                ? "正在搜索…"
                : "没有匹配的文件"}
          </div>
        )}
        {matches.map((entry, i) => {
          const split = lastPathSeparator(entry.path, windowsCwd) + 1;
          return (
            <button
              key={entry.path}
              type="button"
              role="option"
              aria-selected={i === row}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(entry.path, entry.isDir)}
              onMouseEnter={() => select(i)}
            >
              {entry.isDir ? <FolderIcon size={14} /> : <FileIcon size={14} />}
              <span dir="auto">
                <span className={styles.prefix}>{entry.path.slice(0, split)}</span>
                {entry.path.slice(split)}
                {entry.isDir ? "/" : ""}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
  return {
    menu,
    onKeyDown,
    onSelect,
    insert: (path: string) => insert(path, path.endsWith("/") || path.endsWith("\\")),
    insertMention: (path: string) => insert(path, path.endsWith("/") || path.endsWith("\\"), true),
  };
}
