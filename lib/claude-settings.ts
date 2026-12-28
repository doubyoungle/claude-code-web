import { claudeDir } from "./claude-env.mjs";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  lstat,
  open,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SECRET_MASK = "••••••••";
const MAX_SETTINGS_BYTES = 2 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_SETTINGS_BYTES + 64 * 1024;
const MAX_DEPTH = 40;
const MAX_NODES = 60_000;
const MAX_STRING_LENGTH = 1_000_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const NON_SECRET_HELPER_KEYS = new Set(["apikeyhelper", "awscredentialexport"]);

export class ClaudeSettingsError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ClaudeSettingsError";
  }
}

export type ClaudeSettingsView = {
  pluginBusy?: boolean;
  settings: Record<string, unknown>;
  secretFields: string[];
  revision: string;
  exists: boolean;
  path: string;
  displayPath: string;
};

type JsonRecord = Record<string, unknown>;

declare global {
  var __claudeWebSettingsQueue: Promise<void> | undefined;
  var __claudeWebPluginSnapshots: Set<Promise<ClaudeSettingsView | null>> | undefined;
}

function homeDirectory(): string {
  return process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || homedir();
}

export function claudeSettingsPath(): string {
  return join(claudeDir(), "settings.json");
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Identify credential-bearing keys while keeping executable helper paths editable. */
export function isSensitiveKey(key: string): boolean {
  const normalized = normalizedKey(key);
  if (NON_SECRET_HELPER_KEYS.has(normalized)) return false;
  return /(?:token|secret|password|passwd|credential|authorization|cookie|privatekey|apikey|accesskey|authkey|sessionkey)/.test(
    normalized,
  );
}

// Treat custom environment variables and HTTP headers as opaque by default.
// A visible environment field must also pass the embedded credential checks.
const visibleEnv = new Set([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "CLAUDE_CODE_EFFORT_LEVEL",
]);

function sensitiveField(path: string, key: string): boolean {
  if (/(?:^|\.)headers$/i.test(path)) return true;
  if (/(?:^|\.)env$/i.test(path)) return path !== "env" || !visibleEnv.has(key);
  return isSensitiveKey(key);
}

function embeddedCredential(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return (
    /\b(?:bearer|basic)\s+\S+|\bsk-[a-z0-9_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value) ||
    /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/?#]*@/i.test(value) ||
    /(?:token|secret|password|passwd|authorization|cookie|api[_-]?key|access[_-]?key|signature|[?&]key)["']?\s*[:=]\s*\S/i.test(
      value,
    )
  );
}

function childPath(parent: string, key: string | number): string {
  if (typeof key === "number") return parent + "[" + key + "]";
  return parent ? parent + "." + key : key;
}

function maskSensitiveLeaves(value: unknown, sensitive: boolean, path: string, fields: string[]): unknown {
  if (Array.isArray(value))
    return value.map((item, index) => maskSensitiveLeaves(item, sensitive, childPath(path, index), fields));
  if (isRecord(value)) {
    const out: JsonRecord = {};
    for (const [key, item] of Object.entries(value)) {
      const fieldSensitive = sensitive || sensitiveField(path, key);
      out[key] = maskSensitiveLeaves(item, fieldSensitive, childPath(path, key), fields);
    }
    return out;
  }
  if ((sensitive || embeddedCredential(value)) && value !== null && value !== undefined) {
    fields.push(path);
    return SECRET_MASK;
  }
  return value;
}

export function redactClaudeSettings(value: JsonRecord): {
  settings: JsonRecord;
  secretFields: string[];
} {
  const secretFields: string[] = [];
  const settings = maskSensitiveLeaves(value, false, "", secretFields) as JsonRecord;
  return { settings, secretFields: secretFields.sort() };
}

function assertSafeTree(value: unknown): void {
  let nodes = 0;
  const walk = (item: unknown, depth: number) => {
    nodes += 1;
    if (nodes > MAX_NODES) throw new ClaudeSettingsError(413, "设置内容过大");
    if (depth > MAX_DEPTH) throw new ClaudeSettingsError(400, "设置 JSON 嵌套层级过深");
    if (typeof item === "string") {
      if (item.length > MAX_STRING_LENGTH) throw new ClaudeSettingsError(413, "设置中存在过长的字符串");
      return;
    }
    if (item === null || typeof item === "boolean" || typeof item === "number") return;
    if (Array.isArray(item)) {
      if (item.length > MAX_NODES) throw new ClaudeSettingsError(413, "设置中的数组过大");
      for (const child of item) walk(child, depth + 1);
      return;
    }
    if (isRecord(item)) {
      for (const [key, child] of Object.entries(item)) {
        if (FORBIDDEN_KEYS.has(key)) throw new ClaudeSettingsError(400, "设置中包含不允许的字段名");
        if (!key || key.length > 512) throw new ClaudeSettingsError(400, "设置中存在无效的字段名");
        walk(child, depth + 1);
      }
      return;
    }
    throw new ClaudeSettingsError(400, "设置只能包含 JSON 值");
  };
  walk(value, 0);
}

function validateStringList(value: unknown, label: string) {
  if (!Array.isArray(value) || value.length > 1_000)
    throw new ClaudeSettingsError(400, label + "必须是字符串数组");
  if (value.some((item) => typeof item !== "string" || !item.trim() || item.length > 4_096))
    throw new ClaudeSettingsError(400, label + "包含无效条目");
}

function validateKnownFields(settings: JsonRecord): void {
  if ("model" in settings) {
    if (
      typeof settings.model !== "string" ||
      !settings.model.trim() ||
      settings.model.length > 500 ||
      /[\r\n]/.test(settings.model)
    )
      throw new ClaudeSettingsError(400, "模型名称必须是单行非空字符串，最多 500 个字符");
  }
  if ("effortLevel" in settings) {
    if (
      typeof settings.effortLevel !== "string" ||
      !settings.effortLevel.trim() ||
      settings.effortLevel.length > 64
    )
      throw new ClaudeSettingsError(400, "Effort 必须是字符串");
  }
  if ("env" in settings) {
    if (!isRecord(settings.env)) throw new ClaudeSettingsError(400, "env 必须是对象");
    for (const [key, value] of Object.entries(settings.env)) {
      if (!key || key.length > 256 || /[=\0\r\n]/.test(key))
        throw new ClaudeSettingsError(400, "环境变量名无效");
      if (typeof value !== "string" || value.length > 200_000)
        throw new ClaudeSettingsError(400, "环境变量 " + key + " 的值必须是字符串");
    }
  }
  const permissions = settings.permissions;
  if (permissions !== undefined) {
    if (!isRecord(permissions)) throw new ClaudeSettingsError(400, "permissions 必须是对象");
    if ("defaultMode" in permissions) {
      if (
        typeof permissions.defaultMode !== "string" ||
        !permissions.defaultMode.trim() ||
        permissions.defaultMode.length > 64
      )
        throw new ClaudeSettingsError(400, "permissions.defaultMode 必须是字符串");
    }
    for (const key of ["allow", "deny", "ask", "additionalDirectories"]) {
      if (key in permissions) validateStringList(permissions[key], "permissions." + key);
    }
  }
  for (const key of ["hooks", "modelSettings", "statusLine"]) {
    if (key in settings && !isRecord(settings[key])) throw new ClaudeSettingsError(400, key + " 必须是对象");
  }
}

export function validateSettings(settings: unknown): asserts settings is JsonRecord {
  if (!isRecord(settings)) throw new ClaudeSettingsError(400, "settings 必须是 JSON 对象");
  assertSafeTree(settings);
  validateKnownFields(settings);
}

function cloneJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/**
 * Merge a redacted object back over the actual file. A mask stands for the
 * previous value at that exact credential path; any other value is intentional
 * input. Objects are merged recursively so unknown fields and unrelated
 * credentials survive an edit to one section.
 */
export function mergeRedacted(
  previous: unknown,
  incoming: unknown,
  inheritedSensitive: boolean,
  path: string,
): unknown {
  if (incoming === SECRET_MASK) {
    if (!inheritedSensitive && !embeddedCredential(previous))
      throw new ClaudeSettingsError(400, "掩码占位符只能用于密钥字段");
    if (previous === undefined)
      throw new ClaudeSettingsError(400, "密钥字段 " + path + " 没有可保留的原值，请移除或输入新值");
    return cloneJson(previous);
  }
  if (Array.isArray(incoming)) {
    const old = Array.isArray(previous) ? previous : [];
    if (incoming.some((item) => JSON.stringify(item).includes(SECRET_MASK)) && old.length !== incoming.length)
      throw new ClaudeSettingsError(400, "包含掩码的密钥数组不能改变长度，请重新输入新值或保留原数组");
    return incoming.map((item, index) =>
      mergeRedacted(old[index], item, inheritedSensitive, childPath(path, index)),
    );
  }
  if (isRecord(incoming)) {
    const old = isRecord(previous) ? previous : {};
    const out: JsonRecord = {};
    for (const [key, value] of Object.entries(incoming)) {
      if (FORBIDDEN_KEYS.has(key)) throw new ClaudeSettingsError(400, "设置中包含不允许的字段名");
      out[key] = mergeRedacted(
        old[key],
        value,
        inheritedSensitive || sensitiveField(path, key),
        childPath(path, key),
      );
    }
    return out;
  }
  return incoming;
}

type FileState = { text: string; exists: boolean; parsed: JsonRecord; revision: string; mode: number };

async function readSettingsState(path: string): Promise<FileState> {
  let buffer: Buffer;
  let exists = true;
  let mode = 0o600;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new ClaudeSettingsError(422, "~/.claude/settings.json 不是普通文件");
    if (info.size > MAX_SETTINGS_BYTES)
      throw new ClaudeSettingsError(413, "~/.claude/settings.json 超过 2 MiB 限制");
    mode = info.mode & 0o777 || 0o600;
    buffer = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    exists = false;
    buffer = Buffer.alloc(0);
  }
  const text = buffer.toString("utf8");
  let parsed: unknown = {};
  if (text.trim()) {
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      throw new ClaudeSettingsError(422, "~/.claude/settings.json 不是有效的 JSON，请先用文本编辑器修复");
    }
    validateSettings(parsed);
  }
  return { text, exists, parsed: parsed as JsonRecord, revision: sha256(buffer), mode };
}

function viewFromState(path: string, state: FileState): ClaudeSettingsView {
  const redacted = redactClaudeSettings(state.parsed);
  return {
    ...redacted,
    revision: state.revision,
    exists: state.exists,
    path,
    displayPath: process.env.CLAUDE_CONFIG_DIR ? path : "~/.claude/settings.json",
  };
}

export async function withSettingsQueue<T>(operation: () => Promise<T>): Promise<T> {
  const previous = globalThis.__claudeWebSettingsQueue ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  globalThis.__claudeWebSettingsQueue = tail;
  await previous.catch(() => {});
  try {
    return await operation();
  } finally {
    release();
    if (globalThis.__claudeWebSettingsQueue === tail) globalThis.__claudeWebSettingsQueue = undefined;
  }
}

// Publish the queue position before any await. A read arriving on the same
// tick as the plugin must not queue behind the entire CLI process.
const pluginSnapshots = (globalThis.__claudeWebPluginSnapshots ??= new Set<
  Promise<ClaudeSettingsView | null>
>());
export async function readDuringSettingsMutation<T>(
  read: () => Promise<T>,
  duringPlugin: (snapshot: ClaudeSettingsView) => Promise<T>,
): Promise<T> {
  const pending = pluginSnapshots.values().next().value;
  if (!pending) return withSettingsQueue(read);
  const snapshot = await pending;
  if (!snapshot || snapshot.path !== claudeSettingsPath())
    throw new ClaudeSettingsError(409, "插件操作期间无法读取设置，请稍后重试");
  return duringPlugin(snapshot);
}

export async function getClaudeSettings(): Promise<ClaudeSettingsView> {
  const path = claudeSettingsPath();
  return readDuringSettingsMutation(
    async () => viewFromState(path, await readSettingsState(path)),
    async (snapshot) => structuredClone(snapshot),
  );
}

export async function atomicWrite(path: string, text: string, mode: number): Promise<void> {
  let target = path;
  try {
    const info = await stat(path);
    if (info.isFile()) target = await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const directory = dirname(target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, ".settings." + process.pid + "." + randomUUID() + ".tmp");
  let handle;
  try {
    handle = await open(temporary, "wx", mode);
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await chmod(temporary, mode).catch(() => {});
    await rename(temporary, target);
  } catch (error) {
    await handle?.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function saveClaudeSettings(
  incoming: unknown,
  expectedRevision: string,
): Promise<ClaudeSettingsView> {
  if (typeof expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(expectedRevision))
    throw new ClaudeSettingsError(400, "缺少有效的设置修订版本");
  validateSettings(incoming);
  const path = claudeSettingsPath();
  return withSettingsQueue(async () => {
    const state = await readSettingsState(path);
    if (state.revision !== expectedRevision)
      throw new ClaudeSettingsError(409, "设置文件已被其他程序修改，请重新加载后再保存");
    const merged = mergeRedacted(state.parsed, incoming, false, "");
    validateSettings(merged);
    const text = JSON.stringify(merged, null, 2) + "\n";
    if (Buffer.byteLength(text, "utf8") > MAX_SETTINGS_BYTES)
      throw new ClaudeSettingsError(413, "保存后的设置超过 2 MiB 限制");
    const next: FileState = {
      text,
      exists: true,
      parsed: merged,
      revision: sha256(text),
      mode: state.mode,
    };
    if (!state.exists || state.text !== text) {
      await backupCurrent(state);
      await atomicWrite(path, text, state.mode);
    }
    return viewFromState(path, next);
  });
}

export async function readSettingsRequestBody(request: Request): Promise<{
  settings: unknown;
  expectedRevision: string;
}> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new ClaudeSettingsError(400, "无法读取请求");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_REQUEST_BYTES)
    throw new ClaudeSettingsError(413, "请求超过 2 MiB 限制");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ClaudeSettingsError(400, "请求必须是 JSON");
  }
  if (!isRecord(body)) throw new ClaudeSettingsError(400, "请求必须是 JSON 对象");
  return { settings: body.settings, expectedRevision: body.expectedRevision as string };
}

const backupPattern = /^\d{13}-[a-f0-9-]{36}\.json$/;
async function backupDir() {
  let folder = homeDirectory();
  for (const part of [".claude-web", "settings-backups"]) {
    folder = join(folder, part);
    await mkdir(folder, { mode: 0o700 }).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
    if (!(await lstat(folder)).isDirectory()) throw new ClaudeSettingsError(400, "备份目录不可为符号链接");
  }
  return folder;
}
async function backupCurrent(state: FileState) {
  if (!state.exists) return;
  const folder = await backupDir();
  const id = Date.now() + "-" + randomUUID() + ".json";
  await atomicWrite(join(folder, id), state.text, 0o600);
}
// Hold the same queue as web saves through the entire CLI mutation.
export function mutateSettingsWithCli(revision: string | undefined, run: () => Promise<string>) {
  const { promise, resolve } = Promise.withResolvers<ClaudeSettingsView | null>();
  pluginSnapshots.add(promise);
  return withSettingsQueue(async () => {
    try {
      const path = claudeSettingsPath();
      const current = await readSettingsState(path);
      if (current.revision !== revision) throw new ClaudeSettingsError(409, "设置已变化，请刷新");
      await backupCurrent(current);
      resolve({ ...viewFromState(path, current), pluginBusy: true });
      await run();
    } finally {
      pluginSnapshots.delete(promise);
      resolve(null);
    }
  });
}

export async function settingsBackup(action: string, revision?: string, id?: string) {
  const operation = async () => {
    const folder = await backupDir();
    const path = claudeSettingsPath();
    if (action !== "backups") {
      const current = await readSettingsState(path);
      if (current.revision !== revision) throw new ClaudeSettingsError(409, "设置已更改，请重新读取");
      if (action === "backup") {
        if (!current.exists) throw new ClaudeSettingsError(404, "还未创建设置文件");
        await backupCurrent(current);
      } else if (action === "restore" && id && backupPattern.test(id)) {
        const source = join(folder, id);
        if (!(await lstat(source)).isFile()) throw new ClaudeSettingsError(400, "备份文件不可用");
        const previous = await readSettingsState(source);
        if (!previous.exists) throw new ClaudeSettingsError(404, "备份不存在");
        await backupCurrent(current);
        await atomicWrite(path, previous.text, current.mode);
      } else throw new ClaudeSettingsError(400, "无效备份");
    }
    return {
      backups: (await readdir(folder))
        .filter((n) => backupPattern.test(n))
        .sort()
        .reverse(),
    };
  };
  return action === "backups"
    ? readDuringSettingsMutation(operation, operation)
    : withSettingsQueue(operation);
}
