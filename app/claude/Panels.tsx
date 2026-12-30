"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { FileExplorer, type FileExplorerHandle, type FileExplorerToast } from "@/components/FileExplorer";
import { SidebarToast } from "@/components/SidebarToast";
import {
  ChangesIcon,
  ChevronIcon,
  CloseIcon,
  EyeIcon,
  FolderIcon,
  FolderPlusIcon,
  RefreshIcon,
  SearchIcon,
  TerminalIcon,
  UploadIcon,
} from "@/components/SidebarIcons";
import { TabBar, type Tab } from "@/components/TabBar";
import {
  dropDeletedFileTabs,
  fileTabId,
  openFileTab,
  retargetFileTabId,
  retargetFileTabs,
  saveFileViewerState,
  updateKeptFileTabIds,
} from "@/components/file-tab-state";
import {
  newTerminalTab,
  nextTerminalNumber,
  restoreTerminalTabs,
  terminalStorageKey,
  terminalTabLabel,
  type TerminalTab,
} from "@/components/terminal-tab-state";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { useRecoveryPaths } from "@/lib/file-drafts";
import { encodeFilePathForApi, getFileName, normalizeFilePathSlashes } from "@/lib/file-paths";
import type { FileLinkTarget } from "@/lib/file-links";
import { movePanelTab, orderPanelTabs } from "@/lib/panel-tab-order";
import styles from "./Panels.module.css";

const FileViewer = dynamic(() => import("@/components/FileViewer").then((m) => m.FileViewer), { ssr: false });
const TerminalPanel = dynamic(() => import("@/components/TerminalPanel").then((m) => m.TerminalPanel), {
  ssr: false,
});

export type PanelTab = "files" | "git" | "terminal";
export interface FileRequest {
  cwd: string;
  sessionId: string;
  path: string;
  target?: FileLinkTarget;
}
interface Props {
  cwd: string;
  sessionId: string;
  active: PanelTab | null;
  onChange: (tab: PanelTab | null) => void;
  onMention: (path: string) => void;
  refreshKey?: number;
  fileRequest: FileRequest | null;
  onValidated: (spellings: readonly string[]) => void;
  onFileHandled: (request: FileRequest) => void;
}
interface FileIdentity {
  fileCwd: string;
  checkFileSpelling: boolean;
  terminalCwd?: string;
}
const maxWidth = () =>
  window.innerWidth - (document.querySelector(".session-sidebar")?.clientWidth || 0) - 360;
const getDefaultWidth = () => Math.min(640, Math.round(window.innerWidth * 0.42));
const nameOf = (path: string) => getFileName(path) || path;

export function Panels(props: Props) {
  const { cwd, active, onChange, onValidated } = props;
  const widthRef = useRef(490);
  const resize = useResizablePanel({
    ariaLabel: "调整工作区宽度",
    cssVariable: "--right-panel-width",
    getDefaultWidth,
    defaultWidth: 490,
    getMaxWidth: maxWidth,
    growthDirection: "left",
    maxWidth: 1800,
    minWidth: 310,
    persistClamp: false,
    storageKey: "claude-panel-width",
    widthRef,
  });
  const [full, setFull] = useState(false);
  const [ready, setReady] = useState<(FileIdentity & { cwd: string }) | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const open = !!active;
  // All spellings of a chat link use existing permissions, including an
  // absolute or relative path that happens to resolve inside the home folder.
  const requireAccess = !!props.fileRequest;
  useEffect(() => {
    if (!open || !cwd || cwd === ready?.cwd) return;
    const ac = new AbortController();
    setError("");
    void fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, fileIdentity: true, requireAccess }),
      signal: ac.signal,
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.success) throw Error(data.error || "无法访问项目目录");
        if (ac.signal.aborted) return;
        const fileCwd = typeof data.fileCwd === "string" ? data.fileCwd : cwd;
        // macOS may resolve a different spelling of this very directory.
        // Keep both without folding paths on case-sensitive volumes.
        onValidated(fileCwd === cwd ? [cwd] : [cwd, fileCwd]);
        setReady({
          cwd,
          fileCwd,
          checkFileSpelling: data.checkFileSpelling === true,
          terminalCwd: typeof data.terminalCwd === "string" ? data.terminalCwd : undefined,
        });
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [open, cwd, ready, retry, requireAccess, onValidated]);
  return (
    <>
      <div
        aria-hidden
        className={"right-panel-overlay-backdrop" + (open ? " is-open" : "")}
        onClick={() => onChange(null)}
      />
      {open && !full && (
        <div
          {...resize.separatorProps}
          aria-controls="file-panel"
          className={
            "panel-resize-handle right-panel-resize-handle" + (resize.isResizing ? " is-resizing" : "")
          }
        />
      )}
      <div
        id="file-panel"
        ref={resize.panelRef}
        inert={!open}
        className={
          styles.panel +
          " right-panel-container " +
          (open ? "right-panel-open" : "right-panel-closed") +
          (full ? " right-panel-full-width" : "") +
          (resize.isResizing ? " right-panel-resizing" : "")
        }
        style={{ "--right-panel-width": resize.width + "px" } as CSSProperties}
      >
        <header className={styles.header}>
          <button aria-pressed={active === "files"} onClick={() => onChange("files")}>
            <FolderIcon />
            文件
          </button>
          <button aria-pressed={active === "git"} onClick={() => onChange("git")}>
            <ChangesIcon />
            Git Diff
          </button>
          <button aria-pressed={active === "terminal"} onClick={() => onChange("terminal")}>
            <TerminalIcon />
            终端
          </button>
          <span className={styles.spacer} />
          <button
            className="right-panel-header-button file-panel-expand-button"
            aria-pressed={full}
            title={full ? "还原宽度" : "展开面板"}
            onClick={() => setFull(!full)}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path
                d={full ? "M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6" : "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"}
              />
            </svg>
          </button>
          <button
            className="right-panel-header-button"
            aria-label="隐藏面板"
            title="隐藏面板"
            onClick={() => onChange(null)}
          >
            <CloseIcon />
          </button>
        </header>
        {cwd && ready?.cwd === cwd ? (
          <Project key={cwd} {...props} fileCwd={ready.fileCwd} checkFileSpelling={ready.checkFileSpelling} terminalCwd={ready.terminalCwd} />
        ) : (
          <div className={styles.message}>
            {!cwd ? "请选择项目目录" : error || "正在打开项目…"}
            {cwd && error && <button onClick={() => setRetry((n) => n + 1)}>重试</button>}
          </div>
        )}
      </div>
    </>
  );
}

function Project(props: Props & FileIdentity) {
  const { active } = props;
  const [terminalsOpened, setTerminalsOpened] = useState(false);
  const [filesOpened, setFilesOpened] = useState(false);
  const viewingFiles = active === "files" || active === "git";
  useEffect(() => {
    if (active === "terminal") setTerminalsOpened(true);
    if (viewingFiles) setFilesOpened(true);
  }, [active, viewingFiles]);
  return (
    <>
      {(viewingFiles || filesOpened) && <Files {...props} />}
      {(active === "terminal" || terminalsOpened) && <Terminals {...props} />}
    </>
  );
}

function Files({
  active, cwd, sessionId, onChange, onMention, refreshKey = 0, fileRequest, onFileHandled, fileCwd, checkFileSpelling,
}: Props & FileIdentity) {
  const explorer = useRef<FileExplorerHandle>(null);
  const fileRequestSeen = useRef<FileRequest | null>(null);
  const mobile = useIsMobile();
  const [search, setSearch] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [folded, setFolded] = useState(false);
  const [count, setCount] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [reload, setReload] = useState(0);
  const refreshFiles = useCallback(() => setReload((n) => n + 1), []);
  const toastId = useRef(0);
  const [queue, setQueue] = useState<(FileExplorerToast & { id: number })[]>([]);
  const toast = queue[0];
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [order, setOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState("");
  const [kept, setKept] = useState<string[]>([]);
  const viewing = active === "files" || active === "git";
  const git = active === "git";
  const recovery = useRecoveryPaths(fileCwd);
  const shown = orderPanelTabs(tabs, order);
  const current = tabs.some((tab) => tab.id === selected) ? selected : shown.at(-1)?.id;
  const collapsed = folded && !!current;
  const refresh = refreshKey + reload;
  const fileLookup = useRef<AbortController | null>(null);
  const openCount = useRef(0);
  useLayoutEffect(() => {
    const controller = new AbortController();
    fileLookup.current = controller;
    return () => controller.abort();
  }, [cwd, sessionId]);
  useEffect(() => {
    if (viewing) {
      setReload((n) => n + 1);
      setFolded(false);
    }
  }, [viewing, git]);
  useEffect(() => setKept((prev) => updateKeptFileTabIds(prev, tabs, current ?? null)), [tabs, current]);
  const open = useCallback((filePath: string, label: string, opts?: { modeHint?: "diff"; target?: FileLinkTarget }) => {
    filePath = normalizeFilePathSlashes(filePath);
    const request = ++openCount.current;
    const signal = fileLookup.current?.signal;
    const show = (identity: string) => {
      if (signal?.aborted) return;
      const tabId = fileTabId(identity);
      setTabs((prev) =>
        openFileTab(prev, { tabId, filePath: identity, fileName: label, modeHint: opts?.modeHint, ...opts?.target }),
      );
      if (request === openCount.current) {
        setSelected(tabId);
        if (mobile) setFolded(true);
      }
    };
    // On macOS both volume formats are supported. Ask the server for the
    // real spelling before creating a tab, so its draft uses the same key.
    if (checkFileSpelling) {
      const url = "/api/files/" + encodeFilePathForApi(filePath) + "?type=meta&identity=1";
      void fetch(url, { signal })
        .then(async (response) => response.ok ? (await response.json()).filePath : null)
        .then((identity) => show(typeof identity === "string" ? identity : filePath), () => show(filePath));
    } else show(filePath);
  }, [checkFileSpelling, mobile]);
  function mention(path: string, dir: boolean) {
    onMention(dir && !path.endsWith("/") ? path + "/" : path);
    if (window.innerWidth < 960) onChange(null);
  }
  useEffect(() => {
    if (!fileRequest || !viewing || fileRequest === fileRequestSeen.current) return;
    fileRequestSeen.current = fileRequest;
    open(fileRequest.path, nameOf(fileRequest.path), { target: fileRequest.target });
    onFileHandled(fileRequest);
  }, [fileRequest, viewing, open, onFileHandled]);
  return (
    <section className={styles.area} hidden={!viewing}>
      <div className={styles.tools}>
        <button
          title={collapsed ? "展开列表" : "折叠列表"}
          disabled={!current}
          aria-expanded={!collapsed}
          onClick={() => setFolded(!collapsed)}
        >
          <ChevronIcon size={12} />
          <span title={cwd}>{git ? "变更 (" + count + ")" : nameOf(cwd)}</span>
        </button>
        {!git && (
          <>
            <button
              title="搜索文件"
              aria-pressed={search}
              onClick={() => {
                setFolded(false);
                setSearch(!search);
              }}
            >
              <SearchIcon />
            </button>
            <button
              title="新建文件夹"
              onClick={() => {
                setFolded(false);
                explorer.current?.createFolder();
              }}
            >
              <FolderPlusIcon />
            </button>
            <button
              title="上传文件"
              disabled={uploading}
              onClick={() => explorer.current?.openUploadPicker("files")}
            >
              <UploadIcon />
            </button>
            <button
              title="上传文件夹"
              disabled={uploading}
              onClick={() => explorer.current?.openUploadPicker("folder")}
            >
              <FolderPlusIcon />
              <span>↑</span>
            </button>
            <button title="显示 Git 忽略项" aria-pressed={hidden} onClick={() => setHidden(!hidden)}>
              <EyeIcon />
            </button>
          </>
        )}
        {recovery.length > 0 && (
          <button
            title="打开移动或删除后保留的草稿"
            onClick={() => recovery.forEach((path) => open(path, getFileName(path)))}
          >
            草稿 ({recovery.length})
          </button>
        )}
        <button title="刷新文件和变更" onClick={refreshFiles}>
          <RefreshIcon />
        </button>
      </div>
      <div
        hidden={collapsed}
        className={"sidebar-files-scroll scrollbar-subtle " + (current ? styles.short : "")}
      >
        {git && !count && <p className={styles.message}>未发现 Git 变更</p>}
        <div hidden={git && !count}>
          <FileExplorer
            ref={explorer}
            cwd={cwd}
            onOpenFile={open}
            onAtMention={mention}
            refreshKey={refresh}
            onUploadBusyChange={setUploading}
            mobile={mobile}
            changesCollapsed={!git}
            onChangesCountChange={setCount}
            showHidden={hidden}
            fileSearchOpen={search && !git}
            onFileSearchOpenChange={setSearch}
            onToast={(item) => {
              const id = ++toastId.current;
              setQueue((prev) => [...(prev[0]?.question ? prev : []), { ...item, id }]);
            }}
            onEntryMoved={(from, to) => {
              setTabs((prev) => retargetFileTabs(prev, from, to));
              setSelected((prev) => retargetFileTabId(prev, from, to));
              setOrder((prev) => prev.map((id) => retargetFileTabId(id, from, to)));
            }}
            onEntryDeleted={(path) => setTabs((prev) => dropDeletedFileTabs(prev, path))}
          />
        </div>
      </div>
      {current && (
        <>
          <TabBar
            tabs={shown}
            activeTabId={current}
            onSelectTab={setSelected}
            onCloseTab={(id) => setTabs((prev) => prev.filter((t) => t.id !== id))}
            onReorderTab={(from, to, after) =>
              setOrder(
                movePanelTab(
                  shown.map((t) => t.id),
                  from,
                  to,
                  after,
                ),
              )
            }
          />
          <div className={styles.viewer}>
            {tabs
              .filter((tab) => tab.id === current || kept.includes(tab.id))
              .map((tab) => {
                const live = viewing && tab.id === current;
                return (
                  <div
                    className={styles.fill}
                    key={tab.id + ":" + tab.viewerRevision}
                    hidden={tab.id !== current}
                  >
                    <FileViewer
                      filePath={tab.filePath}
                      cwd={cwd}
                      onFileSaved={refreshFiles}
                      gitRefreshKey={refresh}
                      initialDisplayMode={tab.initialDisplayMode}
                      initialPage={tab.page}
                      initialLines={tab.lines}
                      initialState={tab.viewerState}
                      watchEnabled={live}
                      onAtMention={mention}
                      onStateChange={(state) =>
                        setTabs((prev) => saveFileViewerState(prev, tab.id, tab.viewerRevision ?? 0, state))
                      }
                      onOpenFile={(path, target) => open(path, nameOf(path), { target })}
                    />
                  </div>
                );
              })}
          </div>
        </>
      )}
      <SidebarToast
        toast={
          toast ? { ...toast, sticky: toast.sticky || toast.question, actions: toast.actions ?? [] } : null
        }
        onDismiss={() => setQueue((prev) => prev.slice(1))}
        dismissLabel="关闭"
      />
    </section>
  );
}

function Terminals({ cwd, active, onChange, terminalCwd }: Props & FileIdentity) {
  const shellCwd = terminalCwd ?? cwd;
  const storage = terminalStorageKey(cwd, terminalCwd);
  const [initial] = useState(() => {
    try {
      return restoreTerminalTabs(
        sessionStorage.getItem(storage) ??
          sessionStorage.getItem(terminalStorageKey(cwd)) ??
          sessionStorage.getItem(terminalStorageKey(shellCwd)),
        terminalCwd,
      );
    } catch {
      return restoreTerminalTabs(null);
    }
  });
  const [tabs, setTabs] = useState<TerminalTab[]>(() =>
    initial.tabs.length ? initial.tabs : [newTerminalTab(shellCwd)],
  );
  const [selected, setSelected] = useState(initial.activeId);
  const [order, setOrder] = useState<string[]>([]);
  const current = tabs.find((tab) => tab.id === selected) ?? tabs.at(-1);
  const previousCount = useRef(tabs.length);
  useEffect(() => {
    const emptied = previousCount.current > 0 && tabs.length === 0;
    previousCount.current = tabs.length;
    if (emptied && active === "terminal") onChange(null);
  }, [active, tabs.length, onChange]);
  const strip = orderPanelTabs(
    tabs.map(
      (tab): Tab => ({
        id: tab.id,
        label: terminalTabLabel(tab, nameOf(cwd)),
        filePath: "",
        kind: "terminal",
        closing: !!tab.closing,
      }),
    ),
    order,
  );
  function create() {
    const tab = newTerminalTab(shellCwd, nextTerminalNumber(tabs, shellCwd));
    setTabs((prev) => [...prev, tab]);
    setSelected(tab.id);
  }
  function mark(id: string, closing?: TerminalTab["closing"]) {
    setTabs((prev) => prev.map((tab) => (tab.id === id ? { ...tab, closing } : tab)));
  }
  useEffect(() => {
    try {
      sessionStorage.setItem(
        storage,
        JSON.stringify({ tabs: tabs.map(({ id, n, cwd }) => ({ id, n, cwd })), activeId: current?.id }),
      );
    } catch {
      /* optional storage */
    }
  }, [storage, tabs, current]);
  return (
    <section className={styles.area} hidden={active !== "terminal"}>
      {current ? (
        <TabBar
          tabs={strip}
          activeTabId={current.id}
          onSelectTab={setSelected}
          onCloseTab={(id) => mark(id, "close")}
          onReorderTab={(from, to, after) =>
            setOrder(
              movePanelTab(
                strip.map((t) => t.id),
                from,
                to,
                after,
              ),
            )
          }
        />
      ) : (
        <button className={styles.message} onClick={create}>
          新建终端
        </button>
      )}
      {tabs.map((tab) => (
        <div className={styles.viewer} key={tab.id} hidden={current?.id !== tab.id}>
          <TerminalPanel
            tab={tab}
            active={active === "terminal" && current?.id === tab.id}
            onNew={create}
            onRestart={() => mark(tab.id, "restart")}
            onCloseError={() => mark(tab.id)}
            onClosed={() => {
              const replacement = tab.closing === "restart" ? newTerminalTab(shellCwd, tab.n) : null;
              setTabs((prev) =>
                prev.flatMap((item) => (item.id !== tab.id ? [item] : replacement ? [replacement] : [])),
              );
              if (replacement && current?.id === tab.id) setSelected(replacement.id);
            }}
          />
        </div>
      ))}
    </section>
  );
}
