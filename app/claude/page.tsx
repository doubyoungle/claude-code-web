"use client";

import { foldSearchText, searchHighlightRanges } from "@/lib/search-text";
import { appendDelta } from "./command-format.mjs";
import { finalDetails, receiveTaskEvents, reconcileAgents } from "./task-wire";
import { turnNotice } from "./turn-end.mjs";
import { permissionModes, turnFields, type Tools, validMode, type Mode } from "./permission-mode";

import {
  useCallback,
  useLayoutEffect,
  useEffectEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Panels, type FileRequest } from "./Panels";
import { ComposerTools, useMentions } from "./ComposerTools";
import { SessionActions, type SessionUiAction } from "./SessionActions";
import { Runtime, useRuntime, availableLevels } from "./Runtime";
import { Settings } from "./Settings";
import { useAttachments, MessageAttachments } from "./Attachments";
import { SubmissionRecovery, mergeSubmission, useSubmissionRecovery } from "./SubmissionRecovery";
import { useSlashCommands } from "./SlashCommands";
import { pendingTask, type TaskInfo, type TaskSnapshot } from "./task-types";
const labels = {
  running: "运行中",
  approval: "待审批",
  stopping: "停止中",
  completed: "已完成",
  failed: "失败",
  stopped: "已停止",
};
import { useClaudeSync } from "./useClaudeSync";
import { CommandOutput } from "./CommandOutput";
import { MessageView } from "@/components/MessageView";
import { MarkdownHomeContext, MarkdownRootContext } from "@/components/MarkdownFiles";
import { ChatMinimap, useMessageRefs } from "@/components/ChatMinimap";
import { MobileMinimap } from "@/components/MobileMinimap";
import { DirectoryPicker } from "@/components/DirectoryPicker";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import { useWebPreferences } from "./web-preferences";
import { useChatAppearance } from "@/hooks/useChatAppearance";
import { useEnterSendMode } from "@/hooks/useEnterSendMode";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { isAbsoluteProjectPath } from "@/lib/at-path";
import type { OpenMarkdownFile } from "@/lib/file-links";
import { projectNameOf } from "@/lib/session-tree";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import { revealHiddenCharacters } from "@/lib/mcp-server-display";
import { getTurnAnchors, hasTurnRef } from "@/lib/message-display";
import { openStackedDialog } from "@/lib/stacked-dialog";
import type { AgentMessage } from "@/lib/types";
import { TaskProgress } from "./TaskProgress";
import { MessageActions } from "./MessageActions";
import { ToolCard } from "./ToolCard";
import { renderToolGroups } from "./ToolGroups";
import { Approval } from "./Approval";
import type { ClaudeApproval, Message } from "./types";
import {
  ChangesIcon,
  ChevronIcon,
  CopyIcon,
  FolderIcon,
  FolderOpenIcon,
  ClockIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SpinnerIcon,
  TerminalIcon,
} from "@/components/SidebarIcons";
import { I18nProvider } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { useViewportHeight } from "@/hooks/useViewportHeight";
import { copyText } from "@/lib/clipboard";
import { resumeCommand } from "@/lib/shell-words";
import styles from "./page.module.css";

type Session = { sessionId: string; summary: string; cwd: string; lastModified: number };
type ClaudeUiState = { pinned: string[]; archived: string[] };
type SearchResult = {
  sessionId: string;
  cwd: string;
  summary: string;
  kind: "user" | "assistant" | "tool" | "project" | "title";
  uuid?: string;
  toolUseId?: string;
  snippet: string;
  score: number;
  lastModified: number;
};
type Usage = { used: number; total?: number; model?: string };
type PanelTab = "files" | "git" | "terminal";
type Catalog = {
  sessions: Session[];
  tasks?: TaskInfo[];
  uiState?: ClaudeUiState;
  defaultCwd: string;
  home?: string;
  version: string;
  models?: string[];
  defaultModel?: string;
  defaultEffort?: string;
  defaultPermission?: Mode;
};
const headers = { "x-claude-web": "1" };
const maxSidebar = () => window.innerWidth - 450;
const emptyStream = () => null;
const noHistory = () => {};

// Only streaming rows change identity. Preserve references for memoized Claude Web rows.
const cachedRows = new WeakMap<Message, AgentMessage>();
function asPiMessage(message: Message): AgentMessage {
  const cached = cachedRows.get(message);
  if (cached) return cached;
  if (message.turnEnd) return { role: "custom", customType: "turn-end", display: false, content: "" };
  const { tool, text } = message;
  const row: AgentMessage =
    message.role === "user" && !tool
      ? { role: "user", content: text }
      : {
          role: "assistant",
          model: "Claude Code",
          provider: "anthropic",
          content: tool
            ? [{ type: "toolCall", toolCallId: tool.id, toolName: tool.name, input: tool.input }]
            : [{ type: "text", text }],
        };
  cachedRows.set(message, row);
  return row;
}
function commandBody(
  message: Message,
  located: boolean,
  cwd?: string,
  onOpenFile?: OpenMarkdownFile,
) {
  return <CommandOutput message={message} located={located} cwd={cwd} onOpenFile={onOpenFile} />;
}
const modelNames = { "anthropic:Claude Code": "Claude Code" };
const searchKindLabels: Record<SearchResult["kind"], string> = {
  user: "用户",
  assistant: "Claude",
  tool: "工具",
  project: "项目",
  title: "标题",
};

function highlightSearch(text: string, query: string) {
  const ranges = searchHighlightRanges(text, query);
  if (!ranges.length) return text;
  let from = 0;
  const fragments = ranges.map(([start, end]) => {
    const fragment = <span key={start}>{text.slice(from, start)}<mark>{text.slice(start, end)}</mark></span>;
    from = end;
    return fragment;
  });
  return [...fragments, text.slice(from)];
}

function TrustProject({ cwd, close }: { cwd: string; close: (accept: boolean) => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef(close);
  useEffect(() => openStackedDialog(document, dialog.current, () => cancel.current(false)), []);
  return (
    <div className="project-trust-backdrop motion-open-backdrop">
      <div
        className="project-trust-dialog motion-open-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trust-title"
        ref={dialog}
        tabIndex={-1}
      >
        <div className="project-trust-body">
          <div className="project-trust-content">
            <div className="project-trust-title" id="trust-title">
              信任此项目并启用工具？
            </div>
            <code className="project-trust-path">{revealHiddenCharacters(cwd)}</code>
            <p className="project-trust-text">
              Claude Code 将加载项目配置，Hooks 可能执行本机命令。项目内读取遵循 CLI
              权限规则，可自动进行。Claude 可委派子代理，可能产生额外用量。启用后可在输入框下方选择权限模式。
            </p>
            <p className="project-trust-text">仅在当前页面信任这个目录，刷新后需要重新确认。</p>
          </div>
        </div>
        <div className="project-trust-footer">
          <button className="project-trust-button" onClick={() => close(false)}>
            保持纯对话
          </button>
          <button className="project-trust-button is-primary" onClick={() => close(true)}>
            信任并启用工具
          </button>
        </div>
      </div>
    </div>
  );
}

class ClaudeRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request(path = "", options?: RequestInit) {
  const res = await fetch("/api/claude" + path, { cache: "no-store", headers, ...options });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ClaudeRequestError(
      typeof data?.error === "string" ? data.error : "本地服务请求失败 (HTTP " + res.status + ")",
      res.status,
    );
  }
  return res;
}

export default function ClaudePage() {
  return (
    <I18nProvider waitForLocale>
      <Workspace />
    </I18nProvider>
  );
}

function Workspace() {
  useViewportHeight();
  const mobile = useIsMobile();
  useFontPreferences();
  const prefs = useWebPreferences();
  const appearance = useChatAppearance();
  const sendMode = useEnterSendMode();
  const sidebarWidth = useRef(260);
  const panel = useResizablePanel({
    ariaLabel: "会话栏宽度",
    cssVariable: "--claude-sidebar",
    defaultWidth: 260,
    getMaxWidth: maxSidebar,
    growthDirection: "right",
    minWidth: 230,
    maxWidth: 560,
    storageKey: "claude-sidebar-width",
    widthRef: sidebarWidth,
    persistClamp: false,
  });
  const { isDark, setThemePreference } = useTheme();
  const [catalog, setCatalog] = useState<Catalog>();
  const [cwd, setCwd] = useState("");
  const [id, setId] = useState("");
  const [readOnlyReason, setReadOnlyReason] = useState("");
  const [savedMessages, setMessages] = useState<Message[]>([]);
  const [activePanel, setActivePanel] = useState<PanelTab | null>(null);
  const [fileRequest, setFileRequest] = useState<FileRequest | null>(null);
  const [validatedRoot, setValidatedRoot] = useState<readonly string[]>();
  // Project validation can outlive the originating click. Discard it before
  // another project's file panel mounts, even if the user later returns.
  if (fileRequest && (fileRequest.cwd !== cwd || fileRequest.sessionId !== id || activePanel !== "files")) {
    // Dropping a pending link must not turn its panel into a manual open
    // that registers a new root (including a session switch in the same cwd).
    if (activePanel === "files") setActivePanel(null);
    setFileRequest(null);
  }
  const openChatFile = useCallback<OpenMarkdownFile>((path, target) => {
    if (readOnlyReason) return;
    setActivePanel("files");
    setFileRequest({ cwd, sessionId: id, path, target });
  }, [cwd, id, readOnlyReason]);
  const onFileHandled = useCallback((request: FileRequest) => {
    setFileRequest((pending) => pending === request ? null : pending);
  }, []);
  const [refreshKey, setRefreshKey] = useState(0);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [trustedPath, setTrustedPath] = useState<string>();
  const trusted = !!cwd && trustedPath === cwd;
  const runtime = useRuntime(cwd, trusted, refreshKey);
  const [explicit, setPermission] = useState<Mode | null>(null);
  const permission =
    explicit ??
    (runtime?.sources.mode && runtime.mode && runtime.mode !== "bypassPermissions"
      ? "inherit"
      : (catalog?.defaultPermission ?? "strict"));
  const [tools, setTools] = useState<Tools>("coding");
  type ReturnMode = Exclude<Mode, "plan" | "bypassPermissions">;
  const beforePlan = useRef<ReturnMode>("strict");
  const choices = useRef(
    new Map<string, { model: string; effort: string; mode: Mode | null; tools: Tools; beforePlan: ReturnMode }>(),
  );
  function switchChoices(next: string) {
    if (id)
      choices.current.set(id, {
        model,
        effort,
        mode: explicit === "bypassPermissions" ? null : explicit,
        tools,
        beforePlan: beforePlan.current,
      });
    const saved = choices.current.get(next);
    setModel(saved?.model ?? "");
    setEffort(saved?.effort ?? "");
    setTools(saved?.tools ?? "coding");
    setPermission(saved?.mode ?? null);
    beforePlan.current = saved?.beforePlan ?? "strict";
  }
  const levels = availableLevels(runtime, model);
  const modelCatalog = {
    ...catalog,
    models: [
      ...new Set([
        ...(runtime?.models.map((m) => m.value) ?? []),
        ...(catalog?.models ?? []),
        runtime?.model ?? "",
      ]),
    ].filter(Boolean),
    defaultModel: runtime?.model ?? catalog?.defaultModel,
    defaultEffort: runtime?.effort ?? catalog?.defaultEffort,
    levels,
  };
  function chooseModel(value: string) {
    setModel(value);
    if (effort && !availableLevels(runtime, value).some((l) => l === effort)) setEffort("");
  }

  // Show the effective tool restriction without overriding the CLI's inherited setting.
  const effectiveMode = permission === "inherit" ? runtime?.mode : permission;
  const plan = effectiveMode === "plan";
  function setPlan(enabled: boolean) {
    if (enabled) {
      if (permission !== "plan")
        beforePlan.current = permission === "bypassPermissions" || plan ? "strict" : permission;
      setPermission("plan");
    } else {
      const previous = permission === "plan" ? beforePlan.current : "strict";
      setPermission(previous === "inherit" && runtime?.mode === "plan" ? "strict" : previous);
    }
  }
  function choosePermission(value: string) {
    if (!validMode(value)) return;
    if (
      value === "bypassPermissions" &&
      !window.confirm(
        "跳过当前会话的 Claude Code 权限检查？命令可直接执行，文件可能被修改或删除。仅在隔离且可信的环境中使用。",
      )
    )
      return;
    if (value === "plan") setPlan(true);
    else setPermission(value);
  }
  const [savedUsage, setUsage] = useState<Usage>();
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [pinned, setPinned] = useState<Set<string>>(() => new Set());
  const [archived, setArchived] = useState<Set<string>>(() => new Set());
  const [showArchived, setShowArchived] = useState(false);
  const searchQuery = search.trim();
  const searchKey = JSON.stringify([searchQuery, showArchived]);
  const [searchResponse, setSearchResponse] = useState<{
    key: string; results: SearchResult[]; truncated: boolean; error?: string;
  }>();
  const currentSearch = searchResponse?.key === searchKey ? searchResponse : undefined;
  const searchResults = currentSearch?.results ?? [];
  const searchTruncated = currentSearch?.truncated ?? false;
  const searching = searchQuery.length >= 2 && !currentSearch;
  const searchError = currentSearch?.error ?? "";
  const [located, setLocated] = useState("");
  const [startRuntime, setStartRuntime] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebar, setSidebar] = useState<boolean>();
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [submitting, setRunning] = useState(false);
  const navigationVersion = useRef(0);
  const renderVersion = navigationVersion.current;
  const [cancelPending, setCancelPending] = useState(false);
  const [stoppingRuns, setStoppingRuns] = useState<Set<string>>(new Set());
  const stoppingRequests = useRef(new Set<string>());
  const [copied, setCopied] = useState(false);
  const [legacyApproval, setApproval] = useState<ClaudeApproval | null>(null);
  const [showTrust, setShowTrust] = useState(false);
  const [picker, setPicker] = useState(false);
  const [away, setAway] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const drafts = useRef(new Map<string, string>());
  const draftKey = id || "new:" + cwd;
  const abort = useRef<AbortController | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const leavingTail = useRef<number | null>(null);
  const animatingJump = useRef(false);
  const followLatest = useCallback(() => {
    leavingTail.current = null;
    animatingJump.current = false;
    follow.current = true;
    setAway(false);
  }, []);
  const jumpTo = useCallback((top: number, behavior: ScrollBehavior) => {
    const el = transcript.current;
    if (!el) return;
    const end = el.scrollHeight - el.clientHeight;
    if (top >= end - 1 || end <= 1) {
      followLatest();
      el.scrollTop = end;
      return;
    }
    // Detach before the first animation frame. A queued scroll event may
    // still report the old position, even after a new message has arrived.
    follow.current = false;
    leavingTail.current = el.scrollTop;
    animatingJump.current = behavior === "smooth";
    setAway(true);
    el.scrollTo({ top: Math.max(0, top), behavior });
  }, [followLatest]);
  const interruptJump = useCallback(() => {
    const el = transcript.current;
    if (!animatingJump.current || !el) return;
    // Some browsers keep animating even after a wheel or touch gesture.
    animatingJump.current = false;
    leavingTail.current = null;
    el.scrollTo({ top: el.scrollTop, behavior: "instant" });
    if (el.scrollHeight - el.clientHeight - el.scrollTop <= 1) followLatest();
  }, [followLatest]);
  const input = useRef<HTMLTextAreaElement>(null);
  const composition = useRef(-Infinity);
  const searchField = useRef<HTMLInputElement>(null);
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [live, setLive] = useState<TaskSnapshot>();
  const [finishedDetails, setFinishedDetails] = useState<ReturnType<typeof finalDetails>>();
  const visibleTasks = tasks
    .filter((t) => !t.ended)
    .concat(tasks.filter((t) => t.ended).slice(0, prefs.recentTasks));
  const [tasksOpen, setTasksOpen] = useState(false);
  const [deferred, setDeferred] = useState("");
  const [planRequested, setPlanRequested] = useState(false);
  const selected = tasks.find((t) => t.id === id);
  const activeTask = selected && !selected.ended ? selected : undefined;
  const details = selected?.ended && selected.cwd === cwd && finishedDetails?.id === id &&
    finishedDetails.runId === selected.runId ? finishedDetails : undefined;
  const baseMessages = useMemo(() => reconcileAgents(savedMessages, details), [savedMessages, details]);
  const snapshot = live && live.id === id && live.runId === activeTask?.runId ? live : undefined;
  const running = submitting || !!activeTask;
  const stopping = cancelPending || activeTask?.status === "stopping" ||
    (!!activeTask && stoppingRuns.has(activeTask.runId));
  const usage = snapshot?.usage ?? savedUsage;
  const approval = snapshot?.approval ?? legacyApproval;
  const messages = useMemo(
    () => (snapshot ? [...baseMessages, ...snapshot.turn] : baseMessages),
    [baseMessages, snapshot],
  );
  const persistedRows = useMemo(() => baseMessages.map(asPiMessage), [baseMessages]);
  const rows = useMemo(
    () => (snapshot ? persistedRows.concat(snapshot.turn.map(asPiMessage)) : persistedRows),
    [persistedRows, snapshot],
  );
  const anchors = useMemo(() => getTurnAnchors(rows), [rows]);
  // useTurnNavigation consumes a dense list of visible anchors and assistant rows.
  const navigation = useMemo(() => {
    let count = 0;
    const indices = rows.map((row, i) => (hasTurnRef(row, anchors[i]) ? count++ : -1));
    return { indices, count };
  }, [rows, anchors]);
  const messageRefs = useMessageRefs(navigation.count);
  const hasTurns = anchors.includes(true);
  const minimap = prefs.navigation && !mobile && hasTurns;
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const navigationProps = {
    messages: rows,
    getStreamingMessage: emptyStream,
    scrollContainer: transcript,
    jumpTo,
    messageRefs,
    onRevealHistory: noHistory,
    turnsBefore: 0,
    turnAnchors: anchors,
  };
  const prompts = useMemo(
    () => [...new Set(baseMessages.filter((m) => m.role === "user" && !m.tool).map((m) => m.text))].reverse(),
    [baseMessages],
  );
  useScrollbarVisibility(transcript);

  async function refresh(signal?: AbortSignal) {
    const data: Catalog = await (await request("", { signal })).json();
    if (signal?.aborted) return;
    setCatalog(data);
    if (data.uiState) {
      setPinned(new Set(data.uiState.pinned ?? []));
      setArchived(new Set(data.uiState.archived ?? []));
    }
    setCwd((prev) => prev || data.defaultCwd);
    return data;
  }

  useEffect(() => {
    const initial = new AbortController();
    const version = navigationVersion.current;
    const { signal } = initial;
    const selected = new URLSearchParams(location.hash.slice(1)).get("session");
    void refresh(signal)
      .then(async (data) => {
        const pending = data?.tasks?.find((t) => t.id === selected && !t.ended);
        const saved =
          data?.sessions.find((item) => item.sessionId === selected) ??
          (pending && { sessionId: pending.id, cwd: pending.cwd });
        if (!saved || signal.aborted || version !== navigationVersion.current) return;
        setReading(true);
        const path = "?" + new URLSearchParams({ id: saved.sessionId, cwd: saved.cwd });
        const history = await (await request(path, { signal })).json();
        if (signal.aborted || version !== navigationVersion.current) return;
        setId(saved.sessionId);
        setCwd(saved.cwd);
        setMessages(history.messages);
        setReadOnlyReason(history.readOnly ?? "");
        setUsage(history.usage);
      })
      .catch((e) => {
        if (!signal.aborted && version === navigationVersion.current) setError(e.message);
      })
      .finally(() => {
        if (!signal.aborted && version === navigationVersion.current) setReading(false);
      });
    return () => {
      initial.abort();
      abort.current?.abort();
    };
  }, []);

  const stopSelected = useEffectEvent(() => stop());
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || showTrust || picker || (mobile && directoryOpen))
        return;
      if (event.key === "Escape") {
        if (historyOpen) setHistoryOpen(false);
        else if (!approval && !document.querySelector("dialog[open]") && !activePanel) stopSelected();
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !approval) {
        event.preventDefault();
        setSidebar(true);
        requestAnimationFrame(() => searchField.current?.focus());
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [showTrust, picker, approval, historyOpen, mobile, directoryOpen, activePanel]);

  useEffect(() => {
    if (!submitting) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const stop = () => abort.current?.abort();
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", stop);
    window.addEventListener("offline", stop);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("offline", stop);
    };
  }, [submitting]);

  useEffect(() => {
    if (follow.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [messages, approval]);

  useEffect(() => {
    if (input.current) {
      input.current.style.height = "auto";
      input.current.style.height = input.current.scrollHeight + "px";
    }
  }, [draft]);

  useEffect(() => {
    if (searchQuery.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const path = "/search?" + new URLSearchParams({ q: searchQuery, archived: showArchived ? "1" : "0" });
      void request(path, { signal: controller.signal })
        .then((response) => response.json())
        .then((data: { matches?: SearchResult[]; truncated?: boolean }) => {
          if (controller.signal.aborted) return;
          const matches = Array.isArray(data.matches) ? data.matches : [];
          setSearchResponse({
            key: searchKey,
            results: matches.slice(0, prefs.searchLimit),
            truncated: data.truncated === true || matches.length > prefs.searchLimit,
          });
        })
        .catch((reason: Error) => {
          if (!controller.signal.aborted) {
            setSearchResponse({ key: searchKey, results: [], truncated: false, error: reason.message });
          }
        });
    }, prefs.searchDelay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, searchKey, showArchived, archived, refreshKey, prefs.searchDelay, prefs.searchLimit]);

  useEffect(() => {
    if (!located) return;
    const frame = requestAnimationFrame(() => {
      const target = [
        ...(transcript.current?.querySelectorAll<HTMLElement>("[data-claude-locator]") ?? []),
      ].find((element) => element.dataset.claudeLocator === located);
      const el = transcript.current;
      if (!target || !el) return;
      const rect = target.getBoundingClientRect();
      jumpTo(el.scrollTop + rect.top - el.getBoundingClientRect().top + (rect.height - el.clientHeight) / 2, "smooth");
    });
    const clear = setTimeout(() => setLocated(""), 2400);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(clear);
    };
  }, [located, id, reading, jumpTo]);

  const busy = running || reading;
  const navigating = submitting || reading;
  const attachments = useAttachments(draftKey, busy);
  const recovery = useSubmissionRecovery(draftKey, async (key) => {
    const response = await request("/tasks", {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "status", requestId: key }),
    });
    const { status } = await response.json();
    if (status !== "accepted") return false;
    void refresh().catch(() => setSyncIssue(true));
    return true;
  });
  async function taskAction(task: TaskInfo) {
    const version = navigationVersion.current;
    const key = task.runId;
    if (stoppingRequests.current.has(key) || task.status === "stopping") return true;
    stoppingRequests.current.add(key);
    setStoppingRuns(new Set(stoppingRequests.current));
    try {
      const res = await request("/tasks", {
        signal: AbortSignal.timeout(5000),
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: task.ended ? "dismiss" : "stop", id: task.id, runId: task.runId }),
      });
      const { tasks: latest }: { tasks: TaskInfo[] } = await res.json();
      const match = latest.find((item) => item.runId === key);
      // A late acknowledgement may never replace a newer run or terminal state.
      setTasks((prev) => prev.flatMap((item) => {
        if (item.runId !== key) return [item];
        if (task.ended) return [];
        return item.ended ? [item] : match ? [match] : [];
      }));
      return true;
    } catch (e) {
      if (version === navigationVersion.current) setError((e as Error).message);
      return false;
    } finally {
      stoppingRequests.current.delete(key);
      setStoppingRuns(new Set(stoppingRequests.current));
    }
  }
  function adoptTask(task: TaskInfo) {
    setTasks((prev) => [
      prev.find((item) => item.id === task.id && (item.runId === task.runId || item.started > task.started)) ?? task,
      ...prev.filter((item) => item.id !== task.id),
    ]);
    setLive((prev) => prev?.id === task.id ? prev : { id: task.id, runId: task.runId, turn: [] });
    setId(task.id);
    setReadOnlyReason("");
    rememberSession(task.id);
    setCwd(task.cwd);
    if (trusted) setTrustedPath(task.cwd);
  }
  type Submission = { key: string; cancel?: Promise<boolean> };
  const submission = useRef<Submission | null>(null);
  const unconfirmed = useRef(new Set<string>());
  async function cancelByKey(key: string) {
    try {
      const response = await request("/tasks", {
        method: "POST",
        signal: AbortSignal.timeout(5000),
        keepalive: true,
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", requestId: key }),
      });
      if ((await response.json()).accepted !== true) return false;
      unconfirmed.current.delete(key);
      return true;
    } catch {
      return false;
    }
  }
  function stop() {
    const pending = submission.current;
    if (pending) {
      if (pending.cancel) return;
      setCancelPending(true);
      unconfirmed.current.add(pending.key);
      pending.cancel = cancelByKey(pending.key);
      void pending.cancel.then((accepted) => {
        if (submission.current !== pending) return;
        // Disconnect the pending POST only after server acknowledgement.
        if (accepted) abort.current?.abort();
        else {
          setCancelPending(false);
          setError("停止请求未确认，等待任务响应");
          pending.cancel = undefined;
        }
      });
      return;
    }
    if (activeTask) void taskAction(activeTask);
    else abort.current?.abort();
  }
  const slash = useSlashCommands({
    onNotice: setError,
    cwd,
    sessionId: id,
    trusted,
    draft,
    setDraft,
    input,
    disabled: busy || picker || showTrust,
    onLocal(name, args) {
      switch (name) {
        case "new":
        case "clear":
          if (!id) attachments.clear();
          void open("", cwd, true);
          break;
        case "resume":
          setSidebar(true);
          requestAnimationFrame(() => searchField.current?.focus());
          break;
        case "tasks":
          setSidebar(true);
          setTasksOpen(true);
          break;
        case "terminal":
          setActivePanel("terminal");
          break;
        case "context":
          window.alert(
            usage
              ? "上下文已使用 " + usage.used + " / " + (usage.total ?? "未知") + " tokens"
              : "当前会话暂无上下文用量",
          );
          break;
        case "plan":
          if (trusted) setPlan(!plan);
          else {
            setPlanRequested(true);
            setShowTrust(true);
          }
          break;
        case "model":
          if (args) chooseModel(args === "default" ? "" : args);
          else document.querySelector<HTMLElement>('[aria-label="模型"]')?.click();
          break;
        case "effort": {
          const select = document.querySelector<HTMLSelectElement>('select[aria-label="Effort"]');
          if (!args) {
            select?.focus();
            try {
              select?.showPicker();
            } catch {}
          } else if (args === "default" || Array.from(select?.options ?? []).some((o) => o.value === args))
            setEffort(args === "default" ? "" : args);
          else setError("不支持的 Effort 等级");
          break;
        }
      }
    },
  });
  const mentions = useMentions(cwd, draft, setDraft, input, busy || picker || showTrust);
  const [syncIssue, setSyncIssue] = useState(false);
  const [cliSession, setCliSession] = useState("");
  const cliBusy = !!id && id === cliSession;
  const connected = useClaudeSync({
    onCliBusy: setCliSession,
    id,
    cwd,
    busy,
    onTasks(update) {
      setTasks((prev) =>
        prev.length === update.tasks.length &&
        prev.every(
          (t, i) =>
            t.runId === update.tasks[i].runId &&
            t.status === update.tasks[i].status &&
            t.turnEnd === update.tasks[i].turnEnd &&
            JSON.stringify(t.actual) === JSON.stringify(update.tasks[i].actual) &&
            t.error === update.tasks[i].error,
        )
          ? prev
          : update.tasks,
      );
      setLive(update.live);
      if (update.live?.turnEnd && update.live.id === id) setFinishedDetails(finalDetails(update.live));
      else if (update.live) setFinishedDetails(undefined);
    },
    onList(signal) {
      return refresh(signal)
        .then(() => {
          if (!signal.aborted) setSyncIssue(false);
        })
        .catch((reason) => {
          if (!signal.aborted) setSyncIssue(true);
          throw reason;
        });
    },
    onHistory(signal) {
      if (!id) return;
      const query = "?" + new URLSearchParams({ id, cwd });
      return request(query, { signal })
        .then((res) => res.json())
        .then((data) => {
          if (signal.aborted || abort.current || renderVersion !== navigationVersion.current) return;
          setMessages(data.messages);
          setReadOnlyReason(data.readOnly ?? "");
          setUsage(data.usage);
          setRefreshKey((v) => v + 1);
        })
        .catch((reason) => {
          if (!signal.aborted) setSyncIssue(true);
          throw reason;
        });
    },
  });
  useEffect(() => {
    // Only retry explicit stop intents. Background runs survive a disconnect.
    function reconcile() {
      for (const key of unconfirmed.current) {
        if (submission.current?.key !== key) void cancelByKey(key);
      }
    }
    if (connected) reconcile();
    window.addEventListener("online", reconcile);
    return () => window.removeEventListener("online", reconcile);
  }, [connected]);
  const current = catalog?.sessions.find((session) => session.sessionId === id);
  // A cancelled run can finish before the CLI writes any assistant row.
  const last = messages.at(-1);
  const priorTurn = selected && current && current.lastModified < selected.started &&
    selected.turnEnd !== last?.turnEnd;
  const taskNotice = selected?.ended && !running && (!last?.turnEnd || priorTurn) &&
    (!current || current.lastModified <= selected.ended)
    ? selected.turnEnd ? turnNotice(selected.turnEnd, last?.role === "assistant") : selected.error
    : undefined;
  const archivedCount = useMemo(
    () => (catalog?.sessions ?? []).filter((session) => archived.has(session.sessionId)).length,
    [archived, catalog],
  );
  const groups = useMemo(() => {
    const groups = new Map<string, Session[]>();
    const sessions = (catalog?.sessions ?? []).filter(
      (session) => archived.has(session.sessionId) === showArchived,
    );
    if (!showArchived)
      for (const t of tasks)
        if (!t.ended && !sessions.some((s) => s.sessionId === t.id))
          sessions.unshift({ sessionId: t.id, cwd: t.cwd, summary: t.summary, lastModified: t.started });
    const needle = foldSearchText(searchQuery);
    for (const item of sessions) {
      if (!foldSearchText([item.cwd, item.summary, item.sessionId].join(" ")).includes(needle)) continue;
      if (!groups.has(item.cwd)) groups.set(item.cwd, []);
      groups.get(item.cwd)!.push(item);
    }
    for (const items of groups.values())
      items.sort(
        (a, b) =>
          Number(pinned.has(b.sessionId)) - Number(pinned.has(a.sessionId)) ||
          b.lastModified - a.lastModified,
      );
    return groups;
  }, [archived, catalog, pinned, searchQuery, showArchived, tasks]);

  async function changeUiState(action: SessionUiAction, key: string) {
    const response = await request("/ui-state", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ action, id: key }),
    });
    const state: ClaudeUiState = await response.json();
    setPinned(new Set(state.pinned ?? []));
    setArchived(new Set(state.archived ?? []));
  }

  async function open(nextId: string, path: string, force = false, locate?: string) {
    if (submitting) return;
    if (!force && !nextId && !id && path === cwd && draft.trim() && !window.confirm("清空当前草稿并新建会话？")) return;
    const version = ++navigationVersion.current;
    setReading(true);
    setError("");
    try {
      const data = nextId
        ? await (await request("?" + new URLSearchParams({ id: nextId, cwd: path }))).json()
        : { messages: [] };
      if (version !== navigationVersion.current) return;
      const nextDraftKey = nextId || "new:" + path;
      if (nextDraftKey !== draftKey) {
        if (force) drafts.current.delete(draftKey);
        else drafts.current.set(draftKey, draft);
        setDraft(drafts.current.get(nextDraftKey) || "");
      } else if (!nextId) setDraft("");
      if (nextId !== id || !nextId) {
        switchChoices(nextId);
      }
      if (path !== cwd) {
        setTrustedPath(undefined);
        setActivePanel(null);
      }
      setHistoryOpen(false);
      setCopied(false);
      setDeferred("");
      setId(nextId);
      rememberSession(nextId);
      setCwd(path);
      followLatest();
      setMessages(data.messages);
      setReadOnlyReason("readOnly" in data ? data.readOnly ?? "" : "");
      setUsage(data.usage);
      setLocated(locate ?? "");
      if (matchMedia("(max-width: 720px)").matches) setSidebar(false);
    } catch (e) {
      if (version === navigationVersion.current) setError((e as Error).message);
    } finally {
      if (version === navigationVersion.current) setReading(false);
    }
  }

  function changeNewProject(path: string) {
    if (path !== cwd) {
      drafts.current.set(draftKey, draft);
      setDraft(drafts.current.get("new:" + path) || "");
    }
    setCwd(path);
  }

  async function openSearchResult(result: SearchResult) {
    const locator =
      result.kind === "tool" && result.toolUseId
        ? "tool:" + result.toolUseId
        : result.uuid
          ? "message:" + result.uuid
          : undefined;
    await open(result.sessionId, result.cwd, false, locator);
  }

  async function send(directCliCommand = false) {
    const files = attachments.files;
    const prompt = slash.resolvePrompt(
      directCliCommand ? draft : draft.trim() || (files.length ? "请查看所附文件。" : ""),
      directCliCommand,
    );
    if (readOnlyReason || cliBusy || attachments.loading || busy || abort.current || !prompt || !cwd || !catalog || picker || showTrust)
      return;
    if (slash.handleSubmit(prompt)) return;
    if (effort && !levels.some((l) => l === effort)) {
      setError("当前模型不支持该 Effort，请重新选择");
      return;
    }
    const ctrl = new AbortController();
    const pending: Submission = { key: crypto.randomUUID() };
    submission.current = pending;
    abort.current = ctrl;
    setRunning(true);
    setError("");
    setDraft("");
    drafts.current.delete(draftKey);
    setHistoryOpen(false);
    followLatest();
    const history = [...messages, { role: "user", text: prompt, attachments: files }];
    setMessages(history);
    const turn: Message[] = [];
    let started = false;
    let accepted = false;
    const original = { key: pending.key, draftKey, text: draft, files };
    try {
      const res = await request("", {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          ...headers,
          "x-claude-background": "1",
          "x-claude-request": pending.key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          attachments: files.length ? files : undefined,
          id: id || undefined,
          cwd,
          prompt,
          directCliCommand: directCliCommand || undefined,
          ...turnFields(trusted, model, effort, permission, tools, { id, cwd }),
        }),
      });
      if (res.status === 202) {
        const { task }: { task: TaskInfo } = await res.json();
        if (!task?.runId || !task.id || !task.cwd) throw Error("无法确认提交状态");
        accepted = true;
        const requested = !!pending.cancel || unconfirmed.current.has(pending.key);
        if (pending.cancel && await pending.cancel) throw new DOMException("已取消", "AbortError");
        submission.current = null;
        adoptTask(task);
        if (requested) {
          setError("");
          if (task.ended || await taskAction(task)) unconfirmed.current.delete(pending.key);
        }
        attachments.clear();
        return;
      }
      submission.current = null;
      if (pending.cancel || unconfirmed.current.has(pending.key)) ctrl.abort();
      await receiveTaskEvents(res, (event) => {
        if (event.usage) setUsage(event.usage);
        if (event.cwd) {
          setCwd(event.cwd);
          if (trusted) setTrustedPath(event.cwd);
        }
        if (event.id) {
          started = true;
          accepted = true;
          setId(event.id);
          rememberSession(event.id);
        }
        if (event.approval !== undefined) setApproval(event.approval);
        appendDelta(turn, event);
        if (event.tool || event.delta || event.turnEnd || event.replaceTurn) setMessages([...history, ...turn]);
      });
      accepted = true;
      attachments.clear();
    } catch (e) {
      const cancelled = !!pending.cancel && (await pending.cancel || (e as Error).message === "提交已取消");
      if (!started) {
        setMessages(messages);
        const refused = e instanceof ClaudeRequestError && e.status < 500 && e.message !== "重复提交";
        if (cancelled || (refused && !accepted)) {
          setDraft(draft);
        } else {
          if (!accepted) recovery.add({ ...original, uncertain: true });
          attachments.clear();
        }
      } else {
        attachments.clear();
        setMessages([
          ...history,
          ...turn.map((row): Message => {
            const tool = row.tool;
            if (tool && (tool.status === "running" || tool.status === "pending"))
              return {
                ...row,
                tool: { ...tool, status: "error", output: "会话中断，未收到工具结果。请检查项目状态。" },
              };
            return row;
          }),
        ]);
      }
      if (cancelled) unconfirmed.current.delete(pending.key);
      setError(cancelled ? "" : ctrl.signal.aborted ? "连接已中断，请核对后台任务状态。" : (e as Error).message);
      ctrl.abort();
    } finally {
      setApproval(null);
      submission.current = null;
      abort.current = null;
      setRunning(false);
      setCancelPending(false);
      setRefreshKey((v) => v + 1);
      void refresh().catch((e) => {
        if (renderVersion === navigationVersion.current) setError(e.message);
      });
    }
  }

  function rememberSession(sessionId: string) {
    const url = new URL(location.href);
    url.hash = sessionId ? new URLSearchParams({ session: sessionId }).toString() : "";
    window.history.replaceState(window.history.state, "", url);
  }

  async function decide(allow: boolean, answers?: Record<string, string>) {
    const requestId = approval?.requestId;
    if (!requestId) throw Error("审批请求已结束");
    await request("/approval", {
      method: "POST",
      signal: abort.current?.signal,
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, allow, answers }),
    });
    setApproval((prev) => (prev?.requestId === requestId ? null : prev));
  }

  // Keep actions current without invalidating every committed row during token streaming or typing.
  const handlers = { open, refresh, adoptTask };
  const latestActions = useRef(handlers);
  useLayoutEffect(() => {
    latestActions.current = handlers;
  });
  const actions = useMemo(
    () => ({
      onTask: (task: TaskInfo) => {
        latestActions.current.adoptTask(task);
        setPermission((p) => (p === "bypassPermissions" ? null : p));
        setMessages([]);
      },
      onRestored: () => setRefreshKey((value) => value + 1),
      onOpen: async (nextId: string) => {
        await latestActions.current.open(nextId, cwd);
        await latestActions.current.refresh();
      },
    }),
    [cwd],
  );
  const runId = activeTask?.runId;
  const indices = navigation.indices;
  const renderRow = makeRowRenderer(messages, indices, runId);
  function makeRowRenderer(messages: Message[], indices: number[], runId?: string) {
    const renderRow = (message: Message, index: number) => (
      <div
        key={message.tool?.id ?? index}
        data-claude-locator={
          message.tool ? "tool:" + message.tool.id : message.uuid ? "message:" + message.uuid : undefined
        }
        className={
          (message.tool
            ? "tool:" + message.tool.id
            : message.uuid
              ? "message:" + message.uuid
              : undefined) === located
            ? styles.located
            : undefined
        }
        ref={(el) => {
          const refIndex = indices[index];
          if (refIndex >= 0) messageRefs.current[refIndex] = el;
        }}
      >
        <MessageAttachments files={message.attachments} />
        {message.turnEnd ? (
          <div role={message.turnEnd === "error" ? "alert" : "status"} className={styles.status} data-turn-end={message.turnEnd}>
            {message.text}
          </div>
        ) : message.tool ? (
          <ToolCard tool={message.tool} session={id} cwd={cwd} runId={runId} />
        ) : (
          <MessageView
            message={asPiMessage(message)}
            assistantBody={
              message.commandOutput
                ? commandBody(
                    message,
                    !!message.uuid && located === "message:" + message.uuid,
                    cwd,
                    openChatFile,
                  )
                : undefined
            }
            cwd={cwd}
            onOpenFile={openChatFile}
            modelNames={modelNames}
            isStreaming={
              running &&
              (!!runId || !activeTask) &&
              index === messages.length - 1 &&
              message.role === "assistant"
            }
          />
        )}
        {id && !readOnlyReason && message.uuid && !message.commandOutput && (
          <MessageActions
            key={message.uuid}
            id={id}
            cwd={cwd}
            busy={busy || cliBusy}
            messages={messages}
            index={index}
            trusted={trusted}
            model={model}
            effort={effort}
            permission={permission}
            tools={tools}
            {...actions}
          />
        )}
      </div>
    );
    return renderRow;
  }
  // A managed turn is rendered separately. While it streams, the persisted prefix stays fixed.
  const historyElements = useMemo(() => {
    const indices = persistedRows;
    const anchors = getTurnAnchors(indices);
    let count = 0;
    const refs = indices.map((row, i) => (hasTurnRef(row, anchors[i]) ? count++ : -1));
    return renderToolGroups(
      baseMessages,
      makeRowRenderer(baseMessages, refs, undefined),
      located,
      id,
      0,
      prefs,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    prefs,
    persistedRows,
    baseMessages,
    id,
    cwd,
    busy,
    cliBusy,
    trusted,
    model,
    effort,
    tools,
    permission,
    located,
    running,
    readOnlyReason,
    actions,
    messageRefs,
  ]);

  function copyResume() {
    const windows = typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);
    void copyText(resumeCommand(cwd, id, windows ? "win32" : "posix"))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setError("复制失败，请检查剪贴板权限。"));
  }

  const workspace = (
    <div
      ref={panel.panelRef}
      className={styles.shell}
      data-sidebar={sidebar}
      data-panel={readOnlyReason ? undefined : activePanel ?? undefined}
      lang="zh-CN"
      style={
        {
          "--chat-content-max-width": appearance.width + "px",
          "--chat-content-font-size": appearance.fontSize + "px",
          "--chat-font-size-offset": appearance.fontSize - 14 + "px",
        } as CSSProperties
      }
    >
      {approval && deferred !== approval.requestId && (
        <Approval
          key={approval.requestId}
          request={approval}
          onDecision={decide}
          onStop={stop}
          onLater={activeTask ? () => setDeferred(approval.requestId) : undefined}
        />
      )}
      {showTrust && (
        <TrustProject
          cwd={cwd}
          close={(accepted) => {
            if (accepted) {
              setTrustedPath(cwd);
              beforePlan.current = "strict";
              if (planRequested) setPermission("plan");
            }
            setPlanRequested(false);
            setShowTrust(false);
          }}
        />
      )}
      {picker && (
        <DirectoryPicker
          initialPath={cwd}
          onCancel={() => setPicker(false)}
          onSelect={(path) => {
            if (readOnlyReason && id) {
              setPicker(false);
              void open(id, path, true);
              return;
            }
            changeNewProject(path);
            setActivePanel(null);
            switchChoices("");
            setTrustedPath(undefined);
            setPicker(false);
          }}
        />
      )}
      {settingsOpen && (
        <Settings
          startRuntime={startRuntime}
          onSaved={() => {
            setRefreshKey((v) => v + 1);
            void refresh().catch((e) => setError(e.message));
          }}
          runtime={
            <Runtime
              data={runtime}
              actual={selected?.actual}
              busy={busy}
              tools={tools}
              onTools={setTools}
              overrides={[
                model,
                effort,
                trusted ? permission : "未启用工具",
                trusted ? (Array.isArray(tools) ? "自定义" : tools) : "",
              ]}
            />
          }
          cwd={cwd}
          trusted={trusted}
          onClose={() => {
            setSettingsOpen(false);
            setStartRuntime(false);
          }}
          busy={busy}
        />
      )}
      <aside className={"session-sidebar " + styles.sidebar}>
        <div className="sidebar-header">
          <strong className={styles.brand}>
            Douby Desk{" "}
            <span
              className={styles.sync}
              data-online={connected && !syncIssue}
              title={connected && !syncIssue ? "CLI 会话同步在线" : "CLI 同步连接中或暂不可用"}
              aria-label={connected && !syncIssue ? "同步在线" : "同步暂不可用"}
            />
          </strong>
          <button className="sidebar-new-button" disabled={navigating} onClick={() => open("", cwd)}>
            <PlusIcon />
            新建
          </button>
          <button
            className="sidebar-search-toggle"
            title="刷新会话和消息"
            disabled={navigating}
            onClick={() => {
              setError("");
              void refresh().catch((e) => setError(e.message));
              if (id) void open(id, cwd);
            }}
          >
            <RefreshIcon />
          </button>
        </div>
        <div className="sidebar-search">
          <input
            ref={searchField}
            className="sidebar-search-input"
            type="search"
            aria-label="搜索会话"
            placeholder={showArchived ? "搜索已归档会话与内容" : "搜索会话、消息、工具与项目  ⌘ K"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && searchResults.length > 0) {
                e.preventDefault();
                void openSearchResult(searchResults[0]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (search) setSearch("");
                else e.currentTarget.blur();
              }
            }}
          />
        </div>
        <div className={styles.sidebarModes} role="group" aria-label="会话视图">
          <button
            type="button"
            data-session-view="active"
            aria-pressed={!showArchived}
            onClick={() => setShowArchived(false)}
          >
            会话
          </button>
          <button
            type="button"
            data-session-view="archived"
            aria-pressed={showArchived}
            disabled={!archivedCount && !showArchived}
            onClick={() => setShowArchived(true)}
          >
            已归档{archivedCount ? " " + archivedCount : ""}
          </button>
        </div>
        <div className={styles.tasks}>
          <button aria-expanded={tasksOpen} onClick={() => setTasksOpen(!tasksOpen)}>
            {tasksOpen ? "▾" : "▸"} 后台任务 · {tasks.filter(pendingTask).length}
            {tasks.some((t) => t.status === "approval") ? " · 待审批" : ""}
          </button>
          {tasksOpen && (
            <section>
              {!visibleTasks.length && "暂无任务"}
              {visibleTasks.map((t) => (
                <div key={t.runId}>
                  <button
                    disabled={navigating}
                    title={t.error || t.summary}
                    onClick={() => void open(t.id, t.cwd)}
                  >
                    {t.turnEnd === "permission_denied" ? "工具未获授权" :
                      t.turnEnd === "output_limit" ? "输出已达上限" :
                      t.turnEnd === "context_limit" ? "上下文已满" : labels[t.status]} · {t.summary}
                  </button>
                  <button disabled={t.status === "stopping" || stoppingRuns.has(t.runId)} onClick={() => void taskAction(t)}>
                    {t.ended ? "移除" : "停止"}
                  </button>
                </div>
              ))}
            </section>
          )}
        </div>
        <div className="session-tree">
          <nav className="session-tree-scroll scrollbar-subtle">
            {search.trim().length >= 2 && (
              <section className={styles.searchResults} aria-label="全文搜索结果">
                <div className={styles.searchResultsHead}>
                  <strong>全文搜索</strong>
                  <span>
                    {searching
                      ? "搜索中…"
                      : searchError
                        ? "不可用"
                        : searchResults.length
                          ? searchResults.length + (searchTruncated ? "+" : "") + " 条"
                          : "无匹配"}
                  </span>
                </div>
                {searchError && <p role="alert">{searchError}</p>}
                {!searching && !searchError && !searchResults.length && (
                  <p>{showArchived ? "当前归档中未找到相关内容" : "当前会话中未找到相关内容"}</p>
                )}
                {searchResults.map((result, index) => (
                  <button
                    type="button"
                    className={styles.searchResult}
                    data-search-result={result.kind}
                    key={
                      result.sessionId +
                      ":" +
                      result.kind +
                      ":" +
                      (result.toolUseId ?? result.uuid ?? "") +
                      ":" +
                      index
                    }
                    disabled={navigating}
                    title={result.snippet}
                    onClick={() => void openSearchResult(result)}
                  >
                    <span className={styles.searchResultKind} data-kind={result.kind}>
                      {searchKindLabels[result.kind]}
                    </span>
                    <span className={styles.searchResultBody}>
                      <strong>{result.summary || "未命名会话"}</strong>
                      <span dir="auto">{highlightSearch(result.snippet, search)}</span>
                    </span>
                    <span className={styles.searchResultMeta}>
                      {archived.has(result.sessionId) ? "已归档 · " : ""}
                      {formatShortRelativeTime(new Date(result.lastModified), "zh-CN")}
                    </span>
                  </button>
                ))}
              </section>
            )}
            {!groups.size && search.trim().length < 2 && (
              <div className="session-tree-message">
                {catalog
                  ? showArchived
                    ? "暂无已归档会话"
                    : "暂无匹配的会话"
                  : error || "正在读取本机会话…"}
              </div>
            )}
            {[...groups].map(([path, items]) => (
              <details key={path} open className={styles.group}>
                <summary className="session-tree-row session-tree-group" title={path}>
                  <span className="session-tree-group-toggle">
                    <ChevronIcon size={12} className="session-tree-chevron" />
                    <span className="session-tree-group-name">{projectNameOf(path)}</span>
                  </span>
                  <button
                    className="sidebar-tool-button"
                    title={"在此项目新建会话 · " + path}
                    disabled={navigating}
                    onClick={(e) => {
                      e.preventDefault();
                      void open("", path);
                    }}
                  >
                    <PlusIcon />
                  </button>
                </summary>
                {items.map((item) => (
                  <div
                    className={
                      "session-tree-row session-tree-session" +
                      (id === item.sessionId ? " is-selected" : "") +
                      (archived.has(item.sessionId) ? " is-archived" : "")
                    }
                    key={item.sessionId}
                  >
                    <button
                      className="session-tree-main"
                      disabled={submitting}
                      onClick={() => open(item.sessionId, path)}
                      title={item.summary}
                      aria-current={id === item.sessionId}
                    >
                      {pinned.has(item.sessionId) && (
                        <PinIcon size={11} className={styles.pinIndicator} label="已置顶" />
                      )}
                      <span className="session-tree-title">{item.summary || "未命名会话"}</span>
                      <span className="session-tree-meta">
                        {tasks.some((t) => t.id === item.sessionId && !t.ended) ? (
                          labels[tasks.find((t) => t.id === item.sessionId)!.status]
                        ) : running && item.sessionId === id ? (
                          approval ? (
                            <span className="session-tree-awaiting" aria-label="等待审批" />
                          ) : (
                            <SpinnerIcon />
                          )
                        ) : (
                          formatShortRelativeTime(new Date(item.lastModified), "zh-CN")
                        )}
                      </span>
                    </button>
                    <SessionActions
                      session={item}
                      pinned={pinned.has(item.sessionId)}
                      archived={archived.has(item.sessionId)}
                      onState={changeUiState}
                      busy={navigating || (item.sessionId === id && (!!readOnlyReason || cliBusy)) || tasks.some((t) => t.id === item.sessionId && !t.ended)}
                      onChange={async (action, key) => {
                        if (action === "delete") {
                          drafts.current.delete(key);
                          if (id === key && renderVersion === navigationVersion.current) {
                            attachments.clear();
                            await open("", path, true);
                            drafts.current.delete(key);
                          }
                        }
                        await refresh();
                        if (action === "fork" && renderVersion === navigationVersion.current)
                          await latestActions.current.open(key, path);
                      }}
                    />
                  </div>
                ))}
              </details>
            ))}
          </nav>
        </div>
      </aside>
      <div
        className={"panel-resize-handle " + styles.handle + (panel.isResizing ? " is-resizing" : "")}
        {...panel.separatorProps}
      />
      <button className={styles.shade} aria-label="收起会话" onClick={() => setSidebar(false)} />
      <main className={styles.main} {...attachments.dropProps}>
        <header className="sidebar-header">
          <button
            className="sidebar-search-toggle"
            title="切换会话列表"
            aria-label="切换会话列表"
            onClick={() =>
              setSidebar(sidebar === undefined ? matchMedia("(max-width: 720px)").matches : !sidebar)
            }
          >
            <SearchIcon />
            <span className={styles.label}>会话</span>
          </button>
          <span className={styles.brand} title={cwd}>
            {current?.summary || (id ? "Douby Desk" : "新会话")}
          </span>
          {mobile && prefs.navigation && (
            <button
              className="sidebar-search-toggle"
              aria-label="打开对话目录"
              aria-controls="chat-minimap-panel"
              aria-expanded={directoryOpen}
              data-mobile-toolbar-minimap="true"
              disabled={!hasTurns}
              onClick={() => setDirectoryOpen(true)}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4 7h.1M4 12h.1M4 17h.1M8 7h12M8 12h12M8 17h12" />
              </svg>
            </button>
          )}
          {(
            [
              ["files", "文件", FolderIcon],
              ["git", "Git Diff", ChangesIcon],
              ["terminal", "终端", TerminalIcon],
            ] as const
          ).map(([tab, label, Icon]) => (
            <button
              className="sidebar-search-toggle"
              key={tab}
              title={label}
              aria-label={label}
              aria-pressed={activePanel === tab}
              disabled={!isAbsoluteProjectPath(cwd) || reading || !!readOnlyReason}
              onClick={() => {
                setActivePanel((prev) => (prev === tab ? null : tab));
                if (mobile) setSidebar(false);
              }}
            >
              <Icon size={15} />
              <span className={styles.label}>{label}</span>
            </button>
          ))}
          {id && (
            <button
              disabled={busy || !!readOnlyReason}
              className="sidebar-search-toggle"
              onClick={copyResume}
              title="复制 Claude Code 续聊命令。请避免 CLI 与网页同时写入同一会话。"
              aria-label={copied ? "已复制" : "复制续聊命令"}
            >
              <CopyIcon />
              <span className={styles.label}>{copied ? "已复制" : "复制续聊命令"}</span>
            </button>
          )}
          <button
            className="sidebar-search-toggle"
            aria-label="设置"
            title="Claude Code 设置"
            onClick={() => setSettingsOpen(true)}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" />
            </svg>
            <span className={styles.label}>设置</span>
          </button>
          <button
            className="sidebar-search-toggle"
            onClick={() => setThemePreference(isDark ? "light" : "dark")}
          >
            {isDark ? "浅色" : "深色"}
          </button>
        </header>
        <div className={styles.work} data-rail={minimap}>
          <div
            ref={transcript}
            className={styles.scroll + " scrollbar-subtle"}
            onWheel={interruptJump}
            onTouchStart={interruptJump}
            onScrollEnd={() => { animatingJump.current = false; }}
            onScroll={(e) => {
              const el = e.currentTarget;
              const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
              if (leavingTail.current !== null && el.scrollTop <= leavingTail.current &&
                  distance < 80 && el.scrollHeight > el.clientHeight) {
                leavingTail.current = el.scrollTop;
                return;
              }
              leavingTail.current = null;
              follow.current = distance < 80;
              setAway(!follow.current);
            }}
          >
            {!id && !busy && !messages.length && (
              <section className={"get-started " + styles.welcome}>
                <h1 className="get-started-title">开始使用 Douby Desk</h1>
                <div className="project-onboarding-grid">
                  {[
                    {
                      icon: TerminalIcon,
                      name: "当前项目",
                      description: projectNameOf(cwd) || cwd,
                      action: () => input.current?.focus(),
                    },
                    {
                      icon: ClockIcon,
                      name: "继续会话",
                      description: "搜索历史消息和项目",
                      action: () => {
                        setSidebar(true);
                        requestAnimationFrame(() => searchField.current?.focus());
                      },
                    },
                    {
                      icon: FolderOpenIcon,
                      name: "打开文件夹…",
                      description: "选择其他项目目录",
                      action: () => setPicker(true),
                    },
                  ].map(({ icon: Icon, name, description, action }) => (
                    <button key={name} className="project-onboarding-option" onClick={action}>
                      <span className="project-onboarding-icon">
                        <Icon size={17} />
                      </span>
                      <span className="project-onboarding-text">
                        <span className="project-onboarding-name">{name}</span>
                        <span className="project-onboarding-hint">{description}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            <div className={"chat-transcript " + styles.column}>
              {historyElements}
              {snapshot &&
                renderToolGroups(snapshot.turn, renderRow, located, id, baseMessages.length, prefs)}
              {!busy && details?.warnings.map((warning, i) => (
                <CommandOutput key={i} message={warning} located={false} />
              ))}
              {taskNotice && (
                <div role={selected?.error ? "alert" : "status"} className={styles.status} data-turn-end={selected?.turnEnd}>
                  {taskNotice}
                </div>
              )}
              {busy && (
                <div className={styles.status}>
                  <SpinnerIcon />
                  {reading ? (
                    "正在读取会话…"
                  ) : stopping ? (
                    "正在停止…"
                  ) : approval ? (
                    <button onClick={() => setDeferred("")}>等待你的审批… 处理审批</button>
                  ) : (
                    "Claude 正在回复…"
                  )}
                </div>
              )}
            </div>
          </div>
          {minimap && (
            <div className={styles.rail}>
              <ChatMinimap key={id} {...navigationProps} />
            </div>
          )}
          {mobile && prefs.navigation && (
            <MobileMinimap
              {...navigationProps}
              open={directoryOpen}
              onClose={() => setDirectoryOpen(false)}
            />
          )}
          <div className={styles.bottom + " chat-input-shell"}>
            {away && (
              <button
                className={styles.latest}
                title="回到底部"
                onClick={() => {
                  followLatest();
                  if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
                }}
              >
                ↓
              </button>
            )}
            <div className={styles.column}>
              <TaskProgress key={id} messages={messages} />

              <div className={styles.path}>
                {id ? (
                  <FolderIcon />
                ) : (
                  <button
                    className="sidebar-tool-button"
                    disabled={busy}
                    title="选择项目目录"
                    onClick={() => setPicker(true)}
                  >
                    <FolderOpenIcon size={16} />
                  </button>
                )}
                <input
                  aria-label="项目绝对路径"
                  placeholder="输入可信项目的绝对路径"
                  value={cwd}
                  title={cwd}
                  readOnly={!!id || busy || !!activePanel}
                  onChange={(e) => {
                    changeNewProject(e.target.value);
                    switchChoices("");
                    setTrustedPath(undefined);
                  }}
                />
                {!id && (
                  <button className={styles.action} disabled={busy} onClick={() => setPicker(true)}>
                    选择目录
                  </button>
                )}
              </div>
              {readOnlyReason && (
                <div role="status" className="text-xs py-2">
                  <span>{readOnlyReason}</span>{" "}
                  <button type="button" className={styles.action} onClick={() => setPicker(true)}>
                    重新定位项目
                  </button>
                </div>
              )}
              {error && (
                <p role="alert" className="text-danger text-xs py-2">
                  {error}
                </p>
              )}
              {historyOpen && (
                <div className={styles.history + " motion-open-up"}>
                  {prompts.map((prompt, i) => (
                    <button
                      key={i}
                      title={prompt}
                      onClick={() => {
                        setDraft(prompt);
                        setHistoryOpen(false);
                        input.current?.focus();
                      }}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
              {slash.blockedSubmission && (
                <div role="status" className="text-xs py-2">
                  {slash.blockedSubmission === "loading" ? "正在加载命令目录，请稍后发出命令。" : (
                    <>
                      <span>无法获取当前项目的命令目录。</span>{" "}
                      <button type="button" className={styles.action} onClick={slash.retryCatalog}>重新加载</button>{" "}
                      {slash.canSendDirect && (
                        <button type="button" className={styles.action} onClick={() => void send(true)}>
                          直接交给 Claude Code
                        </button>
                      )}{" "}
                      <button type="button" className={styles.action} onClick={slash.dismissBlocked}>取消</button>
                    </>
                  )}
                </div>
              )}
              {recovery.records.map((record) => (
                <SubmissionRecovery
                  key={record.key}
                  record={record}
                  busy={busy || attachments.loading}
                  checking={recovery.checking.has(record.key)}
                  check={() => void recovery.recheck(record.key)}
                  discard={() => recovery.remove(record.key)}
                  restore={(append) => {
                    const restored = mergeSubmission(record, draft, attachments.files, append);
                    if (!restored) {
                      setError(append ? "追加后的附件超出限制，请先调整当前附件" : "输入框已有草稿，请选择追加");
                      return;
                    }
                    setDraft(restored.text);
                    attachments.replace(restored.files);
                    recovery.remove(record.key);
                    setError("");
                    input.current?.focus();
                  }}
                />
              ))}
              {attachments.preview}
              <form
                className={"chat-composer-row " + styles.composer}
                onSubmit={(e) => {
                  e.preventDefault();
                  void send();
                }}
              >
                {slash.menu}
                {mentions.menu}
                {attachments.button}
                <textarea
                  onPaste={attachments.onPaste}
                  onSelect={mentions.onSelect}
                  ref={input}
                  rows={1}
                  className="chat-input-textarea"
                  value={draft}
                  disabled={busy}
                  aria-label="消息"
                  placeholder={
                    stopping
                      ? "正在停止…"
                      : running
                      ? "正在执行，Esc 停止"
                      : cliBusy
                      ? "CLI 正在处理此会话，可先编辑草稿"
                      : sendMode === "ctrlEnter"
                        ? "输入消息，Ctrl / ⌘ + Enter 发送"
                        : "输入消息，Shift + Enter 换行"
                  }
                  onChange={(e) => setDraft(e.target.value)}
                  onCompositionEnd={() => {
                    composition.current = performance.now();
                  }}
                  onKeyDown={(e) => {
                    if (slash.onKeyDown(e) || mentions.onKeyDown(e)) return;
                    if (e.key === "ArrowUp" && !draft && prompts.length && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      setHistoryOpen(true);
                      return;
                    }
                    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229)
                      return;
                    if (!e.metaKey && !e.ctrlKey && sendMode === "ctrlEnter") return;
                    e.preventDefault();
                    if (performance.now() - composition.current > 100) void send();
                  }}
                />
                {running ? (
                  <button type="button" aria-label="停止" disabled={stopping} onClick={stop}>
                    ■
                  </button>
                ) : (
                  <button
                    type="submit"
                    aria-label="发送"
                    title={cliBusy ? "CLI 正在处理此会话，请稍后再发送" : undefined}
                    disabled={
                      busy ||
                      cliBusy ||
                      !!readOnlyReason ||
                      attachments.loading ||
                      (!draft.trim() && !attachments.files.length) ||
                      !cwd ||
                      !catalog
                    }
                  >
                    ↑
                  </button>
                )}
              </form>
              <ComposerTools
                catalog={modelCatalog}
                usage={usage}
                model={model}
                effort={effort}
                trusted={trusted}
                busy={busy}
                plan={trusted && plan}
                onModel={chooseModel}
                onEffort={setEffort}
                onPlan={setPlan}
              />
              <div className={styles.status + " chat-input-controls"}>
                <button
                  className={styles.action}
                  disabled={busy || !isAbsoluteProjectPath(cwd)}
                  aria-pressed={trusted}
                  onClick={() => {
                    if (trusted) {
                      setPermission(null);
                      setTrustedPath(undefined);
                    } else setShowTrust(true);
                  }}
                  title={trusted ? "关闭工具并撤销此项目的信任" : "确认信任后启用 Claude Code 工具"}
                >
                  <TerminalIcon size={14} /> {trusted ? "已启用工具" : "启用工具"}
                </button>
                {trusted && (
                  <select
                    className={styles.permission}
                    aria-label="工具预设"
                    disabled={busy || plan}
                    value={plan ? "readonly" : Array.isArray(tools) ? "custom" : tools}
                    onChange={(e) => {
                      if (e.target.value === "custom") {
                        setStartRuntime(true);
                        setSettingsOpen(true);
                      } else setTools(e.target.value as Tools);
                    }}
                  >
                    <option value="coding">编程工具</option>
                    <option value="readonly">只读工具</option>
                    <option value="native">CLI 原生工具</option>
                    <option value="custom">自定义工具</option>
                  </select>
                )}
                {trusted ? (
                  <select
                    className={styles.permission}
                    aria-label="会话权限模式"
                    disabled={busy}
                    value={permission}
                    onChange={(e) => choosePermission(e.target.value)}
                    title={permissionModes[permission][1] + (plan
                      ? "。计划模式仅提供只读工具。"
                      : effectiveMode === "dontAsk"
                        ? "。MCP 工具需要额外确认时会被拒绝。"
                        : "。MCP 工具单独确认。")}
                  >
                    {Object.entries(permissionModes).map(([value, [label, detail]]) => (
                      <option key={value} value={value} title={detail}>
                        {label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span>纯对话</span>
                )}
                <span style={{ flex: 1 }} />
                {!!prompts.length && (
                  <button
                    className={styles.action}
                    disabled={busy}
                    aria-expanded={historyOpen}
                    onClick={() => setHistoryOpen(!historyOpen)}
                  >
                    <ClockIcon />
                    输入历史
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>
      {!readOnlyReason && <Panels
        cwd={cwd}
        sessionId={id}
        active={activePanel}
        onChange={setActivePanel}
        refreshKey={refreshKey}
        fileRequest={fileRequest}
        onValidated={setValidatedRoot}
        onFileHandled={onFileHandled}
        onMention={(path) => {
          if (mobile) setActivePanel(null);
          mentions.insertMention(path);
        }}
      />}
    </div>
  );
  return (
    <MarkdownHomeContext value={catalog?.home}>
      <MarkdownRootContext value={validatedRoot}>{workspace}</MarkdownRootContext>
    </MarkdownHomeContext>
  );
}
