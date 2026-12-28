"use client";

import { memo, useMemo, useState } from "react";
import { MarkdownBody } from "./MarkdownBody";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useI18n } from "@/hooks/useI18n";
import { stripAnsi } from "@/lib/ansi";
import { sanitizeAssistantText } from "@/lib/model-output.mjs";
import { copyText } from "@/lib/clipboard";
import {
  diffGapLabel,
  parseUnifiedPatch,
  unifiedDiffLines,
  type SplitDiffCell,
  type SplitDiffFile,
  type SplitDiffGap,
  type UnifiedDiffLine,
} from "@/lib/patch";
import type { AgentMessage, AssistantMessage, TextContent, UserMessage } from "@/lib/types";
import type { FileLinkTarget } from "@/lib/file-links";

const MAX_MARKDOWN_CHARS = 100_000;

export function getModelDisplayName(
  provider: string,
  responseModel: string,
  modelNames?: Record<string, string>,
): string {
  const normalizedProvider = provider.toLowerCase();
  const normalizedResponse = responseModel.toLowerCase();
  const configured = Object.entries(modelNames ?? {}).flatMap(([key, name]) => {
    const separator = key.indexOf(":");
    return separator > 0 && key.slice(0, separator).toLowerCase() === normalizedProvider
      ? [{ id: key.slice(separator + 1).toLowerCase(), name }]
      : [];
  });
  return (
    configured.find((model) => model.id === normalizedResponse)?.name ??
    configured.find((model) => normalizedResponse.endsWith("/" + model.id))?.name ??
    Object.entries(modelNames ?? {}).find(([key]) => key.toLowerCase() === normalizedResponse)?.[1] ??
    provider + "/" + responseModel
  );
}

function textOf(message: AgentMessage): string {
  if (message.role === "user") {
    const content = (message as UserMessage).content;
    return typeof content === "string"
      ? content
      : content
          .filter((block): block is TextContent => block.type === "text")
          .map((block) => block.text)
          .join("\n");
  }
  if (message.role === "assistant") {
    return ((message as AssistantMessage).content ?? [])
      .filter((block): block is TextContent => block.type === "text")
      .map((block) => block.text)
      .join("\n");
  }
  return "";
}

function SafeMarkdown({
  text,
  className,
  isStreaming,
  keepLineBreaks,
  cwd,
  onOpenFile,
}: {
  text: string;
  className?: string;
  isStreaming?: boolean;
  keepLineBreaks?: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
}) {
  if (text.length > MAX_MARKDOWN_CHARS) {
    return (
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0, font: "inherit" }}>
        {text}
      </pre>
    );
  }
  return (
    <MarkdownBody
      className={className}
      isStreaming={isStreaming}
      keepLineBreaks={keepLineBreaks}
      cwd={cwd}
      onOpenFile={onOpenFile}
    >
      {text}
    </MarkdownBody>
  );
}

function MessageCopyButton({ text, visible, label }: { text: string; visible: boolean; label?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={label ?? t("i18n.copyMessage")}
      aria-label={label ?? t("i18n.copyMessage")}
      onClick={() =>
        void copyText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => {},
        )
      }
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: "3px 8px",
        height: 22,
        background: "none",
        border: "none",
        borderRadius: 5,
        color: copied ? "var(--accent)" : "var(--text-dim)",
        cursor: "pointer",
        fontSize: 11,
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? "auto" : "none",
        transition: "opacity 0.12s",
      }}
    >
      {copied ? (
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
      <span className="message-action-label">{copied ? t("i18n.copied") : label ?? t("i18n.copy")}</span>
    </button>
  );
}

export type ConversationMessage =
  | AgentMessage
  | { role: "assistant"; content: Partial<TextContent>[]; model?: string; provider?: string };

function OriginalResponse({ original }: { original: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details style={{ color: "var(--text-dim)", fontSize: 12 }} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={{ cursor: "pointer" }}>查看模型原文</summary>
      {open && (
        <>
          <MessageCopyButton text={original} label="复制原文" visible />
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "40vh", overflow: "auto" }}>
            {original}
          </pre>
        </>
      )}
    </details>
  );
}

export const MessageView = memo(function MessageView({
  message,
  assistantBody,
  isStreaming,
  modelNames,
  cwd,
  onOpenFile,
}: {
  message: AgentMessage;
  assistantBody?: React.ReactNode;
  isStreaming?: boolean;
  modelNames?: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const original = textOf(message);
  const raw = useMemo(
    () => message.role === "assistant" && assistantBody == null ? sanitizeAssistantText(original) : original,
    [message.role, assistantBody, original],
  );
  const text = stripAnsi(raw);
  if (!text) return null;
  if (message.role === "user") {
    return (
      <div
        style={{ marginBottom: 16, display: "flex", flexDirection: "column", alignItems: "flex-end" }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <div style={{ display: "flex", alignItems: "flex-end", gap: 6, maxWidth: "85%" }}>
          <div
            style={{
              flex: 1,
              minWidth: 0,
              background: "var(--user-bg)",
              border: "1px solid var(--user-border, rgba(59,130,246,0.2))",
              borderRadius: 12,
              padding: "8px 12px",
              fontSize: "calc(14px + var(--chat-font-size-offset, 0px))",
              lineHeight: 1.6,
              color: "var(--text)",
              wordBreak: "break-word",
            }}
          >
            <SafeMarkdown
              className="markdown-user-message"
              text={text}
              keepLineBreaks
              cwd={cwd}
              onOpenFile={onOpenFile}
            />
          </div>
        </div>
        <div
          style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 3 }}
        >
          <MessageCopyButton text={raw} visible={hovered} />
        </div>
      </div>
    );
  }
  const assistant = message as AssistantMessage;
  const modelName = assistant.provider
    ? getModelDisplayName(assistant.provider, assistant.model, modelNames)
    : undefined;
  return (
    <div
      data-message-role="assistant"
      style={{ marginBottom: 16 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div
        style={{
          fontSize: 11,
          lineHeight: 1.5,
          minHeight: "calc(1.5em + 2px)",
          color: "var(--text-dim)",
          marginBottom: 4,
        }}
      >
        {modelName}
      </div>
      {assistantBody ?? (
        <SafeMarkdown text={text} isStreaming={isStreaming} cwd={cwd} onOpenFile={onOpenFile} />
      )}
      {raw !== original && <OriginalResponse original={original} />}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
        {!isStreaming && <MessageCopyButton text={raw} visible={hovered} />}
      </div>
    </div>
  );
});

// noToolHeader: no tool header names the file (a patch in a reply), so a
// one-file patch shows its --- / +++ paths above the columns when it has any.
export function SplitPatchView({ text, noToolHeader = false }: { text: string; noToolHeader?: boolean }) {
  const files = useMemo(() => parseUnifiedPatch(text), [text]);
  if (!files) return <PatchTextView text={text} />;
  return <SplitFilesView files={files} noToolHeader={noToolHeader} />;
}

/** Two code columns side by side, or one column of patch lines. */
export type PatchDiffLayout = "split" | "stacked";

/**
 * The patch as the viewport can show it. Two columns need two code columns side
 * by side, which a phone does not have: there the same rows read as one column
 * — a removed line above the line that replaces it, each with its own number —
 * the way the file viewer's diff has always been drawn. See `unifiedDiffLines()`.
 */
function SplitFilesView({ files, noToolHeader = false }: { files: SplitDiffFile[]; noToolHeader?: boolean }) {
  const layout: PatchDiffLayout = useIsMobile() ? "stacked" : "split";
  return <PatchDiffFiles files={files} layout={layout} noToolHeader={noToolHeader} />;
}

export function PatchDiffFiles({
  files,
  layout,
  noToolHeader = false,
}: {
  files: SplitDiffFile[];
  layout: PatchDiffLayout;
  noToolHeader?: boolean;
}) {
  const { t } = useI18n();
  const multipleFiles = files.length > 1;
  const showHeader = (file: SplitDiffFile) =>
    multipleFiles || (noToolHeader && Boolean(file.oldPath || file.newPath));

  return (
    <div style={{ maxHeight: 560, overflowY: "auto", overflowX: "hidden", background: "var(--bg)" }}>
      {files.map((file, fileIndex) => (
        <div
          key={fileIndex}
          style={{
            minWidth: 0,
            borderTop: fileIndex === 0 ? "none" : "1px solid var(--border)",
            fontFamily: "var(--font-mono)",
            fontWeight: "var(--font-mono-weight)",
            fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.55,
          }}
        >
          {showHeader(file) && layout === "split" && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                position: "sticky",
                top: 0,
                zIndex: 1,
                background: "var(--bg-panel)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              {/* A missing path beside a present one is a file added or deleted. */}
              <SplitDiffHeader
                title={file.oldPath || t(file.newPath ? "i18n.newFile" : "i18n.before")}
                side="left"
              />
              <SplitDiffHeader
                title={file.newPath || t(file.oldPath ? "i18n.deletedFile" : "i18n.after")}
                side="right"
              />
            </div>
          )}

          {showHeader(file) && layout === "stacked" && stackedFilePath(file) && (
            <div
              title={stackedFilePath(file)}
              style={{
                position: "sticky",
                top: 0,
                zIndex: 1,
                padding: "5px 10px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                borderBottom: "1px solid var(--border)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {stackedFilePath(file)}
            </div>
          )}

          {layout === "split" && (
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
              {file.rows.map((row, rowIndex) => {
                if (row.type === "hunk") {
                  return null;
                }
                if (row.type === "gap") {
                  return <DiffGapRow key={rowIndex} gap={row} />;
                }

                return (
                  <div key={rowIndex} style={{ display: "contents" }}>
                    <SplitDiffCellView cell={row.left} side="left" />
                    <SplitDiffCellView cell={row.right} side="right" />
                  </div>
                );
              })}
            </div>
          )}

          {layout === "stacked" &&
            unifiedDiffLines(file).map((line, lineIndex) =>
              line.type === "gap" ? (
                <DiffGapRow key={lineIndex} gap={line} />
              ) : (
                <StackedDiffLineView key={lineIndex} line={line} />
              ),
            )}
        </div>
      ))}
    </div>
  );
}

/** Unchanged lines the patch leaves out between two hunks, across the whole width. */
function DiffGapRow({ gap }: { gap: SplitDiffGap }) {
  const { t } = useI18n();
  return (
    <div
      style={{
        gridColumn: "1 / -1",
        padding: "0 10px",
        color: "var(--text-dim)",
        background: "var(--bg-panel)",
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
        userSelect: "none",
      }}
    >
      {gap.count === null ? "⋯" : `⋯ ${diffGapLabel(gap.count, t)}`}
    </div>
  );
}

/** The file a stacked section is named for: the new path, the one that survives, unless the file was deleted. */
function stackedFilePath(file: SplitDiffFile): string {
  if (file.newPath && file.newPath !== "/dev/null") return file.newPath;
  return file.oldPath || file.newPath || "";
}

function StackedDiffLineView({ line }: { line: UnifiedDiffLine }) {
  return (
    <SplitDiffCellView
      side="right"
      cell={{
        // One gutter, so a removed line keeps the old number and everything else the new one.
        lineNo: line.type === "removed" ? line.oldLineNo : line.newLineNo,
        text: line.text,
        type: line.type,
      }}
    />
  );
}

function SplitDiffHeader({ title, side }: { title: string; side: "left" | "right" }) {
  return (
    <div
      title={title}
      style={{
        padding: "5px 10px",
        color: "var(--text-dim)",
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {title}
    </div>
  );
}

function SplitDiffCellView({ cell, side }: { cell: SplitDiffCell; side: "left" | "right" }) {
  const bg =
    cell.type === "added"
      ? "var(--diff-added-bg)"
      : cell.type === "removed"
        ? "var(--diff-removed-bg)"
        : cell.type === "empty"
          ? "var(--bg-subtle)"
          : "transparent";
  const marker = cell.type === "added" ? "+" : cell.type === "removed" ? "-" : " ";
  const markerColor =
    cell.type === "added" ? "var(--success)" : cell.type === "removed" ? "var(--danger)" : "var(--text-dim)";

  return (
    <div
      style={{
        display: "flex",
        minWidth: 0,
        background: bg,
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
      }}
    >
      <span
        style={{
          width: 42,
          padding: "0 6px",
          textAlign: "right",
          color: "var(--text-dim)",
          userSelect: "none",
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        {cell.lineNo ?? ""}
      </span>
      <span
        style={{
          width: 18,
          padding: "0 5px",
          color: markerColor,
          userSelect: "none",
          fontWeight: cell.type === "context" || cell.type === "empty" ? 400 : 700,
          flexShrink: 0,
        }}
      >
        {marker}
      </span>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          padding: "0 10px 0 0",
          color: cell.type === "empty" ? "var(--text-dim)" : "var(--text)",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        {cell.text || "\u00a0"}
      </span>
    </div>
  );
}

function PatchTextView({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);

  return (
    <div
      style={{
        maxHeight: 520,
        overflowY: "auto",
        overflowX: "hidden",
        fontFamily: "var(--font-mono)",
        fontWeight: "var(--font-mono-weight)",
        fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
        lineHeight: 1.55,
        minWidth: 0,
      }}
    >
      {lines.map((line, i) => {
        const kind = line.startsWith("@@")
          ? "hunk"
          : line.startsWith("+") && !line.startsWith("+++")
            ? "added"
            : line.startsWith("-") && !line.startsWith("---")
              ? "removed"
              : "context";
        const bg =
          kind === "added"
            ? "var(--diff-added-bg)"
            : kind === "removed"
              ? "var(--diff-removed-bg)"
              : kind === "hunk"
                ? "rgba(96,165,250,0.12)"
                : "transparent";
        const color =
          kind === "added"
            ? "var(--success)"
            : kind === "removed"
              ? "var(--danger)"
              : kind === "hunk"
                ? "var(--accent)"
                : "var(--text)";

        return (
          <div
            key={i}
            style={{
              display: "flex",
              background: bg,
              borderLeft:
                kind === "added"
                  ? "3px solid var(--success)"
                  : kind === "removed"
                    ? "3px solid var(--danger)"
                    : kind === "hunk"
                      ? "3px solid var(--accent)"
                      : "3px solid transparent",
            }}
          >
            <span
              style={{
                width: 48,
                padding: "0 8px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                borderRight: "1px solid var(--border)",
                textAlign: "right",
                userSelect: "none",
                flexShrink: 0,
              }}
            >
              {i + 1}
            </span>
            <span style={{ padding: "0 10px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", color }}>
              {line || "\u00a0"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Split diff rows for an apply_patch-style tool call.
 *
 * Prefers parsing the V4A patch document from the call input. The extension's
 * applied result preview contains the complete old/new file with unchanged
 * lines, so it is only used as a fallback when the call input is unavailable.
 * A single call may contain several file operations — each becomes its own
 * file section.
 */
