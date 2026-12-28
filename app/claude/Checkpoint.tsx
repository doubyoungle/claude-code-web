"use client";
import { useEffect, useState, useRef } from "react";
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
// A missing acknowledgement is not evidence that a restore failed. Keep only
// the target ID so a reopened dialog checks disk state before offering a retry.
const outstanding = new Map<string, string>();
function pendingTarget(id: string) {
  try {
    return sessionStorage.getItem("checkpoint-pending:" + id) ?? outstanding.get(id);
  } catch {
    return outstanding.get(id);
  }
}
function rememberTarget(id: string, target?: string) {
  if (target) outstanding.set(id, target);
  else outstanding.delete(id);
  try {
    if (target) sessionStorage.setItem("checkpoint-pending:" + id, target);
    else sessionStorage.removeItem("checkpoint-pending:" + id);
  } catch {
    // Page memory still covers dialog closure when storage is disabled.
  }
}

async function post(url: string, body: object, signal: AbortSignal, timeout: number) {
  signal.throwIfAborted();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeout);
  const cancel = () => deadline.abort();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "x-claude-web": "1", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: deadline.signal,
    });
    const data = await response.json();
    signal.throwIfAborted();
    return { response, data };
  } catch (error) {
    if (deadline.signal.aborted) throw Error("检查点请求超时，请重试。");
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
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
  const [pending, setPending] = useState(false);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [id, cwd, uuid]);
  if (!id || !uuid) return null;
  function close() {
    operation.current?.abort();
    operation.current = null;
    setLoading(false);
    dialog.current?.close();
  }
  async function request(restore: boolean, target = selected, initial = false) {
    if (operation.current || busy || !target) return;
    const previous = pendingTarget(id);
    const point = previous ?? target;
    const controller = new AbortController();
    const signal = controller.signal;
    operation.current = controller;
    setPending(!!previous);
    setLoading(true);
    setNotice(previous ? "上次回滚结果待确认，正在核对工作区。" : "");
    setPreview(undefined);
    setSelected(point);
    if (initial) {
      dialog.current?.showModal();
      setTimeline([]);
    }
    const call = (action: "timeline" | "preview" | "restore") =>
      post(
        "/api/claude/checkpoint",
        {
          id,
          cwd,
          uuid: point,
          action,
          confirm: action === "restore" ? preview?.fingerprint : undefined,
        },
        signal,
        action === "timeline" ? 15000 : 35000,
      );
    const finish = () => {
      rememberTarget(id);
      setPending(false);
    };
    try {
      const registration = await post("/api/cwd/validate", { cwd }, signal, 10000);
      if (!registration.response.ok) throw Error("项目目录不可用");
      if (initial && !previous) {
        const listing = await call("timeline");
        if (listing.response.ok) setTimeline(listing.data.timeline ?? []);
      }
      if (restore && !previous) {
        rememberTarget(id, point);
        setPending(true);
        setNotice("回滚已提交，结果待确认。关闭窗口不会取消已提交的回滚。");
        // Do not replay a restore on network failure. A read-only dry run below
        // can establish remaining differences, not which process changed them.
        const result = await call("restore").catch(() => null);
        signal.throwIfAborted();
        if (result?.response.ok && result.data?.canRewind === true) {
          finish();
          const skipped = result.data.skippedLinks ?? result.data.skippedForFailedBackup ?? 0;
          setNotice(
            skipped
              ? "已执行回滚，但跳过 " + skipped + " 个文件（链接或备份保护），请核对工作区。"
              : "已执行文件回滚，请核对工作区。",
          );
          onRestored?.();
          return;
        }
        if (result && result.response.status >= 400 && result.response.status < 500) {
          finish();
          throw Error(result.data.error || "检查点不可用");
        }
        setNotice("回滚结果待确认，正在重新核对工作区。");
      }
      const { response, data } = await call("preview");
      if (!response.ok || !data?.filesChanged) throw Error(data?.error || "检查点不可用");
      if (previous || restore) {
        finish();
        onRestored?.();
        setNotice(
          data.skippedForFailedBackup
            ? "回滚结果未能确认，部分文件缺少备份，请核对工作区。"
            : data.filesChanged.length
              ? "已重新核对，仍有 " + data.filesChanged.length + " 个文件与检查点不同。请检查后重新预览。"
              : "已重新核对，当前没有可回滚的文件变更。",
        );
      } else if (!data.filesChanged.length)
        setNotice(data.skippedForFailedBackup ? "备份失败，无法恢复这些文件。" : "没有可回滚的文件变更。");
      else setPreview(data);
    } catch (e) {
      if (!signal.aborted) setNotice((pendingTarget(id) ? "回滚结果待确认。" : "") + (e as Error).message);
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setLoading(false);
      }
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
          e.preventDefault();
          close();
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
                  disabled={busy || loading || pending}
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
          {loading && !pending && <p>正在处理检查点…</p>}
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
            <button type="button" className="project-trust-button" onClick={close}>
              {preview ? "取消" : "关闭"}
            </button>
            {pending && !loading && (
              <button
                className="project-trust-button"
                type="button"
                disabled={busy}
                onClick={() => void request(false)}
              >
                重新核对
              </button>
            )}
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
