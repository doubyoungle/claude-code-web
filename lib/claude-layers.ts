import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import { claudeDir } from "./claude-env.mjs";
import {
  atomicWrite,
  ClaudeSettingsError,
  mergeRedacted,
  redactClaudeSettings,
  validateSettings,
} from "./claude-settings";

export type Scope = "user" | "project" | "local";
const keys = [
  "model",
  "effortLevel",
  "permissions",
  "hooks",
  "language",
  "outputStyle",
  "alwaysThinkingEnabled",
];
export function layerFields(settings: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => keys.includes(key)));
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fail = (text: string, status = 400): never => {
  throw new ClaudeSettingsError(status, text);
};
export async function projectPath(cwd: string, trusted?: boolean) {
  if (!trusted || !isAbsolute(cwd)) return fail("请先信任当前项目");
  const path = await realpath(cwd);
  if (!(await stat(path)).isDirectory()) return fail("项目目录不存在");
  return path;
}
export async function regular(path: string, userRead = false) {
  try {
    if (userRead) path = await realpath(path);
    const file = await lstat(path);
    if (!file.isFile() || file.nlink !== 1 || file.size > 2 * 1024 * 1024 || (await realpath(path)) !== path)
      return fail("只支持 2 MiB 以内的普通配置文件");
    return { text: await readFile(path, "utf8"), mode: file.mode & 0o777 };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
}
function parseJson(text: string) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return fail("配置文件不是有效的 JSON", 422);
  }
}
export async function jsonFile(path: string, userRead = false) {
  const file = await regular(path, userRead);
  if (!file) return {};
  const value = parseJson(file.text);
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("配置文件必须是 JSON 对象");
  return value;
}
export async function layer(cwd: string, scope: Scope, text?: string, revision?: string) {
  const dir = scope === "user" ? claudeDir() : join(cwd, ".claude");
  const file = scope === "local" ? "settings.local.json" : "settings.json";
  const path = join(dir, file);
  const state = await regular(path, scope === "user");
  const current = state ? hash(state.text) : "new";
  const parsed = state ? parseJson(state.text) : {};
  validateSettings(parsed);
  const shown = () => layerFields(parsed);
  if (text !== undefined) {
    if (scope === "user") return fail("请在主设置页修改用户配置");
    if (current !== revision) return fail("文件已修改，请重新读取", 409);
    const incoming = parseJson(text);
    validateSettings(incoming);
    if (!Object.keys(incoming).every((k) => keys.includes(k)))
      return fail("仅支持所列字段，认证与环境变量请在用户设置中管理");
    const merged = mergeRedacted(shown(), incoming, false, "");
    validateSettings(merged);
    for (const key of keys) delete parsed[key];
    Object.assign(parsed, merged);
    validateSettings(parsed);
    const next = JSON.stringify(parsed, null, 2) + "\n";
    if (Buffer.byteLength(next) > 2097152) return fail("保存后的文件过大");
    if ((await realpath(cwd)) !== cwd || !path.startsWith(cwd + sep)) return fail("无效项目路径");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if ((await realpath(dir)) !== dir) return fail("项目设置目录不可为链接");
    const latest = await regular(path);
    if (latest?.text !== state?.text) return fail("文件已修改，请重新读取", 409);
    await atomicWrite(path, next, state?.mode ?? 0o600);
    return { settings: redactClaudeSettings(shown()).settings, revision: hash(next) };
  }
  return { settings: redactClaudeSettings(shown()).settings, revision: current };
}
