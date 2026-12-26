"use client";

import dynamic from "next/dynamic";
import { memo, useEffect, useState } from "react";
import { CheckIcon, ChevronIcon, CopyIcon, SpinnerIcon } from "@/components/SidebarIcons";
import { FileText } from "@/components/HighlightedText";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useFoldInPlace } from "@/hooks/useFoldInPlace";
import { stripAnsi } from "@/lib/ansi";
import { copyText } from "@/lib/clipboard";
import { editPreviewFile } from "@/lib/edit-preview";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tool-call-expansion";
import { toolFieldsOfInput, toolInputPreview } from "@/lib/tool-fields";
import type { ClaudeTool } from "./types";
import styles from "./ToolCard.module.css";

// Load the shared diff renderer only for an expanded Edit.
const PatchDiffFiles = dynamic(() => import("@/components/MessageView").then((m) => m.PatchDiffFiles));

const states = {
  running: "执行中",
  pending: "等待审批",
  done: "已完成",
  error: "失败",
  denied: "已拒绝",
};
const agentStates = {
  running: "运行中",
  paused: "已暂停",
  completed: "已完成",
  failed: "失败",
  stopped: "已停止",
};

function Copy({ label, text }: { label: string; text: string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 1600);
    return () => clearTimeout(timer);
  }, [feedback]);
  return (
    <button
      className={styles.copy}
      type="button"
      title={feedback || label}
      aria-label={feedback || label}
      onClick={() =>
        void copyText(text).then(
          () => setFeedback("已复制"),
          () => setFeedback("复制失败"),
        )
      }
    >
      {feedback === "已复制" ? <CheckIcon /> : feedback || <CopyIcon />}
    </button>
  );
}

function Details({ tool }: { tool: ClaudeTool }) {
  const mobile = useIsMobile();
  const { name, input, output } = tool;
  const path = typeof input.file_path === "string" ? input.file_path : "";
  const preview =
    name === "Edit"
      ? editPreviewFile({
          path,
          oldText: input.old_string,
          newText: input.new_string,
        })
      : null;
  const write = name === "Write" && typeof input.content === "string" ? input.content : null;
  const command = name === "Bash" && typeof input.command === "string" ? input.command : null;
  const json = JSON.stringify(input, null, 2);
  const fields = toolFieldsOfInput(input);
  const result = name === "Bash" && output ? stripAnsi(output) : output;

  return (
    <>
      <div className={styles.section}>
        <div className={styles.label}>
          {preview
            ? input.replace_all
              ? "替换预览 · 全部匹配项"
              : "替换预览"
            : write !== null
              ? "写入内容"
              : "调用参数"}
          <Copy
            label={command !== null ? "复制命令" : write !== null ? "复制写入内容" : "复制参数"}
            text={command ?? write ?? json}
          />
        </div>
        {preview ? (
          <>
            <PatchDiffFiles files={[preview]} layout={mobile ? "stacked" : "split"} />
            <details className={styles.args}>
              <summary>完整参数</summary>
              <pre>{json}</pre>
            </details>
          </>
        ) : write !== null ? (
          <>
            <div className={styles.path}>{path}</div>
            <pre>
              <FileText text={write} path={path} />
            </pre>
          </>
        ) : fields ? (
          <dl className={styles.fields}>
            {fields.map(({ key, value }) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <pre>{json}</pre>
        )}
      </div>
      {(result !== undefined || tool.status === "done") && (
        <div className={styles.section}>
          <div className={styles.label}>
            执行结果
            {result && <Copy label="复制结果" text={result} />}
          </div>
          <pre>
            {!result ? (
              "无输出"
            ) : name === "Read" && tool.status === "done" ? (
              <FileText text={result} path={path} />
            ) : (
              result
            )}
          </pre>
        </div>
      )}
    </>
  );
}

export const ToolCard = memo(function ToolCard({ tool }: { tool: ClaudeTool }) {
  const key = "claude:" + tool.id;
  const [expanded, setExpanded] = useState(() => isToolCallExpanded(key));
  const { ref, holdPlace } = useFoldInPlace<HTMLDivElement>(expanded);
  const state =
    tool.status === "denied" || tool.status === "error"
      ? "error"
      : tool.status === "done"
        ? "done"
        : "pending";
  const name = tool.name.toLowerCase();
  const agent = name === "agent" || name === "task";
  const count = Math.max(tool.agent?.calls ?? 0, tool.children?.length ?? 0);
  const summary = agent
    ? String(tool.input.description ?? tool.agent?.progress ?? tool.input.prompt ?? "")
    : toolInputPreview(tool.input, null, name === "glob" ? "find" : name);
  const agentMeta =
    agent && tool.agent
      ? [
          tool.agent.type,
          tool.agent.depth ? "深度 " + tool.agent.depth : "",
          tool.agent.tokens !== undefined ? tool.agent.tokens.toLocaleString() + " tokens" : "",
          tool.agent.duration !== undefined ? (tool.agent.duration / 1000).toFixed(1) + " 秒" : "",
        ].filter(Boolean)
      : [];

  return (
    <div
      className={styles.card}
      data-transcript-card=""
      data-tool-state={state}
      data-claude-status={tool.status}
    >
      <div ref={ref} className={`transcript-card-header ${expanded ? "is-open" : ""}`}>
        <button
          type="button"
          className={styles.header}
          aria-expanded={expanded}
          onClick={() => {
            if (expanded) holdPlace();
            setToolCallExpanded(key, !expanded);
            setExpanded(!expanded);
          }}
        >
          <span className={styles.name} title={tool.name}>
            {agent ? "子代理 · " + String(tool.input.subagent_type ?? "Agent") : tool.name}
          </span>
          <span className={styles.summary} dir="auto">
            {summary}
          </span>
          {agent && count > 0 && <span className={styles.state}>{count} 次调用</span>}
          {tool.status === "running" && tool.agent?.status !== "paused" && <SpinnerIcon />}
          <span className={styles.state}>
            {agent && tool.agent ? agentStates[tool.agent.status] : states[tool.status]}
          </span>
          <ChevronIcon size={12} className={styles.arrow} />
        </button>
      </div>
      {expanded && agent && (
        <div className={styles.nested}>
          {tool.agent?.progress && <div className={styles.path}>{tool.agent.progress}</div>}
          {agentMeta.length > 0 && <div className={styles.path}>{agentMeta.join(" · ")}</div>}
          {tool.agent?.error && <div className={styles.path}>{tool.agent.error}</div>}
          {tool.children?.map((child) => (
            <ToolCard key={child.id} tool={child} />
          ))}
        </div>
      )}
      {expanded && <Details tool={tool} />}
    </div>
  );
});
