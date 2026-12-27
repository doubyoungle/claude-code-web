"use client";

import dynamic from "next/dynamic";
import { memo, useEffect, useState, useRef } from "react";
import { CheckIcon, ChevronIcon, CopyIcon, SpinnerIcon } from "@/components/SidebarIcons";
import { FileText } from "@/components/HighlightedText";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useFoldInPlace } from "@/hooks/useFoldInPlace";
import { stripAnsi } from "@/lib/ansi";
import { copyText } from "@/lib/clipboard";
import { editPreviewFile } from "@/lib/edit-preview";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tool-call-expansion";
import { toolFieldsOfInput, toolInputPreview } from "@/lib/tool-fields";
import type { ClaudeTool, Message } from "./types";
import { useWebPreferences } from "./web-preferences";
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
  const [result, setResult] = useState<{ label: string }>();
  const feedback = result?.label;
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), 1600);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <button
      className={styles.copy}
      type="button"
      title={feedback || label}
      aria-label={feedback || label}
      onClick={() =>
        void copyText(text).then(
          () => setResult({ label: "已复制" }),
          () => setResult({ label: "复制失败" }),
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
  const { toolOutputLimit } = useWebPreferences();
  const [full, setFull] = useState(false);
  const result = name === "Bash" && output ? stripAnsi(output) : output;
  const clipped = !!result && toolOutputLimit > 0 && result.length > toolOutputLimit;
  const outputPreview = clipped && !full ? result.slice(0, toolOutputLimit) : result;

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
            {clipped && (
              <button type="button" className={styles.more} onClick={() => setFull(!full)}>
                {full ? "收起结果" : "显示全部结果"}
              </button>
            )}
            {result && <Copy label="复制结果" text={result} />}
          </div>
          <pre>
            {!outputPreview ? (
              "无输出"
            ) : name === "Read" && tool.status === "done" ? (
              <FileText text={outputPreview} path={path} />
            ) : (
              outputPreview
            )}
          </pre>
        </div>
      )}
    </>
  );
}

type CardProps = { tool: ClaudeTool; session?: string; cwd?: string; runId?: string };

function AgentConversation({ tool, session, cwd, runId }: CardProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<Message[]>([]);
  const [notice, setNotice] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const agentId = tool.agent?.id;
  const running = !!runId && tool.agent?.status === "running" && !!agentId && agentId !== tool.id;
  const headers = { "x-claude-web": "1", "Content-Type": "application/json" };
  useEffect(() => {
    if (!open || !agentId || agentId === tool.id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const res = await fetch("/api/claude/subagent", {
          method: "POST",
          signal: controller.signal,
          headers: { "x-claude-web": "1", "Content-Type": "application/json" },
          body: JSON.stringify({ id: session, cwd, agentId, action: "history" }),
        });
        if (!res.ok) throw Error();
        const data = await res.json();
        if (!controller.signal.aborted) setHistory(data.messages);
      } catch {
        // Native sidechain files can appear after the first task event.
      } finally {
        if (!controller.signal.aborted && running) timer = setTimeout(load, 2500);
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [session, cwd, agentId, open, running, refresh, tool.id]);
  async function control(action: "stop" | "background") {
    if (waiting || !running) return;
    if (action === "stop" && !window.confirm("仅停止这个子代理？已执行的操作不会撤销。")) return;
    setWaiting(true);
    try {
      const res = await fetch("/api/claude/subagent", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: session, cwd, agentId, runId, toolId: tool.id, action }),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      setNotice(action === "stop" ? "已请求停止子代理" : "已转入后台，任务仍由当前会话管理");
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setWaiting(false);
    }
  }
  const prompt = typeof tool.input.prompt === "string" ? tool.input.prompt : "";
  const live = new Map(tool.children?.map((t) => [t.id, t]));
  const rows: Message[] = history.length ? history : prompt ? [{ role: "user", text: prompt }] : [];
  const seen = new Set(rows.map((row) => row.tool?.id));
  return (
    <>
      <button
        className={styles.agentButton}
        type="button"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        查看子代理对话
      </button>
      <dialog
        ref={dialog}
        className={styles.conversation}
        aria-label="子代理对话"
        onClose={() => {
          setOpen(false);
          setHistory([]);
          setNotice("");
        }}
      >
        {open && (
          <>
            <header>
              <strong>
                子代理对话 · {tool.agent ? agentStates[tool.agent.status] : states[tool.status]}
              </strong>
              <button type="button" onClick={() => setRefresh((v) => v + 1)}>
                刷新
              </button>
              <button type="button" onClick={() => dialog.current?.close()}>
                关闭
              </button>
            </header>
            <section>
              {tool.agent?.progress && <p>{tool.agent.progress}</p>}
              {!history.length && <p role="status">尚无独立记录，显示委托内容和已有工具结果。</p>}
              {rows.map((row, index) =>
                row.tool ? (
                  <ToolCard
                    key={row.tool.id}
                    tool={live.get(row.tool.id) ?? row.tool}
                    session={session}
                    cwd={cwd}
                    runId={runId}
                  />
                ) : (
                  <article key={index}>
                    <b>{row.role === "user" ? "委托" : "子代理"}</b>
                    <pre>{row.text}</pre>
                  </article>
                ),
              )}
              {tool.children
                ?.filter((child) => !seen.has(child.id))
                .map((child) => (
                  <ToolCard key={child.id} tool={child} session={session} cwd={cwd} runId={runId} />
                ))}
              {tool.output && (
                <details open={!history.length}>
                  <summary>返回主会话的结果</summary>
                  <pre>{tool.output}</pre>
                </details>
              )}
            </section>
            {(running || notice) && (
              <footer>
                <span role="status">{notice}</span>
                {running && (
                  <>
                    {!tool.agent?.background && (
                      <button type="button" disabled={waiting} onClick={() => void control("background")}>
                        转入后台
                      </button>
                    )}
                    <button type="button" disabled={waiting} onClick={() => void control("stop")}>
                      停止子代理
                    </button>
                  </>
                )}
              </footer>
            )}
          </>
        )}
      </dialog>
    </>
  );
}

export const ToolCard = memo(function ToolCard({ tool, session, cwd, runId }: CardProps) {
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
          {session && cwd && (
            <AgentConversation
              key={session + tool.agent?.id}
              tool={tool}
              session={session}
              cwd={cwd}
              runId={runId}
            />
          )}
          {tool.agent?.progress && <div className={styles.path}>{tool.agent.progress}</div>}
          {agentMeta.length > 0 && <div className={styles.path}>{agentMeta.join(" · ")}</div>}
          {tool.agent?.error && <div className={styles.path}>{tool.agent.error}</div>}
          {tool.children?.map((child) => (
            <ToolCard key={child.id} tool={child} session={session} cwd={cwd} runId={runId} />
          ))}
        </div>
      )}
      {expanded && <Details tool={tool} />}
    </div>
  );
});
