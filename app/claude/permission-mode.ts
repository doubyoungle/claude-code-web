export const effortLevels = ["low", "medium", "high", "xhigh", "max"] as const;
export const permissionModes = {
  inherit: ["跟随 Claude Code", "由 CLI 解析已加载的设置，不指定默认权限"],
  strict: ["逐次确认", "每次执行命令、编辑和写入前都确认"],
  default: ["标准权限", "遵循 Claude Code 权限规则，仅在 CLI 请求时确认"],
  acceptEdits: ["自动接受编辑", "由 CLI 自动批准允许范围内的文件编辑，其他操作仍可能询问"],
  auto: ["自动判断", "由 Claude Code 自动评估操作，需当前 CLI、模型及账号支持"],
  dontAsk: ["不询问", "拒绝未预先允许且需要确认的操作"],
  plan: ["计划模式", "只分析和规划，不提供写入及命令工具"],
  bypassPermissions: ["跳过权限检查", "Claude Code 可直接执行命令、修改或删除文件"],
} as const;
export type Mode = keyof typeof permissionModes;
export function validMode(value: unknown): value is Mode {
  return typeof value === "string" && Object.hasOwn(permissionModes, value);
}

export const codingTools = [
  "Read",
  "Write",
  "Edit",
  "Bash",
  "Glob",
  "Grep",
  "AskUserQuestion",
  "Agent",
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
  "TodoWrite",
];
export const toolOptions = [
  ...codingTools,
  "WebFetch",
  "WebSearch",
  "Skill",
  "NotebookEdit",
  "ToolSearch",
  "TaskStop",
  "TaskOutput",
];
export type Tools = "coding" | "readonly" | "native" | string[];
export function turnFields(
  trusted: boolean,
  model: string,
  effort: string,
  mode: Mode,
  tools: Tools,
  scope: { cwd: string; id: string } | null,
) {
  const safe = mode === "bypassPermissions" && !scope ? "strict" : mode;
  return {
    trusted,
    model: model || undefined,
    effort: effort || undefined,
    ...(trusted && safe === "plan" ? { plan: true } : {}),
    ...(trusted && safe !== "strict" && safe !== "plan" ? { permissionMode: safe } : {}),
    ...(trusted && safe === "bypassPermissions" ? { confirmBypass: scope } : {}),
    ...(trusted && tools !== "coding" ? { toolPreset: tools } : {}),
  };
}
export function resolveTools(input: unknown, trusted: boolean, plan: boolean) {
  if (!trusted) return [];
  if (plan || input === "readonly") return ["Read", "Glob", "Grep", "AskUserQuestion"];
  if (input === "native") return { type: "preset" as const, preset: "claude_code" as const };
  if (input === undefined || input === "coding") return codingTools;
  if (Array.isArray(input) && input.every((t) => typeof t === "string" && toolOptions.includes(t)))
    return [...new Set<string>(input)];
  return null;
}
