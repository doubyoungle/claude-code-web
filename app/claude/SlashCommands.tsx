"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useEnterSendMode } from "@/hooks/useEnterSendMode";
import { useTokenMenu } from "@/hooks/useTokenMenu";
import type { ProjectCatalog, SlashCommandInfo } from "@/lib/composer-slash-commands";
import {
  filterSlashCommands,
  buildSlashCommandLayout,
  failedCatalog,
  resolveSlashPrompt,
  slashMatchRank,
  slashCommandName,
  slashSubmissionState,
  canSendDirectCliCommand,
} from "@/lib/composer-slash-commands";
import styles from "./SlashCommands.module.css";

const local: SlashCommandInfo[] = Object.entries({
  new: "新建会话",
  clear: "清空当前对话，保留原会话",
  resume: "选择历史会话",
  model: "选择模型，或输入模型名称",
  effort: "选择推理强度",
  plan: "切换计划模式",
  context: "查看上下文用量",
  terminal: "打开终端",
  tasks: "查看后台任务",
  help: "查看命令说明",
}).map(([name, description]) => ({ name, description, source: "extension" }));
const localNames = new Set(local.map((item) => item.name));
const labels = {
  extension: "Web 本地",
  prompt: "Claude Code CLI",
  skill: "Skills · 技能",
  custom: "自定义命令",
  plugin: "Plugins · 插件",
  mcp: "MCP",
  unknown: "其他来源",
};

interface Props {
  cwd: string;
  sessionId: string;
  trusted: boolean;
  draft: string;
  setDraft: (value: string) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  disabled: boolean;
  onNotice: (message: string) => void;
  onLocal: (name: string, args: string) => void;
}

export function useSlashCommands({
  cwd,
  sessionId,
  trusted,
  draft,
  setDraft,
  input,
  disabled,
  onLocal,
  onNotice,
}: Props) {
  const sendMode = useEnterSendMode();
  const panel = useRef<HTMLDivElement>(null);
  const [catalog, setCatalog] = useState<ProjectCatalog>();
  const [blocked, setBlocked] = useState<{ cwd: string; sessionId: string; draft: string }>();
  const matchesBlocked = blocked?.cwd === cwd && blocked.sessionId === sessionId && blocked.draft === draft;
  if (blocked && !matchesBlocked) setBlocked(undefined);
  if (catalog && (!trusted || cwd !== catalog.cwd)) setCatalog(undefined);
  const name = draft.slice(1).toLowerCase();
  const exactAlias = trusted && catalog?.cwd === cwd && catalog.commands.some((c) => c.name === name);
  const query =
    !disabled && /^\/[^/\s]*$/.test(draft)
      ? !exactAlias && "auto-compact".startsWith(name)
        ? name.replace(/^auto-/, "auto")
        : name
      : null;
  const data = trusted && cwd === catalog?.cwd ? catalog : undefined;
  const entries = [...local, ...(data?.commands ?? [])];
  const { groups, commands } = buildSlashCommandLayout(
    query === null ? [] : filterSlashCommands(entries, query),
    query ?? "",
  );
  const { open, index, select, close } = useTokenMenu(
    query === null ? null : cwd + "\n" + query,
    commands.length,
  );

  const draftCommand = slashCommandName(draft);
  const discover = open || (!disabled && !!draftCommand && !localNames.has(draftCommand));
  useEffect(() => {
    if (!discover || !trusted || !cwd) return;
    const delay = data ? Math.max(0, data.expires - Date.now()) : 100;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const registration = await fetch("/api/cwd/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd }),
          signal: controller.signal,
        });
        if (!registration.ok) throw Error("项目目录不可用");
        const response = await fetch("/api/claude/commands", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-claude-web": "1" },
          body: JSON.stringify({ cwd, trusted }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const { commands }: { commands: SlashCommandInfo[] } = await response.json();
        if (!controller.signal.aborted)
          setCatalog({
            cwd,
            commands: commands.filter((c) => !localNames.has(c.name) && !localNames.has(c.aliasOf ?? "")),
            error: false,
            expires: Date.now() + 30000,
          });
      } catch {
        if (!controller.signal.aborted) setCatalog(failedCatalog(cwd, data));
      }
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [cwd, data, discover, trusted]);

  useEffect(() => {
    if (!open) return;
    function dismiss(e: PointerEvent) {
      if (e.target !== input.current && !panel.current?.contains(e.target as Node)) close();
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [input, open, close]);

  useEffect(() => {
    if (open) panel.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, index, query]);

  function complete(name: string) {
    setDraft("/" + name + " ");
    input.current?.focus();
  }
  const submissionState = slashSubmissionState(draft, data, trusted);
  const blockedSubmission = matchesBlocked && submissionState !== "ready";
  function resolvePrompt(prompt: string, direct = false) {
    if (direct) {
      return blockedSubmission && submissionState === "failed" && canSendDirectCliCommand(prompt) ? prompt : "";
    }
    const state = slashSubmissionState(prompt, data, trusted);
    if (state !== "ready") {
      setBlocked({ cwd, sessionId, draft });
      if (state === "untrusted") onNotice("请先信任项目以载入 Claude Code 命令");
      return "";
    }
    setBlocked(undefined);
    const name = slashCommandName(prompt);
    return name && localNames.has(name) ? prompt : resolveSlashPrompt(prompt, data) ?? "";
  }
  function retryCatalog() {
    setCatalog((current) => current && { ...current, expires: 0 });
  }
  function dismissBlocked() {
    setBlocked(undefined);
    input.current?.focus();
  }
  function handleSubmit(prompt: string) {
    const match = prompt.trim().match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match || !localNames.has(match[1])) return false;
    if (match[1] === "help") {
      setDraft("/");
      input.current?.focus();
    } else {
      setDraft("");
      onLocal(match[1], match[2] ?? "");
    }
    return true;
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || e.nativeEvent.isComposing || e.keyCode === 229) return false;
    const key = e.key;
    if (key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return true;
    }
    if (e.shiftKey || e.altKey || !commands.length || (key === "Enter" && draft === "/reset")) return false;
    if (key === "Tab" || key === "Enter") {
      if (
        key === "Enter" &&
        ((sendMode === "ctrlEnter" && !e.ctrlKey && !e.metaKey) ||
          slashMatchRank(commands[index], query ?? "") === 0)
      )
        return false;
      e.preventDefault();
      complete(commands[index].name);
      return true;
    }
    if (!key.startsWith("Arrow") || e.ctrlKey || e.metaKey) return false;
    e.preventDefault();
    if (key === "ArrowLeft" || key === "ArrowRight") {
      select(Math.min(commands.length - 1, Math.max(0, index + (key === "ArrowLeft" ? -1 : 1))));
    } else {
      const cards = panel.current?.querySelectorAll<HTMLButtonElement>("button");
      const current = cards?.[index];
      if (current) {
        let best = Infinity;
        cards?.forEach((card, i) => {
          const delta = (card.offsetTop - current.offsetTop) * (key === "ArrowUp" ? -1 : 1);
          if (delta <= 0) return;
          const score = delta * 100 + Math.abs(card.offsetLeft - current.offsetLeft);
          if (score < best) {
            best = score;
            select(i);
          }
        });
      }
    }
    return true;
  }
  const menu = open && (
    <div className={styles.panel} ref={panel}>
      <header>
        <span>Slash 命令 · {commands.length}</span>
        <span>Tab / Enter 补全</span>
      </header>
      <div role="listbox" aria-label="Slash 命令" className={styles.body}>
        {!trusted ? (
          <p>信任项目后可加载 Claude Code 命令与技能</p>
        ) : !data ? (
          <p>正在加载 Claude Code 命令…</p>
        ) : data.error ? (
          <p>{data.commands.length ? "命令刷新失败，暂用上次结果" : "Claude Code 命令加载失败"}</p>
        ) : null}
        {!commands.length && (!trusted || data) && <p>未找到匹配的命令</p>}
        {groups.map(({ source, items }) => (
          <section key={source} role="group" aria-label={labels[source]}>
            <div className={styles.title}>
              {labels[source]}
              <span>{items.length}</span>
            </div>
            <div className={styles.grid}>
              {items.map(({ command, index: i }) => (
                <button
                  key={command.name}
                  type="button"
                  role="option"
                  aria-selected={i === index}
                  title={command.description}
                  tabIndex={-1}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => select(i)}
                  onClick={() => complete(command.name)}
                >
                  <code>/{command.name}</code>
                  <span>{command.description}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
  return {
    menu, onKeyDown, handleSubmit, resolvePrompt, retryCatalog, dismissBlocked,
    blockedSubmission: blockedSubmission && (submissionState === "failed" || submissionState === "loading")
      ? submissionState
      : undefined,
    canSendDirect: !disabled && canSendDirectCliCommand(draft),
  };
}
