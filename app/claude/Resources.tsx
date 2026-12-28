"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./Settings.module.css";

const tabs = {
  mcp: "MCP 服务",
  plugins: "Plugins",
  skills: "Skills",
  memory: "CLAUDE.md",
  hooks: "Hooks",
  layers: "配置来源",
  backups: "设置备份",
};
type Tab = keyof typeof tabs;
const scopes = { user: "用户", project: "项目", local: "本地" };
type Scope = keyof typeof scopes;
type ResponseData = {
  pluginBusy?: boolean;
  issues?: string[];
  layers?: Partial<Record<Scope, { revision: string; settings: Record<string, unknown> }>>;
  servers?: { source: string; id: string; enabled: boolean; type: string; revision: string }[];
  plugins?: { id: string; enabled: boolean; version: string }[];
  skills?: string[];
  backups?: string[];
  text?: string;
  revision?: string;
};
type Props = {
  cwd: string;
  trusted: boolean;
  revision: string;
  hooks: unknown;
  dirty: boolean;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  back: () => void;
  applyHooks: (value: Record<string, unknown>) => void;
};
export function Resources({
  cwd,
  trusted,
  revision,
  hooks,
  dirty,
  onDirty,
  onBusy,
  back,
  applyHooks,
}: Props) {
  const [scope, setScope] = useState<Scope>("user");
  const [tab, setTab] = useState<Tab>("mcp");
  const [data, setData] = useState<ResponseData>({});
  const [id, setId] = useState("");
  const [content, setContent] = useState("");
  const [version, setVersion] = useState("");
  const [message, setMessage] = useState("");
  const [writing, setWriting] = useState(false);
  const [pending, setPending] = useState(false);
  const [event, setEvent] = useState("PreToolUse");
  const [matcher, setMatcher] = useState("");
  const [command, setCommand] = useState("");
  const update = (v: string) => {
    setContent(v);
    onDirty(true);
  };
  const request = useRef<AbortController | null>(null);
  const confirmLoss = () => !dirty || window.confirm("放弃尚未保存的内容？");
  async function run(action: string, key = "", text = "", rev = revision, target = scope, source = "user") {
    if (request.current) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    setPending(true);
    const mutation = !["read", "layers", "skills", "plugins", "mcp", "backups"].includes(action);
    setWriting(mutation);
    onBusy(mutation);
    setMessage("");
    try {
      const call = async (args: object) => {
        const res = await fetch("/api/claude/resources", {
          signal: ctrl.signal,
          method: "POST",
          headers: { "x-claude-web": "1", "Content-Type": "application/json" },
          body: JSON.stringify({ cwd, trusted, scope: target, ...args }),
        });
        const result = await res.json();
        ctrl.signal.throwIfAborted();
        if (!res.ok) throw Error(result.error);
        return result;
      };
      let result = await call({ action, id: key, text, revision: rev, source });
      if (["grant", "revoke", "remove"].includes(action)) {
        setData(result);
        return;
      }
      if (action === "archive") {
        // The archive is committed even if the follow-up list fails.
        setId("");
        setVersion("");
        setContent("");
        setData((old) => ({ ...old, skills: old.skills?.filter((skill) => skill !== key) }));
        onDirty(false);
        try {
          result = await call({ action: "skills" });
        } catch {
          if (!ctrl.signal.aborted) setMessage("技能已归档，但列表刷新失败。请重新打开 Skills。");
          return;
        }
        setMessage("已归档到技能目录中的 .bak 文件");
      }
      if (["install", "uninstall", "enable", "disable", "restore"].includes(action)) {
        onDirty(false);
        back();
        return;
      }
      if (action === "layers" || action === "saveLayer") {
        const item = result.layers[target];
        setVersion(item.revision);
        setContent(
          JSON.stringify(
            (action === "saveLayer" ? tab : key) === "hooks" ? (item.settings.hooks ?? {}) : item.settings,
            null,
            2,
          ),
        );
        setData(result);
        if (action === "saveLayer") setMessage("设置已保存");
      } else if (action === "read" || action === "write") {
        setVersion(result.revision);
        setId(key);
        setContent(result.text);
        if (action === "write") setMessage("文件已保存");
      } else {
        setData(result);
        setId("");
        setVersion("");
        setContent("");
        if (action === "backup") setMessage("已创建备份");
      }
      onDirty(false);
    } catch (e) {
      if (!ctrl.signal.aborted) setMessage((e as Error).message);
    } finally {
      if (request.current === ctrl) {
        request.current = null;
        setPending(false);
        setWriting(false);
        onBusy(false);
      }
    }
  }
  useEffect(() => {
    void run("mcp");
    return () => {
      request.current?.abort();
      request.current = null;
    };
    // The panel opens on the MCP tab. Later reloads are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function change(key: Tab, target: Scope = "user") {
    if (writing || !confirmLoss()) return;
    request.current?.abort();
    request.current = null;
    setPending(false);
    setTab(key);
    setScope(target);
    setCommand("");
    setMatcher("");
    setData({});
    setId("");
    setContent("");
    setVersion("");
    setMessage("");
    onDirty(false);
    if (key === "hooks" && target === "user") setContent(JSON.stringify(hooks ?? {}, null, 2));
    else if (key === "layers" || key === "hooks") void run("layers", key, "", revision, target);
    else void run(key === "memory" ? "read" : key, "", "", revision, target);
  }
  function hookAction(add: boolean) {
    try {
      const value = JSON.parse(content);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
      if (add) {
        const item = {
          ...(matcher.trim() ? { matcher: matcher.trim() } : {}),
          hooks: [{ type: "command", command }],
        };
        value[event] = [...(value[event] ?? []), item];
        update(JSON.stringify(value, null, 2));
        setCommand("");
        setMessage("");
      } else {
        if (!Object.values(value).every((v) => Array.isArray(v) && v.every((i) => Array.isArray(i?.hooks))))
          throw Error();
        if (scope === "user") applyHooks(value);
        else if (confirm("Hooks 可以执行命令，确认保存至" + scopes[scope] + "配置？"))
          void run(
            "saveLayer",
            "",
            JSON.stringify({ ...data.layers?.[scope]?.settings, hooks: value }),
            version,
          );
      }
    } catch {
      setMessage("Hooks 需要有效的事件对象，每个事件包含带 hooks 列表的规则数组。");
    }
  }
  return (
    <>
      <div className={styles.tabs} style={{ flexWrap: "wrap" }}>
        {(Object.keys(tabs) as Tab[]).map((key) => (
          <button
            type="button"
            key={key}
            className={tab === key ? styles.tabActive : styles.tab}
            disabled={writing}
            onClick={() => change(key)}
          >
            {tabs[key]}
          </button>
        ))}
      </div>
      <div className={styles.body}>
        <fieldset
          className={styles.form}
          style={{ border: 0, minWidth: 0, padding: 0, margin: 0 }}
          disabled={pending || data.pluginBusy}
        >
          {["hooks", "memory", "skills", "layers"].includes(tab) && (
            <label className={styles.field}>
              配置范围
              <select value={scope} onChange={(e) => change(tab, e.target.value as Scope)}>
                {(Object.keys(scopes) as Scope[])
                  .filter((k) => tab !== "skills" || k !== "local")
                  .map((k) => (
                    <option key={k} value={k} disabled={k !== "user" && !trusted}>
                      {scopes[k]}
                      {k !== "user" && !trusted ? "（需信任项目）" : ""}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {tab === "layers" && (
            <>
              <p className={styles.help}>
                本地配置优先于项目及用户配置。权限规则可能合并，最终以 CLI
                和组织策略为准。用户配置请返回设置修改。仅展示可管理字段，保存保留环境变量及其他字段。
              </p>
              {Object.entries(data.layers ?? {}).map(([key, item]) => (
                <details key={key}>
                  <summary>
                    {scopes[key as Scope]} ·{" "}
                    {key === "user"
                      ? "settings.json"
                      : key === "local"
                        ? ".claude/settings.local.json"
                        : ".claude/settings.json"}{" "}
                    · 权限规则
                  </summary>
                  <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    {JSON.stringify(item?.settings.permissions ?? {}, null, 2)}
                  </pre>
                </details>
              ))}
              {version && (
                <label className={styles.field}>
                  model、effortLevel、permissions、hooks、language、outputStyle、alwaysThinkingEnabled
                  <textarea
                    rows={12}
                    readOnly={scope === "user"}
                    value={content}
                    onChange={(e) => update(e.target.value)}
                  />
                </label>
              )}
              {scope !== "user" && (
                <button
                  className={styles.primary}
                  disabled={!dirty || !version}
                  onClick={() => {
                    if (confirm("权限和 Hooks 可影响命令执行，确认保存至" + scopes[scope] + "配置？"))
                      void run("saveLayer", "", content, version);
                  }}
                >
                  保存{scopes[scope]}配置
                </button>
              )}
            </>
          )}
          {tab === "mcp" && (
            <>
              <p className={styles.help}>
                用户级服务由 Claude CLI 管理。授权后，可信项目 {cwd}{" "}
                的后续非计划任务可以启动该服务，工具调用逐次审批。服务配置改变或 Web 服务重启后需重新授权。
              </p>
              {!!data.issues?.length && <p className={styles.help}>未能读取 {data.issues.join("、")}</p>}
              {data.servers?.map((s) => (
                <div key={s.source + "|" + s.id} className={styles.resourceRow}>
                  <span>
                    {s.id} · {s.type} · {scopes[s.source as Scope] ?? s.source}
                  </span>
                  <button
                    className={styles.secondary}
                    disabled={!trusted}
                    onClick={() => {
                      if (
                        s.enabled ||
                        confirm(
                          "仅授权已核对配置的服务。允许 " +
                            cwd +
                            " 启动 " +
                            s.source +
                            " / " +
                            s.id +
                            " 吗？此操作会替换同名服务授权。",
                        )
                      )
                        void run(s.enabled ? "revoke" : "grant", s.id, "", s.revision, scope, s.source);
                    }}
                  >
                    {s.enabled ? "撤销授权" : trusted ? "授权当前项目" : "需先信任项目"}
                  </button>
                  {s.source === "user" && (
                    <button
                      className={styles.secondary}
                      onClick={() => {
                        if (confirm("从用户级 Claude 配置移除 " + s.id + "？")) void run("remove", s.id);
                      }}
                    >
                      移除
                    </button>
                  )}
                </div>
              ))}
              <label className={styles.field}>
                新服务名称
                <input
                  value={id}
                  onChange={(e) => {
                    setId(e.target.value);
                    onDirty(true);
                  }}
                />
              </label>
              <label className={styles.field}>
                服务配置 JSON
                <textarea
                  rows={5}
                  placeholder={'{"type":"stdio","command":"my-server","args":[]}'}
                  value={content}
                  onChange={(e) => update(e.target.value)}
                />
              </label>
              <div>
                <button
                  className={styles.primary}
                  disabled={!id || !content}
                  onClick={() => {
                    if (confirm("添加到用户级 Claude 配置？CLI 后续可能启动此服务。"))
                      void run("add", id, content);
                  }}
                >
                  添加 MCP 服务
                </button>
              </div>
            </>
          )}
          {tab === "plugins" && (
            <>
              <p className={styles.help}>
                管理用户级插件，安装来源须为 CLI
                已配置的市场。插件可执行代码，请仅安装可信插件。完成后返回设置。
              </p>
              {data.plugins?.map((p) => (
                <div className={styles.resourceRow} key={p.id}>
                  <span>
                    {p.id} · {p.version}
                  </span>
                  <button
                    className={styles.secondary}
                    onClick={() => {
                      if (p.enabled || confirm("确认启用 " + p.id + "？"))
                        void run(p.enabled ? "disable" : "enable", p.id);
                    }}
                  >
                    {p.enabled ? "禁用" : "启用"}
                  </button>
                  <button
                    className={styles.secondary}
                    onClick={() => {
                      if (confirm("卸载 " + p.id + " 并保留插件数据？")) void run("uninstall", p.id);
                    }}
                  >
                    卸载
                  </button>
                </div>
              ))}
              <label className={styles.field}>
                插件名@市场名
                <input value={id} onChange={(e) => setId(e.target.value)} />
              </label>
              <div>
                <button
                  className={styles.primary}
                  disabled={!id}
                  onClick={() => {
                    if (confirm("确认安装 " + id + "？")) void run("install", id);
                  }}
                >
                  安装插件
                </button>
              </div>
            </>
          )}
          {tab === "skills" && (
            <>
              <p className={styles.help}>
                编辑{scopes[scope]}技能。归档会将 SKILL.md 重命名为 .bak 文件，保留原目录。
              </p>
              <div className={styles.resourceRow}>
                {data.skills?.map((skill) => (
                  <button
                    className={styles.secondary}
                    key={skill}
                    onClick={() => {
                      if (confirmLoss()) void run("read", skill);
                    }}
                  >
                    {skill}
                  </button>
                ))}
              </div>
              <div className={styles.resourceRow}>
                <label className={styles.field}>
                  技能名
                  <input value={id} disabled={!!version} onChange={(e) => setId(e.target.value)} />
                </label>
                <button
                  className={styles.secondary}
                  disabled={!id || !!version}
                  onClick={() => {
                    setVersion("new");
                    update("---\nname: " + id + "\ndescription: 填写技能用途\n---\n\n");
                  }}
                >
                  创建技能
                </button>
                {version && (
                  <button className={styles.secondary} onClick={() => change("skills", scope)}>
                    返回列表
                  </button>
                )}
              </div>
            </>
          )}
          {tab === "hooks" && (
            <>
              <p className={styles.help}>
                Hooks 会自动执行命令。添加规则或直接修改下方 JSON，
                {scope === "user" ? "再应用到草稿并保存设置。" : "保存后会写入当前范围的设置文件。"}
              </p>
              <div className={styles.grid2}>
                <label className={styles.field}>
                  事件
                  <select value={event} onChange={(e) => setEvent(e.target.value)}>
                    {[
                      "PreToolUse",
                      "PostToolUse",
                      "SessionStart",
                      "UserPromptSubmit",
                      "Stop",
                      "SubagentStop",
                      "Notification",
                      "SessionEnd",
                    ].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  匹配器
                  <input value={matcher} onChange={(e) => setMatcher(e.target.value)} />
                </label>
              </div>
              <label className={styles.field}>
                命令
                <input value={command} onChange={(e) => setCommand(e.target.value)} />
              </label>
              <div>
                <button
                  className={styles.secondary}
                  disabled={!command.trim()}
                  onClick={() => hookAction(true)}
                >
                  添加规则
                </button>
              </div>
            </>
          )}
          {(tab === "hooks" || ((tab === "skills" || tab === "memory") && version)) && (
            <>
              <label className={styles.field}>
                {tab === "hooks"
                  ? "Hooks JSON"
                  : tab === "skills"
                    ? id + "/SKILL.md"
                    : scope === "local"
                      ? "CLAUDE.local.md"
                      : "CLAUDE.md"}
                <textarea
                  rows={12}
                  spellCheck={false}
                  style={{ fontFamily: "var(--font-mono)" }}
                  value={content}
                  onChange={(e) => update(e.target.value)}
                />
              </label>
              <div className={styles.resourceRow}>
                <button
                  className={styles.primary}
                  disabled={!dirty}
                  onClick={() => {
                    if (tab === "hooks") hookAction(false);
                    else void run("write", id, content, version);
                  }}
                >
                  {tab === "hooks" && scope === "user" ? "应用到设置草稿" : "保存文件"}
                </button>
                {tab === "skills" && version !== "new" && (
                  <button
                    className={styles.secondary}
                    onClick={() => {
                      if (confirm("确认归档 " + id + "？")) void run("archive", id, "", version);
                    }}
                  >
                    归档技能
                  </button>
                )}
              </div>
            </>
          )}
          {tab === "backups" && (
            <>
              <p className={styles.help}>
                保存设置或恢复前自动备份原 settings.json。备份包含凭证，以本机用户专属权限保存于
                ~/.claude-web/settings-backups，请妥善保管。
              </p>
              <div>
                <button className={styles.primary} onClick={() => void run("backup")}>
                  立即备份
                </button>
              </div>
              {data.backups?.map((key) => (
                <div key={key} className={styles.resourceRow}>
                  <span>{new Date(Number(key.split("-")[0])).toLocaleString()}</span>
                  <button
                    className={styles.secondary}
                    onClick={() => {
                      if (confirm("确认覆盖当前设置并恢复该备份？恢复会影响后续 CLI 的命令和权限。"))
                        void run("restore", key);
                    }}
                  >
                    恢复
                  </button>
                </div>
              ))}
            </>
          )}
        </fieldset>
      </div>
      <footer className={styles.footer}>
        <span className={styles.saved} role="status">
          {data.pluginBusy
            ? "插件操作进行中，配置为只读快照，请稍后刷新"
            : pending
              ? "正在处理…"
              : message || (dirty ? "有未保存更改" : scopes[scope] + "级配置")}
        </span>
        <button
          className={styles.secondary}
          disabled={writing}
          onClick={() => {
            if (confirmLoss()) back();
          }}
        >
          返回设置
        </button>
      </footer>
    </>
  );
}
