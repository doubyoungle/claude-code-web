"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { effortLevels as EFFORTS, permissionModes } from "./permission-mode";
import { WebPreferencesPanel } from "./WebPreferencesPanel";
import { Resources } from "./Resources";
import {
  PERMISSION_LIST_KEYS,
  parsePermissionRuleLines,
  permissionTextFor,
} from "@/lib/permission-rules";
import styles from "./Settings.module.css";

const MASK = "••••••••";
type JsonObject = Record<string, unknown>;
type EnvRow = { key: string; value: string; secret: boolean };
type SettingsView = {
  pluginBusy?: boolean;
  settings: JsonObject;
  secretFields: string[];
  revision: string;
  exists: boolean;
  path: string;
  displayPath: string;
};

type Props = {
  runtime?: ReactNode;
  startRuntime?: boolean;
  onSaved?: () => void;
  onClose: () => void;
  busy?: boolean;
  cwd?: string;
  trusted?: boolean;
};

const PERMISSION_MODES = Object.keys(permissionModes).filter((k) => k !== "strict" && k !== "inherit");
const HANDLED_FIELDS = new Set(["env", "model", "effortLevel", "language", "outputStyle", "permissions"]);

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneSettings(value: JsonObject): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "{}";
}

function textField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function permissionTextsFor(settings: JsonObject): Record<string, string> {
  const permissions = isRecord(settings.permissions) ? settings.permissions : {};
  return Object.fromEntries(
    PERMISSION_LIST_KEYS.map((key) => [key, permissionTextFor(permissions[key])]),
  );
}

function isEnvSecretKey(key: string): boolean {
  return /(?:token|secret|password|passwd|credential|authorization|cookie|privatekey|apikey|accesskey|authkey|sessionkey)/.test(
    key.toLowerCase().replace(/[^a-z0-9]/g, ""),
  );
}

function rowsFor(settings: JsonObject, secretFields: string[]): EnvRow[] {
  const env = isRecord(settings.env) ? settings.env : {};
  return Object.entries(env).flatMap(([key, value]) =>
    typeof value === "string"
      ? [
          {
            key,
            value,
            secret: value === MASK || secretFields.includes("env." + key) || isEnvSecretKey(key),
          },
        ]
      : [],
  );
}

function parseObject(text: string): { value?: JsonObject; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "JSON 语法无效，请检查括号、引号和逗号" };
  }
  if (!isRecord(parsed)) return { error: "设置的最外层必须是 JSON 对象" };
  return { value: parsed };
}

function materializeEnv(draft: JsonObject, rows: EnvRow[]): { value?: JsonObject; error?: string } {
  const next = cloneSettings(draft);
  const env: Record<string, string> = {};
  const seen = new Set<string>();
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row.key && !row.value) continue;
    const key = row.key.trim();
    if (!key) return { error: "第 " + (index + 1) + " 行环境变量缺少名称" };
    if (key.length > 256 || /[=\0\r\n]/.test(key))
      return { error: "环境变量名 " + key + " 无效，不能包含等号、控制字符或换行" };
    if (seen.has(key)) return { error: "环境变量名 " + key + " 重复，请合并或删除其中一行" };
    if (!row.secret && row.value === MASK)
      return { error: "环境变量 " + key + " 是普通字段，不能使用密钥掩码占位符" };
    seen.add(key);
    env[key] = row.value;
  }
  if (Object.keys(env).length || (isRecord(draft.env) && !Object.keys(draft.env).length)) next.env = env;
  else delete next.env;
  return { value: next };
}

function fieldError(data: unknown, fallback: string): string {
  return isRecord(data) && typeof data.error === "string" ? data.error : fallback;
}

export function Settings({
  startRuntime,
  runtime,
  onSaved,
  onClose,
  busy = false,
  cwd = "",
  trusted = false,
}: Props) {
  const [tab, setTab] = useState<"cli" | "web" | "runtime">(startRuntime ? "runtime" : "cli");
  const [resources, setResources] = useState(false);
  const [resourceDirty, setResourceDirty] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<SettingsView | null>(null);
  const [draft, setDraft] = useState<JsonObject>({});
  const [permissionTexts, setPermissionTexts] = useState<Record<string, string>>({});
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [secretFields, setSecretFields] = useState<string[]>([]);
  const [baseline, setBaseline] = useState("{}");
  const [baselineRaw, setBaselineRaw] = useState("{}");
  const [rawText, setRawText] = useState("{}");
  const [mode, setMode] = useState<"form" | "json">("form");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const acceptView = useCallback((next: SettingsView) => {
    const copied = cloneSettings(next.settings);
    const formatted = pretty(copied);
    setView(next);
    setDraft(copied);
    setPermissionTexts(permissionTextsFor(copied));
    setEnvRows(rowsFor(copied, next.secretFields));
    setSecretFields(next.secretFields);
    setBaseline(JSON.stringify(copied));
    setBaselineRaw(formatted);
    setRawText(formatted);
    setError("");
  }, []);

  const reading = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/claude/settings", {
        cache: "no-store",
        headers: { "x-claude-web": "1" },
        signal,
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) throw Error(fieldError(data, "无法读取 Claude Code 设置"));
      if (!isRecord(data) || !isRecord(data.settings) || typeof data.revision !== "string")
        throw Error("设置接口返回了无效数据");
      if (signal.aborted) return;
      const next = data as unknown as SettingsView;
      acceptView(next);
    } catch (reason) {
      if (signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "无法读取 Claude Code 设置");
    } finally {
      if (reading.current === controller) {
        reading.current = null;
        setLoading(false);
      }
    }
  }, [acceptView]);

  useEffect(() => {
    void load();
    return () => {
      reading.current?.abort();
      reading.current = null;
    };
  }, [load]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  const formResult = useMemo(() => materializeEnv(draft, envRows), [draft, envRows]);
  const formError = mode === "form" ? formResult.error : undefined;
  const visibleError = formError || error;
  const dirty =
    mode === "form" ? !!formError || JSON.stringify(formResult.value) !== baseline : rawText !== baselineRaw;
  const unsaved = dirty && !saving;

  const permissions = isRecord(draft.permissions) ? draft.permissions : {};
  const model = textField(draft.model);
  const effort = textField(draft.effortLevel);
  const language = textField(draft.language);
  const outputStyle = textField(draft.outputStyle);
  const defaultMode = textField(permissions.defaultMode);
  const extraFields = Object.keys(draft).filter((key) => !HANDLED_FIELDS.has(key));

  const edit = useCallback((change: (next: JsonObject) => void) => {
    setDraft((previous) => {
      const next = cloneSettings(previous);
      change(next);
      return next;
    });
    setNotice("");
    setError("");
  }, []);

  function setTopString(key: string, value: string) {
    edit((next) => {
      if (value === "") delete next[key];
      else next[key] = value;
    });
  }

  function setPermission(key: string, value: unknown) {
    edit((next) => {
      const current = isRecord(next.permissions) ? next.permissions : {};
      const updated = { ...current };
      if (value === undefined || (Array.isArray(value) && value.length === 0)) delete updated[key];
      else updated[key] = value;
      if (Object.keys(updated).length) next.permissions = updated;
      else delete next.permissions;
    });
  }

  function setPermissionList(key: string, value: string) {
    setPermissionTexts((previous) => ({ ...previous, [key]: value }));
    const list = parsePermissionRuleLines(value);
    setPermission(key, list.length ? list : undefined);
  }

  function changeEnv(index: number, patch: Partial<EnvRow>) {
    setEnvRows((previous) => previous.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    setNotice("");
    setError("");
  }

  function switchMode(next: "form" | "json") {
    if (next === mode) return;
    setError("");
    setNotice("");
    if (next === "json") {
      if (!formResult.value) {
        setError(formResult.error ?? "请先修正环境变量");
        return;
      }
      const text = pretty(formResult.value);
      setDraft(formResult.value);
      setRawText(text);
      setMode("json");
      return;
    }
    const parsed = parseObject(rawText);
    if (!parsed.value) {
      setError(parsed.error ?? "JSON 无效");
      return;
    }
    if ("env" in parsed.value && !isRecord(parsed.value.env)) {
      setError("env 必须是 JSON 对象，请在完整 JSON 中修正");
      return;
    }
    if ("permissions" in parsed.value && !isRecord(parsed.value.permissions)) {
      setError("permissions 必须是 JSON 对象，请在完整 JSON 中修正");
      return;
    }
    setDraft(parsed.value);
    setPermissionTexts(permissionTextsFor(parsed.value));
    setEnvRows(rowsFor(parsed.value, secretFields));
    setMode("form");
  }

  async function save() {
    if (!view || view.pluginBusy || saving || loading) return;
    let payload: JsonObject;
    if (mode === "json") {
      const parsed = parseObject(rawText);
      if (!parsed.value) {
        setError(parsed.error ?? "JSON 无效");
        return;
      }
      payload = parsed.value;
    } else {
      const materialized = materializeEnv(draft, envRows);
      if (!materialized.value) {
        setError(materialized.error ?? "请检查表单内容");
        return;
      }
      payload = materialized.value;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/claude/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-claude-web": "1" },
        body: JSON.stringify({ settings: payload, expectedRevision: view.revision }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) throw Error(fieldError(data, "保存设置失败"));
      if (!isRecord(data) || !isRecord(data.settings) || typeof data.revision !== "string")
        throw Error("设置接口返回了无效数据");
      acceptView(data as unknown as SettingsView);
      onSaved?.();
      setNotice("已保存到 " + view.displayPath + "。仅对之后启动的 Claude Code 进程生效。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存设置失败");
    } finally {
      setSaving(false);
    }
  }

  function requestClose() {
    if (saving) return;
    if ((dirty || resourceDirty) && !window.confirm("有尚未保存的设置更改，确定关闭吗？")) return;
    onClose();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (tab === "cli" && !resources && dirty && !saving && !loading) void save();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="claude-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div className={styles.shell}>
        <header className={styles.header}>
          <div>
            <h2 id="claude-settings-title">Claude Code 设置</h2>
            <p className={styles.subtitle}>
              {tab === "web" ? (
                "仅保存在当前浏览器，修改立即生效。"
              ) : tab === "runtime" ? (
                "查看 Claude Code 运行环境"
              ) : (
                <>
                  编辑 <code>{view?.displayPath || "用户 settings.json"}</code>
                  {view ? (
                    <span className={styles.fileBadge}>{view.exists ? "已存在" : "尚未创建"}</span>
                  ) : null}
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            className={styles.close}
            aria-label="关闭设置"
            disabled={saving}
            onClick={requestClose}
          >
            ×
          </button>
        </header>

        {tab === "cli" && (
          <div className={styles.boundary} role="note">
            <strong>Claude Code CLI 管理这些配置</strong>
            <p>
              模型、推理强度、环境变量、权限、Hooks、状态栏与工作流等字段由 Claude Code CLI
              读取并执行，资源管理可编辑用户级文件并调用 Claude CLI。OAuth
              登录状态和系统托管策略不在此修改。保存不会热加载到正在运行的任务，对后续启动的 Claude Code
              进程生效。
            </p>
          </div>
        )}
        {!resources && (
          <div className={styles.tabs} role="tablist" aria-label="设置编辑模式">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "cli" && mode === "form"}
              className={tab === "cli" && mode === "form" ? styles.tabActive : styles.tab}
              onClick={() => {
                setTab("cli");
                if (view) switchMode("form");
              }}
            >
              常用设置
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "cli" && mode === "json"}
              className={tab === "cli" && mode === "json" ? styles.tabActive : styles.tab}
              onClick={() => {
                setTab("cli");
                if (view) switchMode("json");
              }}
            >
              完整 JSON
            </button>
            <button
              type="button"
              className={styles.tab}
              disabled={!view || view.pluginBusy || loading || saving || dirty}
              title={dirty ? "请先保存设置" : "MCP、Skills、Plugins、CLAUDE.md、Hooks 与备份"}
              onClick={() => {
                setTab("cli");
                setResources(true);
              }}
            >
              资源管理
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={tab === "web"}
              className={tab === "web" ? styles.tabActive : styles.tab}
              onClick={() => setTab("web")}
            >
              Web 偏好
            </button>
            {runtime && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "runtime"}
                className={tab === "runtime" ? styles.tabActive : styles.tab}
                onClick={() => setTab("runtime")}
              >
                运行诊断
              </button>
            )}
          </div>
        )}
        {tab === "web" ? (
          <WebPreferencesPanel />
        ) : tab === "runtime" ? (
          <div className={styles.body}>{runtime}</div>
        ) : loading ? (
          <div className={styles.center} role="status">
            正在读取本机 Claude Code 设置…
          </div>
        ) : !view ? (
          <div className={styles.center}>
            <p role="alert">{error || "无法读取设置"}</p>
            <button type="button" className={styles.secondary} onClick={() => void load()}>
              重试
            </button>
          </div>
        ) : resources ? (
          <Resources
            cwd={cwd}
            trusted={trusted}
            revision={view.revision}
            hooks={draft.hooks}
            dirty={resourceDirty}
            onDirty={setResourceDirty}
            onBusy={setSaving}
            back={() => {
              setResources(false);
              setResourceDirty(false);
              onSaved?.();
              void load();
            }}
            applyHooks={(hooks) => {
              edit((next) => {
                if (Object.keys(hooks).length) next.hooks = hooks;
                else delete next.hooks;
              });
              setMode("form");
              setResourceDirty(false);
              setResources(false);
              setNotice("Hooks 已应用到草稿，请保存设置。");
            }}
          />
        ) : (
          <>
            <div className={styles.body} inert={!!view.pluginBusy}>
              {secretFields.length > 0 && (
                <div className={styles.maskedNote}>
                  <strong>{secretFields.length} 项密钥已掩码</strong>
                  <span>
                    保持掩码不变会保留原密钥；输入新值可替换，删除整行或在 JSON
                    中移除字段可清除。刷新页面或读取接口都不会返回真实密钥。
                  </span>
                  <div className={styles.secretList}>
                    {secretFields.map((field) => (
                      <code key={field}>{field}</code>
                    ))}
                  </div>
                </div>
              )}

              {mode === "form" ? (
                <div className={styles.form}>
                  <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                      <h3>模型与界面</h3>
                      <span className={styles.cliBadge}>CLI 解释</span>
                    </div>
                    <div className={styles.grid2}>
                      <label className={styles.field}>
                        <span>默认模型</span>
                        <input
                          aria-label="默认模型"
                          value={model}
                          placeholder="留空跟随 Claude Code 默认值，例如 sonnet"
                          onChange={(event) => setTopString("model", event.target.value)}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>Effort 推理强度</span>
                        <select
                          aria-label="Effort 推理强度"
                          value={effort}
                          onChange={(event) => setTopString("effortLevel", event.target.value)}
                        >
                          <option value="">跟随 CLI 默认</option>
                          {[...new Set([...EFFORTS, ...(effort ? [effort] : [])])].map((level) => (
                            <option key={level} value={level}>
                              {level}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={styles.field}>
                        <span>语言</span>
                        <input
                          aria-label="语言"
                          value={language}
                          placeholder="例如 Chinese"
                          onChange={(event) => setTopString("language", event.target.value)}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>输出风格</span>
                        <input
                          aria-label="输出风格"
                          value={outputStyle}
                          placeholder="例如 explanatory"
                          onChange={(event) => setTopString("outputStyle", event.target.value)}
                        />
                      </label>
                    </div>
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                      <h3>权限规则</h3>
                      <span className={styles.cliBadge}>CLI 强制执行</span>
                    </div>
                    <p className={styles.help}>
                      这些规则由 Claude Code 权限引擎执行。每行一条规则，留空列表会移除该字段。
                    </p>
                    <label className={styles.field}>
                      <span>permissions.defaultMode</span>
                      <select
                        aria-label="默认权限模式"
                        value={defaultMode}
                        onChange={(event) => setPermission("defaultMode", event.target.value || undefined)}
                      >
                        <option value="">跟随 CLI 默认</option>
                        {[...new Set([...PERMISSION_MODES, ...(defaultMode ? [defaultMode] : [])])].map(
                          (item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <div className={styles.grid2}>
                      {(
                        [
                          ["allow", "允许规则"],
                          ["deny", "拒绝规则"],
                          ["ask", "询问规则"],
                          ["additionalDirectories", "额外目录"],
                        ] as const
                      ).map(([key, label]) => (
                        <label className={styles.field} key={key}>
                          <span>{label}</span>
                          <textarea
                            aria-label={label}
                            rows={3}
                            value={permissionTexts[key] ?? permissionTextFor(permissions[key])}
                            placeholder={"每行一条 " + key + " 规则"}
                            onChange={(event) => setPermissionList(key, event.target.value)}
                            onBlur={() =>
                              setPermissionTexts((previous) => ({
                                ...previous,
                                [key]: parsePermissionRuleLines(previous[key] ?? "").join("\n"),
                              }))
                            }
                          />
                        </label>
                      ))}
                    </div>
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                      <h3>环境变量</h3>
                      <span className={styles.cliBadge}>写入 settings.env</span>
                    </div>
                    <p className={styles.help}>
                      这些变量由 Claude Code CLI 加载。含 TOKEN、KEY、SECRET、PASSWORD
                      等名称的值仅以掩码返回；已配置的密钥保持掩码即可原样保留。
                    </p>
                    <div className={styles.envList}>
                      {envRows.map((row, index) => (
                        <div className={styles.envRow} key={index}>
                          <input
                            aria-label={"环境变量名 " + (index + 1)}
                            value={row.key}
                            spellCheck={false}
                            placeholder="变量名"
                            onChange={(event) => {
                              const key = event.target.value;
                              changeEnv(index, {
                                key,
                                secret: isEnvSecretKey(key) || row.value === MASK,
                              });
                            }}
                          />
                          <input
                            aria-label={"环境变量值 " + (row.key || index + 1)}
                            type={row.secret ? "password" : "text"}
                            value={row.value}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder={row.secret ? "已掩码或输入新密钥" : "变量值"}
                            onChange={(event) => {
                              const value = event.target.value;
                              changeEnv(index, {
                                value,
                                secret: isEnvSecretKey(row.key) || value === MASK,
                              });
                            }}
                          />
                          {row.value === MASK && <span className={styles.maskTag}>已掩码</span>}
                          <button
                            type="button"
                            className={styles.remove}
                            aria-label={"删除环境变量 " + (row.key || index + 1)}
                            onClick={() => {
                              setEnvRows((previous) => previous.filter((_, i) => i !== index));
                              setNotice("");
                              setError("");
                            }}
                          >
                            删除
                          </button>
                        </div>
                      ))}
                      {envRows.length === 0 && <p className={styles.empty}>尚未配置环境变量</p>}
                    </div>
                    <button
                      type="button"
                      className={styles.secondary}
                      onClick={() =>
                        setEnvRows((previous) => [...previous, { key: "", value: "", secret: false }])
                      }
                    >
                      添加环境变量
                    </button>
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                      <h3>其他字段</h3>
                      <span className={styles.cliBadge}>完整 JSON 可编辑全部</span>
                    </div>
                    <p className={styles.help}>
                      Hooks、statusLine、modelSettings、插件、工作流以及未来新增字段都可在「完整
                      JSON」中查看与修改。
                    </p>
                    <div className={styles.extraFields}>
                      {extraFields.length ? (
                        extraFields.map((key) => <code key={key}>{key}</code>)
                      ) : (
                        <span className={styles.empty}>当前没有其他顶层字段</span>
                      )}
                    </div>
                  </section>
                </div>
              ) : (
                <div className={styles.jsonMode}>
                  <p className={styles.help}>
                    完整显示脱敏后的 <code>settings.json</code>。密钥值显示为掩码，保持掩码保存会保留原值。
                  </p>
                  <textarea
                    aria-label="设置 JSON"
                    className={styles.json}
                    spellCheck={false}
                    value={rawText}
                    onChange={(event) => {
                      const value = event.target.value;
                      setRawText(value);
                      setNotice("");
                      const parsed = parseObject(value);
                      if (parsed.value) {
                        setDraft(parsed.value);
                        setError("");
                      } else {
                        setError(parsed.error ?? "JSON 无效");
                      }
                    }}
                  />
                </div>
              )}
            </div>

            {view.pluginBusy && (
              <div className={styles.notice} role="status">
                插件操作进行中，当前显示操作前的只读设置。完成后请重新加载。
              </div>
            )}
            {busy && (
              <div className={styles.notice} role="status">
                当前有 Claude Code
                任务正在运行。保存会写入设置文件，但运行中的进程不会热加载，新启动的进程才会使用新设置。
              </div>
            )}
            {(visibleError || notice) && (
              <div
                className={visibleError ? styles.error : styles.success}
                role={visibleError ? "alert" : "status"}
              >
                {visibleError || notice}
              </div>
            )}

            <footer className={styles.footer}>
              <span className={unsaved ? styles.dirty : styles.saved} aria-live="polite">
                {view.pluginBusy ? "只读快照" : unsaved ? "● 有未保存更改" : notice ? "已保存" : "设置已同步"}
              </span>
              <button
                type="button"
                className={styles.secondary}
                disabled={loading || saving}
                onClick={() => {
                  if (dirty && !window.confirm("重新加载会丢弃尚未保存的设置更改，继续吗？")) return;
                  void load();
                }}
              >
                重新加载
              </button>
              <button type="button" className={styles.secondary} disabled={saving} onClick={requestClose}>
                取消
              </button>
              <button
                type="button"
                className={styles.primary}
                disabled={view.pluginBusy || !dirty || !!formError || saving || loading}
                onClick={() => void save()}
              >
                {saving ? "正在保存…" : "保存设置"}
              </button>
            </footer>
          </>
        )}
      </div>
    </dialog>
  );
}
