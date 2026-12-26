"use client";
import { useState, useRef } from "react";
import type { RewindFilesResult } from "@anthropic-ai/claude-agent-sdk";

type Preview = RewindFilesResult & { fingerprint: string };
export function Checkpoint({
  id,
  cwd,
  uuid,
  busy,
  onRestored,
}: {
  id: string;
  cwd: string;
  uuid?: string;
  busy: boolean;
  onRestored?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [notice, setNotice] = useState("");
  if (!id || !uuid) return null;
  async function request(restore: boolean) {
    if (loading || busy) return;
    setLoading(true);
    setNotice("");
    setPreview(undefined);
    if (!restore) dialog.current?.showModal();
    try {
      const res = await fetch("/api/claude/checkpoint", {
        method: "POST",
        headers: { "x-claude-web": "1", "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          cwd,
          uuid,
          action: restore ? "restore" : "preview",
          confirm: restore ? preview?.fingerprint : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "检查点不可用");
      if (restore) {
        const skipped = data.skippedLinks ?? data.skippedForFailedBackup ?? 0;
        setNotice(
          skipped
            ? "已执行回滚，但跳过 " + skipped + " 个文件（链接或备份保护），请核对工作区。"
            : "已执行文件回滚，请核对工作区。",
        );
        onRestored?.();
      } else if (!data.filesChanged?.length)
        setNotice(data.skippedForFailedBackup ? "备份失败，无法恢复这些文件。" : "没有可回滚的文件变更。");
      else setPreview(data);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={busy || loading}
        title="预览此消息之前的文件检查点"
        onClick={() => void request(false)}
      >
        代码回滚
      </button>
      <dialog
        ref={dialog}
        onCancel={(e) => {
          if (loading) e.preventDefault();
        }}
        style={{
          margin: "auto",
          background: "transparent",
          color: "var(--text)",
          maxWidth: "min(90vw,560px)",
          whiteSpace: "normal",
          fontSize: 14,
        }}
      >
        <div className="project-trust-card">
          <h2 className="project-trust-title">Claude Code 文件检查点</h2>
          {loading && <p>正在处理检查点…</p>}
          {notice && <p role="status">{notice}</p>}
          {preview && (
            <>
              <p>
                将文件恢复到发送此消息前的状态，对话历史保持不变。下列文件可能被覆盖或删除，包括之后的修改。未被检查点跟踪的改动不会回滚。
              </p>
              <p>符号链接、跨会话恢复或备份失败的文件可能被跳过，完成后以结果为准。</p>
              <p>
                {preview.filesChanged?.length} 个文件　+{preview.insertions ?? 0} / −{preview.deletions ?? 0}
              </p>
              <ul style={{ overflow: "auto", maxHeight: "36vh", overflowWrap: "anywhere" }}>
                {preview.filesChanged?.map((path) => (
                  <li key={path}>
                    <code>{path}</code>
                  </li>
                ))}
              </ul>
              {!!preview.skippedForFailedBackup && (
                <p>{preview.skippedForFailedBackup} 个文件的备份失败，预计会被跳过。</p>
              )}
            </>
          )}
          <div className="project-trust-actions">
            <button
              type="button"
              className="project-trust-button"
              disabled={loading}
              onClick={() => dialog.current?.close()}
            >
              {preview ? "取消" : "关闭"}
            </button>
            {preview && (
              <button
                className="project-trust-button"
                style={{ color: "var(--danger)" }}
                type="button"
                disabled={busy || loading}
                onClick={() => void request(true)}
              >
                确认回滚文件
              </button>
            )}
          </div>
        </div>
      </dialog>
    </>
  );
}
