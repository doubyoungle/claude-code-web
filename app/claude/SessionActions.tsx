"use client";

import { type ComponentProps, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "@/components/SidebarMenu";
import {
  MoreIcon,
  ForkIcon,
  PencilIcon,
  DownloadIcon,
  TrashIcon,
  SpinnerIcon,
  PinIcon,
  PinOffIcon,
  ArchiveIcon,
  RestoreIcon,
} from "@/components/SidebarIcons";
import { useIsMobile } from "@/hooks/useIsMobile";
import { listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import styles from "./SessionActions.module.css";

type Session = { sessionId: string; summary: string; cwd: string };
type Change = "rename" | "delete" | "fork";
export type SessionUiAction = "pin" | "unpin" | "archive" | "unarchive";
type Options = { title?: string; format?: "markdown" | "json"; confirmId?: string };

export async function runSessionAction(
  session: Session,
  action: Change | "export",
  options: Options = {},
): Promise<string> {
  const res = await fetch("/api/claude/session", {
    method: "POST",
    headers: { "x-claude-web": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ ...options, id: session.sessionId, cwd: session.cwd, action }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || "会话操作失败");
  if (action !== "export") return (await res.json()).id;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await res.blob());
  link.download = "claude-" + session.sessionId + (options.format === "json" ? ".json" : ".md");
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  return session.sessionId;
}

function ActionMenu(props: Omit<ComponentProps<typeof SidebarMenu>, "sheet">) {
  return <SidebarMenu {...props} sheet={useIsMobile()} />;
}

export function SessionActions({
  session,
  busy,
  pinned = false,
  archived = false,
  onChange,
  onState,
}: {
  session: Session;
  busy: boolean;
  pinned?: boolean;
  archived?: boolean;
  onChange: (action: Change, id: string) => Promise<void>;
  onState: (action: SessionUiAction, id: string) => Promise<void>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<SidebarMenuAnchor | null>(null);
  const [prompt, setPrompt] = useState<"rename" | "delete" | null>(null);
  const [pending, setPending] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const disabled = busy || pending;
  useEffect(() => {
    const row = button.current?.closest<HTMLElement>(".session-tree-session");
    function menu(e: MouseEvent) {
      if (e.target instanceof Element && e.target.closest("dialog")) return;
      e.preventDefault();
      setAnchor({ kind: "point", x: e.clientX, y: e.clientY });
    }
    row?.addEventListener("contextmenu", menu);
    return () => row?.removeEventListener("contextmenu", menu);
  }, []);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el || !prompt) return;
    el.showModal();
    el.querySelector("input")?.select();
    const remove = listenForStackedDialogEscape(document, () => setPrompt(null));
    return () => {
      remove();
      el.close();
    };
  }, [prompt]);

  async function run(action: Change | "export", options?: Options) {
    if (pending) return;
    setPrompt(null);
    setPending(true);
    try {
      const id = await runSessionAction(session, action, options);
      if (action !== "export") await onChange(action, id);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "会话操作失败");
    } finally {
      setPending(false);
    }
  }
  async function runState(action: SessionUiAction) {
    if (pending) return;
    setAnchor(null);
    setPending(true);
    try {
      await onState(action, session.sessionId);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "会话状态更新失败");
    } finally {
      setPending(false);
    }
  }
  const items: SidebarMenuItem[] = !anchor
    ? []
    : [
        {
          type: "item",
          id: "pin",
          label: pinned ? "取消置顶" : "置顶",
          shortcut: "P",
          icon: pinned ? <PinOffIcon /> : <PinIcon />,
          disabled,
          onSelect: () => void runState(pinned ? "unpin" : "pin"),
        },
        {
          type: "item",
          id: "archive",
          label: archived ? "取消归档" : "归档会话",
          shortcut: "A",
          icon: archived ? <RestoreIcon /> : <ArchiveIcon />,
          disabled,
          onSelect: () => void runState(archived ? "unarchive" : "archive"),
        },
        {
          type: "item",
          id: "rename",
          label: "重命名",
          shortcut: "R",
          icon: <PencilIcon />,
          disabled,
          onSelect: () => setPrompt("rename"),
        },
        {
          type: "item",
          id: "fork",
          label: "创建分支",
          shortcut: "F",
          icon: <ForkIcon />,
          disabled,
          onSelect: () => void run("fork"),
        },
        { type: "separator", id: "exports" },
        {
          type: "item",
          id: "markdown",
          label: "导出 Markdown",
          icon: <DownloadIcon />,
          disabled: pending,
          onSelect: () => void run("export", { format: "markdown" }),
        },
        {
          type: "item",
          id: "json",
          label: "导出 JSON",
          icon: <DownloadIcon />,
          disabled: pending,
          onSelect: () => void run("export", { format: "json" }),
        },
        { type: "separator", id: "danger" },
        {
          type: "item",
          id: "delete",
          label: "删除会话…",
          icon: <TrashIcon />,
          danger: true,
          disabled,
          onSelect: () => setPrompt("delete"),
        },
      ];
  const deleting = prompt === "delete";
  return (
    <div className="session-tree-actions">
      <button
        type="button"
        ref={button}
        className="session-tree-action session-tree-more-action"
        title="会话操作"
        aria-label="会话操作"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => {
          e.stopPropagation();
          setAnchor({ kind: "rect", rect: e.currentTarget.getBoundingClientRect(), align: "end" });
        }}
      >
        {pending ? <SpinnerIcon /> : <MoreIcon />}
      </button>
      {anchor && (
        <ActionMenu
          open
          anchor={anchor}
          ariaLabel="会话操作"
          title={session.summary}
          cancelLabel="取消"
          items={items}
          returnFocusTo={button.current}
          onClose={() => setAnchor(null)}
        />
      )}
      {prompt && (
        <dialog
          ref={dialog}
          className={styles.dialog}
          aria-label={deleting ? "删除会话" : "重命名会话"}
          onCancel={() => setPrompt(null)}
          onClick={(e) => e.stopPropagation()}
        >
          <form
            className="project-trust-dialog"
            onSubmit={(e) => {
              e.preventDefault();
              if (!disabled)
                void run(
                  prompt,
                  deleting
                    ? { confirmId: session.sessionId }
                    : { title: String(new FormData(e.currentTarget).get("title")) },
                );
            }}
          >
            <div className="project-trust-body">
              <div className="project-trust-content">
                <h2 className="project-trust-title">{deleting ? "删除此会话？" : "重命名会话"}</h2>
                {deleting ? (
                  <>
                    <strong className={styles.name}>{session.summary}</strong>
                    <code className="project-trust-path">{session.sessionId}</code>
                    <p className="project-trust-text">
                      这将永久删除本机 Claude Code 中的会话及子代理记录，无法撤销。项目文件不受影响。
                    </p>
                  </>
                ) : (
                  <input
                    className={styles.input}
                    aria-label="会话名称"
                    name="title"
                    required
                    maxLength={200}
                    defaultValue={session.summary.slice(0, 200)}
                  />
                )}
              </div>
            </div>
            <footer className="project-trust-footer">
              <button className="project-trust-button" type="button" onClick={() => setPrompt(null)}>
                取消
              </button>
              <button
                type="submit"
                disabled={disabled}
                className={"project-trust-button " + (deleting ? styles.danger : "is-primary")}
              >
                {deleting ? "确认删除" : "保存"}
              </button>
            </footer>
          </form>
        </dialog>
      )}
    </div>
  );
}
