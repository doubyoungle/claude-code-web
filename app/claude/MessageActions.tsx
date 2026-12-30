"use client";

import { turnFields, type Tools, type Mode } from "./permission-mode";
import { useRef, useState, useLayoutEffect } from "react";
import { ForkIcon, PencilIcon, RefreshIcon } from "@/components/SidebarIcons";
import { Checkpoint } from "./Checkpoint";
import type { TaskInfo } from "./task-types";
import type { Message } from "./types";
import styles from "./MessageActions.module.css";

type Props = {
  id: string;
  cwd: string;
  busy: boolean;
  messages: Message[];
  index: number;
  trusted: boolean;
  model: string;
  effort: string;
  tools: Tools;
  permission: Mode;
  onOpen: (id: string) => Promise<void>;
  onTask: (task: TaskInfo) => void;
  onRestored: () => void;
};

async function post(path: string, body: object) {
  const res = await fetch("/api/claude" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-claude-web": "1", "x-claude-background": "1" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "操作失败");
  return data;
}

function replayText(message: Message, edited?: string) {
  if (edited !== undefined) return edited.trim();
  return message.text === "附件" && message.attachments?.length ? "" : message.text;
}

export function MessageActions(props: Props) {
  const { id, messages, index } = props;
  const message = messages[index];
  if (!id || !message?.uuid || messages[index + 1]?.uuid === message.uuid) return null;
  const next = messages[index + 1];
  if (message.role !== "user" && next && next.role !== "user" && !next.turnEnd) return null;
  return <Actions key={id + message.uuid} {...props} />;
}

function Actions({
  id,
  cwd,
  busy,
  messages,
  index,
  trusted,
  model,
  effort,
  tools,
  permission,
  onOpen,
  onTask,
  onRestored,
}: Props) {
  const message = messages[index];
  const user = message.role === "user";
  const [edit, setEdit] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const current = useRef(true);
  useLayoutEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, [id, message.uuid]);
  const uuid = message.uuid;
  if (!uuid) return null;

  let sourceIndex = index;
  while (sourceIndex >= 0 && messages[sourceIndex].role !== "user") sourceIndex--;
  const source = messages[sourceIndex];
  const unavailable = !!source?.attachmentsUnavailable;

  async function run(action: "fork" | "regenerate" | "edit") {
    if (pending || busy) return;
    const replay = action !== "fork";
    const target = replay ? messages[sourceIndex] : message;
    if (!target?.uuid) {
      setError("未找到对应的用户消息");
      return;
    }
    if (replay && target.attachmentsUnavailable) {
      setError("历史附件未完整载入，无法重放此消息。可以改为从此消息创建分支。");
      return;
    }
    setPending(true);
    setError("");
    const original = window.location.href;
    const valid = () => current.current && original === window.location.href;
    let branchId: string | null = null;
    let branched = false;
    try {
      const branch = await post("/session", {
        action: "fork",
        id,
        cwd,
        messageId: target.uuid,
        before: replay,
      });
      branchId = branch.id;
      branched = true;
      if (!valid()) return;
      const next = branch.id as string | null;
      if (replay) {
        const prompt = replayText(target, action === "edit" ? (edit ?? "") : undefined);
        const attachments = target.attachments ?? [];
        const { task }: { task: TaskInfo } = await post("", {
          id: next || undefined,
          cwd,
          prompt,
          attachments: attachments.length ? attachments : undefined,
          ...turnFields(trusted, model, effort, permission, tools, null),
        });
        if (!valid()) return;
        onTask(task);
        // Adoption changes the URL synchronously. Load this task’s base before waiting for live updates.
        await onOpen(task.id);
        return;
      }
      if (next && valid()) await onOpen(next);
    } catch (e) {
      if (valid()) {
        const reason = (e as Error).message;
        const prefix = branched && branchId ? "分支已创建，但发送失败：" : "";
        setError(reason.startsWith("分支已创建") ? reason : prefix + reason);
      }
    } finally {
      if (current.current) setPending(false);
    }
  }

  const disabled = busy || pending;
  const canSave = !!edit?.trim() || !!message.attachments?.length;
  return (
    <div className={styles.actions} data-role={message.role} data-message-actions={message.uuid}>
      {edit !== null ? (
        <div className={styles.editor}>
          <textarea
            aria-label="编辑消息"
            autoFocus
            disabled={disabled}
            value={edit}
            rows={4}
            onChange={(e) => setEdit(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.stopPropagation();
                setEdit(null);
              }
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSave && !disabled) {
                e.preventDefault();
                void run("edit");
              }
            }}
          />
          <span>
            {message.attachments?.length
              ? "保留原会话和 " +
                message.attachments.length +
                " 个附件，在新分支中发送；新分支不继承文件检查点。"
              : "保留原会话，在新分支中发送；新分支不继承文件检查点。"}
          </span>
          <button type="button" disabled={disabled} onClick={() => setEdit(null)}>
            取消
          </button>
          <button
            type="button"
            data-action="save-edit"
            disabled={disabled || !canSave}
            onClick={() => void run("edit")}
          >
            保存并发送
          </button>
        </div>
      ) : (
        <>
          {user ? (
            <button
              type="button"
              data-action="edit"
              title={unavailable ? "历史附件未完整载入，无法编辑并重放" : "在新分支中编辑并发送此消息"}
              disabled={disabled || unavailable}
              onClick={() => setEdit(replayText(message))}
            >
              <PencilIcon size={13} />
              编辑
            </button>
          ) : (
            <button
              type="button"
              data-action="regenerate"
              title={
                unavailable
                  ? "历史附件未完整载入，无法重新生成"
                  : "在新分支中重新发送上一条用户消息；新分支不继承文件检查点"
              }
              disabled={disabled || unavailable}
              onClick={() => void run("regenerate")}
            >
              <RefreshIcon size={13} />
              重新生成
            </button>
          )}
          <button
            type="button"
            data-action="fork"
            title="从此消息创建独立分支，保留到当前消息为止的历史"
            disabled={disabled}
            onClick={() => void run("fork")}
          >
            <ForkIcon size={13} />
            分支
          </button>
          {user && (
            <Checkpoint key={JSON.stringify([id, cwd, uuid])} id={id} cwd={cwd} uuid={uuid} busy={disabled} onRestored={onRestored} />
          )}
        </>
      )}
      {pending && <span role="status">正在创建分支…</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
