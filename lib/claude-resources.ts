import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { join, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { lstat, mkdir, readdir, readFile, realpath, rename, stat } from "node:fs/promises";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import {
  atomicWrite,
  ClaudeSettingsError,
  getClaudeSettings,
  settingsBackup,
  withSettingsQueue,
} from "./claude-settings";

type Args = {
  action: string;
  id?: string;
  revision?: string;
  text?: string;
  cwd?: string;
  trusted?: boolean;
};
const home = () => process.env.HOME || homedir();
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const name = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/;
const valid = (id: string) => name.test(id) && !["constructor", "__proto__", "prototype"].includes(id);
const fail = (message: string, status = 400): never => {
  throw new ClaudeSettingsError(status, message);
};
async function info(path: string) {
  try {
    return await lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
async function safeDirectory(path: string, create = false) {
  if (create)
    await mkdir(path, { mode: 0o700 }).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
  const entry = await info(path);
  if (entry && !entry.isDirectory()) fail("目录不可为链接");
  return !!entry;
}
async function documents(action: string, id: string, text: string, revision?: string) {
  const base = join(home(), ".claude");
  const skills = join(base, "skills");
  const write = action === "write";
  await safeDirectory(base, write);
  if (action === "skills") {
    if (!(await safeDirectory(skills))) return { skills: [] };
    const entries = await readdir(skills, { withFileTypes: true });
    const result: string[] = [];
    for (const e of entries)
      if (e.isDirectory() && valid(e.name) && (await info(join(skills, e.name, "SKILL.md")))?.isFile())
        result.push(e.name);
    return { skills: result.sort() };
  }
  if (id) {
    if (!valid(id)) fail("请输入合法的技能目录名");
    await safeDirectory(skills, write);
    await safeDirectory(join(skills, id), write);
  }
  const file = id ? join(skills, id, "SKILL.md") : join(base, "CLAUDE.md");
  const metadata = await info(file);
  if (metadata && (!metadata.isFile() || metadata.size > 524288)) fail("仅处理 512 KiB 内的普通文件");
  const before = metadata ? await readFile(file, "utf8") : "";
  if (action === "read") return { text: before, revision: metadata ? sha(before) : "new" };
  if ((metadata ? sha(before) : "new") !== revision) fail("文件已更改，请重新读取", 409);
  if (action === "archive") {
    if (!id || !metadata) fail("只能归档已有技能");
    await rename(file, join(skills, id, "SKILL.md." + Date.now() + ".bak"));
    return { archived: true };
  }
  if (typeof text !== "string" || Buffer.byteLength(text) > 524288 || text.includes("\0"))
    fail("请输入 512 KiB 内的文本");
  await atomicWrite(file, text, 0o600);
  return { revision: sha(text), text };
}

function cli(args: string[], input = "") {
  const env = { ...process.env };
  delete env.CLAUDE_CONFIG_DIR;
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      "claude",
      args,
      { cwd: home(), env, timeout: 60000, maxBuffer: 4 * 1024 * 1024 },
      (e, out) => {
        if (e) reject(new ClaudeSettingsError(422, "Claude CLI 未完成操作，请检查名称、配置和本机网络"));
        else resolve(out);
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
async function servers(): Promise<Record<string, McpServerConfig>> {
  const file = join(home(), ".claude.json");
  if (!(await info(file))?.isFile()) return {};
  const map = JSON.parse(await readFile(file, "utf8"))?.mcpServers;
  return Object.fromEntries(
    Object.entries(map ?? {}).filter(
      ([key, item]) =>
        valid(key) &&
        item &&
        typeof item === "object" &&
        [undefined, "stdio", "http", "sse"].includes((item as { type?: string }).type),
    ),
  ) as Record<string, McpServerConfig>;
}
declare global {
  var __claudeMcpGrants: Map<string, Map<string, string>> | undefined;
}
const grants = (globalThis.__claudeMcpGrants ??= new Map());
export async function approvedServers(cwd: string) {
  const selected = grants.get(cwd);
  if (!selected?.size) return {};
  return Object.fromEntries(
    Object.entries(await servers()).filter(([key, s]) => selected.get(key) === sha(JSON.stringify(s))),
  );
}
export async function resource({ action, id = "", text = "", revision, cwd = "", trusted }: Args) {
  if (typeof id !== "string" || typeof text !== "string") fail("无效参数");
  if (["backup", "backups", "restore"].includes(action)) return settingsBackup(action, revision, id);
  if (["skills", "write", "read", "archive"].includes(action))
    return withSettingsQueue(() => documents(action, id, text, revision));
  if (["plugins", "install", "uninstall", "enable", "disable"].includes(action)) {
    if (action !== "plugins") {
      if (!/^[\w][\w.-]{0,119}@[\w][\w.-]{0,119}$/.test(id)) fail("请使用 插件名@市场名");
      const state = await getClaudeSettings();
      if (state.revision !== revision) fail("设置已变化，请刷新", 409);
      if (state.exists) await settingsBackup("backup", revision);
      await cli([
        "plugin",
        action,
        "--scope",
        "user",
        ...(action === "uninstall" ? ["--keep-data"] : []),
        id,
      ]);
    }
    const list = JSON.parse(await cli(["plugin", "list", "--json"]));
    return {
      plugins: list
        .filter((p: { scope: string }) => p.scope === "user")
        .map((p: { id: string; enabled: boolean; version: string }) => ({
          id: p.id,
          enabled: p.enabled,
          version: p.version,
        })),
    };
  }
  if (!["mcp", "add", "remove", "grant", "revoke"].includes(action)) fail("未知操作");
  if (action !== "mcp" && !valid(id)) fail("无效服务名");
  if (action === "add") {
    const spec = JSON.parse(text);
    if (!spec || typeof spec !== "object" || !["stdio", "http", "sse"].includes(spec.type ?? "stdio"))
      fail("请使用 stdio、http 或 sse 配置");
    await cli(["mcp", "add-json", "--scope", "user", id, "-"], text);
  }
  if (action === "remove") {
    await cli(["mcp", "remove", "--scope", "user", id]);
    for (const selected of grants.values()) selected.delete(id);
  }
  const map = await servers();
  const path = trusted === true && isAbsolute(cwd) ? await realpath(cwd) : "";
  const selected = grants.get(path) ?? new Map<string, string>();
  if (action === "grant" || action === "revoke") {
    if (!path || !(await stat(path)).isDirectory() || !map[id]) fail("请先信任当前项目并刷新服务列表");
    if (action === "grant") {
      const hash = sha(JSON.stringify(map[id]));
      if (hash !== revision) fail("配置已更改，请重新确认", 409);
      selected.set(id, hash);
    } else selected.delete(id);
    grants.set(path, selected);
  }
  return {
    servers: Object.entries(map).map(([id, s]) => {
      const fingerprint = sha(JSON.stringify(s));
      return {
        id,
        type: s.type ?? "stdio",
        revision: fingerprint,
        enabled: selected.get(id) === fingerprint,
      };
    }),
  };
}
