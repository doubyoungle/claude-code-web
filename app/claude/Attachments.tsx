"use client";

import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { ImagePreview } from "@/components/ImagePreview";
import { CloseIcon, FileIcon } from "@/components/SidebarIcons";
import { readImageFile } from "@/lib/composer-images";
import { attachmentLimit, attachmentType, maxFiles, maxTotal } from "./attachment-content.mjs";
import type { ClaudeAttachment } from "./types";
import styles from "./Attachments.module.css";

export function MessageAttachments({
  files,
  remove,
}: {
  files?: ClaudeAttachment[];
  remove?: (index: number) => void;
}) {
  if (!files?.length) return null;
  return (
    <div className={styles.row}>
      {files.map(({ name, data, mimeType }, i) => {
        const src = "data:" + mimeType + ";base64," + data;
        return (
          <div className={styles.item} key={i} title={name}>
            {mimeType.startsWith("image/") ? (
              <ImagePreview src={src} alt={name}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={name} loading="lazy" />
              </ImagePreview>
            ) : (
              <a href={src} download={name}>
                <FileIcon />
                <span>{name}</span>
              </a>
            )}
            {remove && (
              <button
                type="button"
                className={styles.remove}
                aria-label={"移除 " + name}
                onClick={() => remove(i)}
              >
                <CloseIcon />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

type Draft = { files: ClaudeAttachment[]; loading?: boolean; error?: string };
function fileList(transfer: DataTransfer) {
  if (transfer.files.length) return Array.from(transfer.files);
  return Array.from(transfer.items).flatMap((item) => item.getAsFile() ?? []);
}

export function useAttachments(draftKey: string, busy = false) {
  const picker = useRef<HTMLInputElement>(null);
  const reading = useRef(new Set<string>());
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map());
  const [dragging, setDragging] = useState(false);
  const { files, loading = false, error } = drafts.get(draftKey) ?? { files: [] };
  function update(next?: Draft) {
    setDrafts((prev) => {
      const copy = new Map(prev);
      if (next) copy.set(draftKey, next);
      else copy.delete(draftKey);
      return copy;
    });
  }
  async function add(incoming: File[]) {
    if (!incoming.length || busy || reading.current.has(draftKey)) return;
    reading.current.add(draftKey);
    update({ files, loading: true });
    try {
      if (files.length + incoming.length > maxFiles) throw Error("单次最多发送 10 个附件");
      const bytes = files.reduce(
        (n, f) => n + (f.data.length * 3) / 4 - (f.data.endsWith("==") ? 2 : f.data.endsWith("=") ? 1 : 0),
        0,
      );
      if (incoming.reduce((n, f) => n + f.size, bytes) > maxTotal) throw Error("附件总大小不能超过 10 MiB");
      const next = [...files];
      for (const file of incoming) {
        const mimeType = attachmentType(new Uint8Array(await file.arrayBuffer()));
        if (!mimeType) throw Error("支持 PNG、JPEG、GIF、WebP、PDF 和 512 KiB 以内的 UTF-8 文本");
        const issue = attachmentLimit(mimeType, file.size);
        if (issue) throw Error(issue);
        const { data } = await readImageFile(file, mimeType);
        next.push({
          name:
            file.name
              .replace(/[\\/\r\n]/g, "_")
              .trim()
              .slice(0, 255) || "附件",
          mimeType,
          data,
        });
      }
      update({ files: next });
    } catch (e) {
      update({ files, error: e instanceof Error ? e.message : "附件读取失败" });
    } finally {
      reading.current.delete(draftKey);
    }
  }
  return {
    files,
    loading,
    clear: () => update(),
    replace: (files: ClaudeAttachment[]) => update({ files }),
    onPaste(event: ClipboardEvent) {
      const pasted = fileList(event.clipboardData);
      if (!pasted.length) return;
      event.preventDefault();
      void add(pasted);
    },
    dropProps: {
      onDragOver(event: DragEvent) {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = busy || loading ? "none" : "copy";
        setDragging(!busy && !loading);
      },
      onDragLeave(event: DragEvent) {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
          setDragging(false);
      },
      onDrop(event: DragEvent) {
        setDragging(false);
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        void add(fileList(event.dataTransfer));
      },
    },
    button: (
      <>
        <input
          key={draftKey}
          ref={picker}
          type="file"
          hidden
          multiple
          onChange={(event) => {
            void add(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
        <button
          type="button"
          className={styles.attach}
          title="添加附件"
          aria-label="添加附件"
          disabled={busy || loading}
          onClick={() => picker.current?.click()}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        </button>
      </>
    ),
    preview: (
      <>
        <MessageAttachments
          key={draftKey}
          files={files}
          remove={
            busy || loading ? undefined : (i) => update({ files: files.filter((_, index) => index !== i) })
          }
        />
        {error && (
          <div className={styles.error} role="alert">
            {error}
            <button type="button" aria-label="关闭" onClick={() => update({ files })}>
              <CloseIcon />
            </button>
          </div>
        )}
        {(dragging || loading) && (
          <div className={styles.notice} role="status">
            {loading ? "正在读取附件…" : "松开以添加附件"}
          </div>
        )}
      </>
    ),
  };
}
