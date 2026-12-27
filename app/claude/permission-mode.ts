export const permissionModes = {
  strict: ["逐次确认", "每次执行命令、编辑和写入前都确认"],
  default: ["CLI 默认", "遵循 Claude Code 权限规则，仅在 CLI 请求时确认"],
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
export function modeFields(mode: Mode) {
  if (mode === "strict" || mode === "plan") return {};
  return { permissionMode: mode, confirmBypass: mode === "bypassPermissions" || undefined };
}
