"use client";
import { useState, useRef } from "react";
import type { RewindFilesResult } from "@anthropic-ai/claude-agent-sdk";

import { editPreviewFile } from "@/lib/edit-preview";
import { PatchDiffFiles } from "@/components/MessageView";
import styles from "./Checkpoint.module.css";

type Diff = { path: string; oldText: string; newText: string; remove: boolean };
type Point = { uuid: string; title: string; timestamp?: string; tracked: number };
type Preview = RewindFilesResult & { fingerprint: string; diffs?: (Diff | null)[] };
function FileDiff({ path, diff }: { path: string; diff?: Diff | null }) {
  const [open, setOpen] = useState(false);
  const file = diff && open ? editPreviewFile(diff) : null;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {diff?.remove ? "删除 · " : ""}
        {path}
      </summary>
      {!diff ? (
        <p>无可靠文本预览。仅展示前 12 个文件中项目内有备份记录、单侧不超过 96 KiB 的常规文本。</p>
      ) : file ? (
        <PatchDiffFiles files={[file]} layout="stacked" />
      ) : (
        <p>无可见文本差异</p>
      )}
    </details>
  );
}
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
  const [timeline, setTimeline] = useState<Point[]>([]);
  const [selected, setSelected] = useState(uuid);
  if (!id || !uuid) return null;
  async function request(restore: boolean, target = selected, initial = false) {
    if (loading || busy) return;
    setLoading(true);
    setNotice("");
    setPreview(undefined);
    setSelected(target);
    if (initial) {
      dialog.current?.showModal();
      setTimeline([]);
    }
    try {
      const registration = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      if (!registration.ok) throw Error("项目目录不可用");
      const call = (action: string) =>
        fetch("/api/claude/checkpoint", {
          method: "POST",
          headers: { "x-claude-web": "1", "Content-Type": "application/json" },
          body: JSON.stringify({
            id,
            cwd,
            uuid: target,
            action,
            confirm: restore ? preview?.fingerprint : undefined,
          }),
        });
      if (initial) {
        const listing = await call("timeline");
        if (listing.ok) setTimeline((await listing.json()).timeline ?? []);
      }
      const res = await call(restore ? "restore" : "preview");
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
        onClick={() => void request(false, uuid, true)}
      >
        代码回滚
      </button>
      <dialog
        ref={dialog}
        onCancel={(e) => {
          if (loading) e.preventDefault();
        }}
        className={styles.dialog}
      >
        <div className={styles.body}>
          <h2 className="project-trust-title">Claude Code 文件检查点</h2>
          {timeline.length > 0 && (
            <nav aria-label="文件检查点时间线">
              {[...timeline].reverse().map((point) => (
                <button
                  key={point.uuid}
                  type="button"
                  aria-current={selected === point.uuid}
                  disabled={busy || loading}
                  onClick={() => void request(false, point.uuid)}
                >
                  <small>
                    {point.timestamp ? new Date(point.timestamp).toLocaleString() : "检查点"} · 跟踪{" "}
                    {point.tracked} 个文件
                  </small>
                  <span>{point.title || "附件"}</span>
                </button>
              ))}
            </nav>
          )}
          {loading && <p>正在处理检查点…</p>}
          {notice && <p role="status">{notice}</p>}
          {preview && (
            <>
              <p>
                将文件恢复到所选检查点（发送消息前），红色为当前内容，绿色为恢复内容，对话历史保持不变。下列文件可能被覆盖或删除，包括之后的修改。未被检查点跟踪的改动不会回滚。
              </p>
              <p>符号链接、跨会话恢复或备份失败的文件可能被跳过，完成后以结果为准。</p>
              <p>
                {preview.filesChanged?.length} 个文件　+{preview.insertions ?? 0} / −{preview.deletions ?? 0}
              </p>
              <section className={styles.files}>
                {preview.filesChanged?.map((path, index) => (
                  <FileDiff key={path} path={path} diff={preview.diffs?.[index]} />
                ))}
              </section>
              {!!preview.skippedForFailedBackup && (
                <p>{preview.skippedForFailedBackup} 个文件的备份失败，预计会被跳过。</p>
              )}
            </>
          )}
          <div className={styles.actions}>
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
