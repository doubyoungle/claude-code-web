import { probeVersion } from "@/lib/claude-probe.mjs";
import { spawnClaudeCodeProcess } from "@/lib/claude-spawn.mjs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import {
  query,
  resolveSettings,
  filterEscalatingDefaultMode,
  type SDKUserMessage,
  type ModelInfo,
} from "@anthropic-ai/claude-agent-sdk";
import { authStrategy, claudeDir, claudeExecutable, claudeEnvironment } from "@/lib/claude-env.mjs";
import { redactClaudeSettings, SECRET_MASK } from "@/lib/claude-settings";
import { validMode } from "@/app/claude/permission-mode";
import { isEffort, isModel } from "../options";

const visible = (s: unknown): s is string =>
  typeof s === "string" && redactClaudeSettings({ model: s }).settings.model !== SECRET_MASK;
function publicModels(rows: ModelInfo[]) {
  return rows
    .filter(({ value }) => isModel(value) && visible(value))
    .map(({ value, displayName, supportsEffort, supportedEffortLevels }) => ({
      value,
      displayName: visible(displayName) && displayName.length < 150 ? displayName : value,
      supportsEffort: typeof supportsEffort === "boolean" ? supportsEffort : undefined,
      supportedEffortLevels: Array.isArray(supportedEffortLevels)
        ? supportedEffortLevels.filter(isEffort)
        : undefined,
    }));
}

// Keep stdin open during initialize without submitting a user message.
async function probe(cwd: string, executable: string) {
  const abortController = new AbortController();
  const { signal } = abortController;
  const prompt: AsyncIterable<SDKUserMessage> = {
    async *[Symbol.asyncIterator]() {
      if (!signal.aborted)
        await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
    },
  };
  const run = query({
    prompt,
    options: {
      cwd,
      abortController,
      pathToClaudeCodeExecutable: executable,
      spawnClaudeCodeProcess,
      env: { ...claudeEnvironment(), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      tools: [],
      plugins: [],
      skills: [],
      persistSession: false,
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: ["user"],
      settingsDelivery: "argv",
      settings: { disableAllHooks: true },
      permissionMode: "dontAsk",
      promptSuggestions: false,
    },
  });
  const timeout = setTimeout(() => abortController.abort(), 8000);
  try {
    return publicModels(await run.supportedModels());
  } finally {
    clearTimeout(timeout);
    abortController.abort();
    run.close();
  }
}
async function capabilities(cwd: string, executable: string) {
  return Promise.allSettled([
    probeVersion(executable, cwd),
    probe(cwd, executable),
  ]);
}
const cache = new Map<
  string,
  { expires: number; result: Promise<Awaited<ReturnType<typeof capabilities>>> }
>();
function modelsFor(key: string, cwd: string, executable: string) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.result;
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  const result = capabilities(cwd, executable);
  cache.set(key, { expires: Date.now() + 60000, result });
  return result;
}
export async function runtimeInfo(cwd?: string) {
  const configDir = claudeDir();
  const auth = authStrategy();
  const warnings: string[] = [];
  const sources: Record<string, string> = {};
  const resolved = await resolveSettings({
    cwd: cwd ?? homedir(),
    settingSources: cwd ? ["user", "project", "local"] : ["user"],
  });
  const settings = filterEscalatingDefaultMode(resolved);
  const model = settings.model || settings.env?.ANTHROPIC_MODEL;
  const effort = settings.effortLevel || settings.env?.CLAUDE_CODE_EFFORT_LEVEL;
  const mode = settings.permissions?.defaultMode;
  const tiers = resolved.sources;
  for (const { source, settings: s } of tiers) {
    if (s.model && s.env?.ANTHROPIC_MODEL && s.model !== s.env.ANTHROPIC_MODEL)
      warnings.push(source + " 的 model 与 env.ANTHROPIC_MODEL 不一致，请核对实际模型");
    if (s.effortLevel && s.env?.CLAUDE_CODE_EFFORT_LEVEL && s.effortLevel !== s.env.CLAUDE_CODE_EFFORT_LEVEL)
      warnings.push(source + " 的 effortLevel 与 env.CLAUDE_CODE_EFFORT_LEVEL 不一致，请核对实际 Effort");
  }
  for (const [key, label] of [
    ["model", "模型"],
    ["effort", "Effort"],
    ["mode", "权限模式"],
  ] as const) {
    const values = tiers
      .map(({ source, settings: s }) => ({
        source,
        value:
          key === "mode"
            ? s.permissions?.defaultMode
            : key === "model"
              ? settings.model
                ? s.model
                : s.env?.ANTHROPIC_MODEL
              : settings.effortLevel
                ? s.effortLevel
                : s.env?.CLAUDE_CODE_EFFORT_LEVEL,
      }))
      .filter((x) => x.value !== undefined);
    const chosen = values.findLast((x) => x.value === { model, effort, mode }[key]);
    if (chosen) sources[key] = chosen.source;
    if (new Set(values.map((x) => x.value)).size > 1)
      warnings.push(label + " 在多个配置范围中不同（" + values.map((x) => x.source).join("、") + "）");
  }
  if (resolved.machinePolicy?.didNotLoad) warnings.push("组织策略未完整加载");
  if (resolved.effective.permissions?.defaultMode !== mode) warnings.push("已忽略项目中提升权限的默认模式");
  if (mode === "bypassPermissions") {
    delete sources.mode;
    warnings.push("跳过权限检查需单独确认");
  }
  if (settings.env?.ANTHROPIC_API_KEY && settings.env.ANTHROPIC_AUTH_TOKEN)
    warnings.push("同时配置 API Key 和认证令牌，请检查计费来源");
  if (
    tiers.some(
      (t) =>
        ["project", "local"].includes(t.source) &&
        Object.keys(t.settings.env ?? {}).some((k) => /^ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY)$/.test(k)),
    )
  )
    warnings.push("项目或本地环境包含网关或凭证配置，请核对认证来源");
  let executable = "",
    version = "";
  let models: ReturnType<typeof publicModels> = [];
  try {
    executable = claudeExecutable();
  } catch {
    warnings.push("未找到 Claude CLI");
  }
  if (cwd && executable) {
    const key = createHash("sha256")
      .update(JSON.stringify([cwd, configDir, executable, auth, settings]))
      .digest("hex");
    const [v, m] = await modelsFor(key, cwd, executable);
    if (v.status === "fulfilled") {
      version = v.value.version;
      if (v.value.warning) warnings.push(v.value.warning);
    } else warnings.push("CLI 版本探测失败");
    if (m.status === "fulfilled") models = m.value;
    else warnings.push("无法读取 CLI 模型能力，请检查认证配置或 CLI 版本");
  }
  return {
    models,
    model: isModel(model) && visible(model) ? model : undefined,
    effort: isEffort(effort) ? effort : undefined,
    mode: validMode(mode) ? mode : undefined,
    sources,
    warnings,
    version,
    executable,
    configDir,
    auth,
  };
}
