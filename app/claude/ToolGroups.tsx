"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";
import { ChevronIcon, SpinnerIcon } from "@/components/SidebarIcons";
import type { ClaudeTool, Message } from "./types";
import { defaultWebPreferences, type WebPreferences } from "./web-preferences";
import styles from "./ToolGroups.module.css";

type RenderRow = (message: Message, index: number) => ReactNode;

function groupable(message: Message, prefs: WebPreferences) {
  const tool = message.tool;
  // Never put approvals or live child-task controls behind the disclosure.
  return (
    tool &&
    tool.status !== "pending" &&
    (!prefs.showRunning || tool.status !== "running") &&
    (!prefs.showErrors || (tool.status !== "error" && tool.status !== "denied")) &&
    tool.agent?.status !== "running" &&
    !message.text &&
    !message.attachments?.length
  );
}

export function renderToolGroups(
  messages: Message[],
  renderRow: RenderRow,
  located: string,
  session: string,
  offset = 0,
  prefs = defaultWebPreferences,
) {
  if (!prefs.groupThreshold) return messages.map((m, i) => renderRow(m, offset + i));
  const rows: ReactNode[] = [];
  for (let start = 0; start < messages.length; ) {
    let end = start;
    while (end < messages.length && groupable(messages[end], prefs)) end++;
    if (end - start < prefs.groupThreshold) {
      rows.push(renderRow(messages[start], offset + start));
      start++;
      continue;
    }

    const rowOffset = offset + start;
    const group = messages.slice(start, end);
    const tools = group.map((message) => message.tool!);
    rows.push(
      <ToolGroup
        key={session + ":" + tools[0].id}
        tools={tools}
        reveal={!!located && tools.some((tool) => located === "tool:" + tool.id)}
        renderCards={() => group.map((message, i) => renderRow(message, rowOffset + i))}
      />,
    );
    start = end;
  }
  return rows;
}

function ToolGroup({
  tools,
  reveal,
  renderCards,
}: {
  tools: ClaudeTool[];
  reveal: boolean;
  renderCards: () => ReactNode;
}) {
  const [expanded, setExpanded] = useState(reveal);
  // Reopen an existing group before the parent measures the search target.
  useLayoutEffect(() => {
    if (reveal) setExpanded(true);
  }, [reveal]);

  const names = new Map<string, number>();
  let active = 0,
    failed = 0,
    denied = 0;
  for (const tool of tools) {
    names.set(tool.name, (names.get(tool.name) ?? 0) + 1);
    if (tool.status === "running") active++;
    if (tool.status === "error") failed++;
    if (tool.status === "denied") denied++;
  }
  const summary = [...names].map(([name, count]) => (count > 1 ? name + " × " + count : name)).join(" · ");

  return (
    <section className={styles.group} data-tool-group={tools.length}>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronIcon size={13} />
        <strong>{tools.length} 次工具调用</strong>
        <span className={styles.summary} title={summary}>
          {summary}
        </span>
        {active > 0 && (
          <span className={styles.active}>
            <SpinnerIcon size={13} />
            {active} 运行中
          </span>
        )}
        {failed > 0 && <span className={styles.error}>{failed} 失败</span>}
        {denied > 0 && <span>{denied} 拒绝</span>}
      </button>
      {expanded && <div className={styles.cards}>{renderCards()}</div>}
    </section>
  );
}
