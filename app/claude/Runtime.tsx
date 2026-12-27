"use client";
import { useEffect, useState } from "react";
import { effortLevels, toolOptions, type Tools } from "./permission-mode";
import type { TaskInfo } from "./task-types";

type RuntimeInfo = {
  models: {
    value: string;
    displayName: string;
    supportedEffortLevels?: string[];
    supportsEffort?: boolean;
  }[];
  model?: string;
  effort?: string;
  mode?: string;
  sources: Record<string, string>;
  warnings: string[];
  version: string;
  executable: string;
  configDir: string;
  auth: string;
};

export function useRuntime(cwd: string, trusted: boolean, revision: number) {
  const key = new URLSearchParams({ cwd, trusted: trusted ? "1" : "0" }).toString();
  const [state, set] = useState<{ key: string; data: RuntimeInfo }>();
  useEffect(() => {
    if (!cwd) return;
    const ctrl = new AbortController();
    let pending = false,
      validated = false;
    async function load() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        if (trusted && !validated) {
          const validation = await fetch("/api/cwd/validate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd }),
            signal: ctrl.signal,
          });
          if (!validation.ok) return;
          validated = true;
        }
        const res = await fetch("/api/claude/runtime?" + key, {
          headers: { "x-claude-web": "1" },
          signal: ctrl.signal,
          cache: "no-store",
        });
        const data = await res.json();
        if (
          !ctrl.signal.aborted &&
          res.ok &&
          data.sources &&
          Array.isArray(data.models) &&
          Array.isArray(data.warnings)
        )
          set((old) =>
            old?.key === key && JSON.stringify(old.data) === JSON.stringify(data) ? old : { key, data },
          );
      } catch {
      } finally {
        pending = false;
      }
    }
    const timer = setTimeout(load, 250);
    const poll = setInterval(load, 15000);
    window.addEventListener("focus", load);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener("focus", load);
    };
  }, [key, cwd, revision, trusted]);
  return state?.key === key ? state.data : undefined;
}
export function availableLevels(data: RuntimeInfo | undefined, model: string) {
  const item = data?.models.find((m) => m.value === (model || data.model));
  return effortLevels.filter(
    (l) => item?.supportsEffort !== false && (item?.supportedEffortLevels?.includes(l) ?? true),
  );
}
export function Runtime({
  data,
  actual,
  tools,
  onTools,
  busy,
  overrides,
}: {
  data?: RuntimeInfo;
  actual?: TaskInfo["actual"];
  tools: Tools;
  onTools: (t: Tools) => void;
  busy: boolean;
  overrides: string[];
}) {
  return (
    <div style={{ padding: 16, overflow: "auto", overflowWrap: "anywhere", lineHeight: 1.7, fontSize: 13 }}>
      <h3>Claude Code 运行环境</h3>
      {data ? (
        <>
          <p>
            {data.version} · {data.auth}
            <br />
            {data.executable}
            <br />
            {data.configDir}
          </p>
          <p>
            配置模型 {data.model || "自动"} · Effort {data.effort || "自动"} · 权限 {data.mode || "默认"}
          </p>
          {Object.entries(data.sources).map(([name, source]) => (
            <div key={name}>
              {name} · {source}
            </div>
          ))}
          {data.warnings.map((w) => (
            <p role="alert" key={w}>
              {w}
            </p>
          ))}
        </>
      ) : (
        <p>运行信息暂不可用</p>
      )}
      <p>会话选择 · {overrides.filter(Boolean).join(" · ") || "跟随配置"}</p>
      {actual && (
        <details>
          <summary>
            最近任务 · {actual.model} · {actual.mode}
          </summary>
          {actual.tools?.join(", ")}
          <p>MCP · {actual.mcp?.join(", ") || "无"}</p>
        </details>
      )}
      <h3>自定义工具</h3>
      <p>勾选后切换到自定义工具。计划模式始终只读，自定义模式不加载 MCP。</p>
      <fieldset disabled={busy} style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {toolOptions.map((t) => (
          <label key={t}>
            <input
              type="checkbox"
              checked={Array.isArray(tools) && tools.includes(t)}
              onChange={(e) => {
                const prev = Array.isArray(tools) ? tools : [];
                onTools(e.target.checked ? [...prev, t] : prev.filter((x) => x !== t));
              }}
            />
            {t}
          </label>
        ))}
      </fieldset>
    </div>
  );
}
