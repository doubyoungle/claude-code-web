import { createHash } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { lstat, mkdir, readdir, readFile, rename } from "node:fs/promises";
import { claudeDir, claudeExecutable, claudeEnvironment } from "./claude-env.mjs";
import { canonicalClaudeDir } from "./claude-transcript.mjs";
import { execCliFile } from "./claude-probe.mjs";
import { layer, layerFields, projectPath, type Scope } from "./claude-layers";
import { serverSources, validName as valid } from "./claude-mcp-sources";
import {
  atomicWrite,
  ClaudeSettingsError,
  mutateSettingsWithCli,
  readDuringSettingsMutation,
  type ClaudeSettingsView,
  settingsBackup,
  withSettingsQueue,
} from "./claude-settings";

type Args = {
  action: string;
  scope?: Scope;
  source?: string;
  id?: string;
  revision?: string;
  text?: string;
  cwd?: string;
  trusted?: boolean;
};
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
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
async function documents(
  action: string,
  id: string,
  text: string,
  revision?: string,
  cwd = "",
  scope: Scope = "user",
) {
  // A user-level ~/.claude symlink or junction is the trusted config root itself;
  // symlinks inside it are still refused. Project .claude links stay refused.
  const base = cwd ? join(cwd, ".claude") : await canonicalClaudeDir(claudeDir());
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
  const file = id
    ? join(skills, id, "SKILL.md")
    : cwd
      ? join(cwd, scope === "local" ? "CLAUDE.local.md" : "CLAUDE.md")
      : join(base, "CLAUDE.md");
  const metadata = await info(file);
  if (metadata && (!metadata.isFile() || metadata.nlink !== 1 || metadata.size > 524288))
    fail("仅处理 512 KiB 内的普通文件");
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
  const env = claudeEnvironment({ requireCredentials: false });

  return new Promise<string>((resolve, reject) => {
    const child = execCliFile(
      claudeExecutable(),
      args,
      {
        cwd: homedir(),
        env,
        timeout: 60000,
        maxBuffer: 4 * 1024 * 1024,
      },
      ({ error, stdout, timedOut }: { error: Error | null; stdout: string; timedOut: boolean }) => {
        if (timedOut) reject(new ClaudeSettingsError(422, "Claude CLI 操作超时，请检查本机网络后重试"));
        else if (error) reject(new ClaudeSettingsError(422, "Claude CLI 未完成操作，请检查名称、配置和本机网络"));
        else resolve(stdout);
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
declare global {
  var __claudeMcpGrants: Map<string, Map<string, string>> | undefined;
}
const grants = (globalThis.__claudeMcpGrants ??= new Map());
export async function approvedServers(cwd: string) {
  const selected = grants.get(cwd);
  if (!selected?.size) return {};
  return Object.fromEntries(
    [...(await serverSources(cwd)).entries.values()]
      .filter((e) => selected.get(e.key) === e.revision)
      .map((e) => [e.id, e.config]),
  );
}
export async function resource({
  action,
  id = "",
  text = "",
  revision,
  cwd = "",
  trusted,
  scope = "user",
  source = "user",
}: Args) {
  if (!["user", "project", "local"].includes(scope) || typeof source !== "string") fail("无效来源");
  const path = trusted === true && cwd ? await projectPath(cwd, trusted) : "";
  if (!path && scope !== "user") fail("请先信任项目");
  if (action === "layers" || action === "saveLayer") {
    const operation = async (snapshot?: ClaudeSettingsView) => {
      const layers = {
        user: snapshot
          ? {
              settings: layerFields(snapshot.settings),
              revision: snapshot.exists ? snapshot.revision : "new",
            }
          : await layer("", "user"),
        project: path ? await layer(path, "project") : undefined,
        local: path ? await layer(path, "local") : undefined,
      };
      if (action === "saveLayer" && scope === "user") return fail("请在主设置页修改用户配置");
      if (action === "saveLayer") layers[scope] = await layer(path, scope, text, revision);
      return { layers, ...(snapshot && { pluginBusy: true }) };
    };
    return action === "layers"
      ? readDuringSettingsMutation(operation, operation)
      : withSettingsQueue(operation);
  }
  if (scope === "local" && (id || action === "skills")) fail("技能仅支持用户或项目级");

  if (typeof id !== "string" || typeof text !== "string") fail("无效参数");
  if (["backup", "backups", "restore"].includes(action)) return settingsBackup(action, revision, id);
  if (["skills", "write", "read", "archive"].includes(action)) {
    const operation = () => documents(action, id, text, revision, scope === "user" ? "" : path, scope);
    return action === "skills" || action === "read"
      ? readDuringSettingsMutation(operation, operation)
      : withSettingsQueue(operation);
  }
  if (["plugins", "install", "uninstall", "enable", "disable"].includes(action)) {
    if (action !== "plugins") {
      if (!/^[\w][\w.-]{0,119}@[\w][\w.-]{0,119}$/.test(id)) fail("请使用 插件名@市场名");
      await mutateSettingsWithCli(revision, () =>
        cli(["plugin", action, "--scope", "user", ...(action === "uninstall" ? ["--keep-data"] : []), id]),
      );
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
  if (["add", "remove"].includes(action) && source !== "user") fail("仅管理用户级服务");
  if (action === "add") {
    const spec = JSON.parse(text);
    if (!spec || typeof spec !== "object" || !["stdio", "http", "sse"].includes(spec.type ?? "stdio"))
      fail("请使用 stdio、http 或 sse 配置");
    await cli(["mcp", "add-json", "--scope", "user", id, "-"], text);
  }
  if (action === "remove") {
    await cli(["mcp", "remove", "--scope", "user", id]);
    for (const selected of grants.values()) selected.delete("user|" + id);
  }

  const { entries, issues } = await serverSources(path);
  const selected = grants.get(path) ?? new Map<string, string>();
  if (action === "grant" || action === "revoke") {
    const entry = entries.get(source + "|" + id);
    if (!path || !entry) return fail("请先信任当前项目并刷新服务列表");
    if (action === "grant") {
      if (entry.revision !== revision) fail("配置已更改，请重新确认", 409);
      for (const key of selected.keys()) if (key.endsWith("|" + id)) selected.delete(key);
      selected.set(entry.key, entry.revision);
    } else selected.delete(entry.key);
    grants.set(path, selected);
  }
  return {
    issues,
    servers: [...entries.values()].map(({ id, source, key, config, revision }) => ({
      id,
      source,
      type: config.type ?? "stdio",
      revision,
      enabled: selected.get(key) === revision,
    })),
  };
}
