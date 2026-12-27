import { join, isAbsolute, resolve, sep } from "node:path";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { claudeDir } from "./claude-env.mjs";
import { jsonFile } from "./claude-layers";

type Entry = { id: string; key: string; source: string; config: McpServerConfig; revision: string };
export const validName = (name: string) =>
  /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(name) &&
  !["constructor", "__proto__", "prototype"].includes(name);
const dict = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export async function serverSources(cwd: string) {
  const dir = await realpath(claudeDir()).catch(() => claudeDir());
  const issues: string[] = [];
  const root = await jsonFile(
    process.env.CLAUDE_CONFIG_DIR
      ? join(dir, ".claude.json")
      : join(process.env.HOME || homedir(), ".claude.json"),
    true,
  ).catch(() => {
    issues.push(".claude.json");
    return {};
  });
  const entries = new Map<string, Entry>();
  function add(source: string, servers: unknown, pluginRoot?: string) {
    if (!dict(servers)) return;
    for (const [id, item] of Object.entries(servers)) {
      if (!validName(id) || !dict(item) || !["stdio", "http", "sse"].includes(String(item.type ?? "stdio")))
        continue;
      const key = source + "|" + id;
      const raw = JSON.stringify(item, (_key, value) =>
        pluginRoot && typeof value === "string"
          ? value.replaceAll("${CLAUDE_PLUGIN_ROOT}", () => pluginRoot)
          : value,
      );
      const revision = createHash("sha256")
        .update(key + "|" + raw)
        .digest("hex");
      entries.set(key, { key, id, source, config: JSON.parse(raw), revision });
    }
  }
  add("user", root.mcpServers);
  if (!cwd) return { entries, issues };
  add("local", root.projects?.[cwd]?.mcpServers);
  try {
    const project = await jsonFile(join(cwd, ".mcp.json"));
    add("project", project.mcpServers);
  } catch {
    issues.push(".mcp.json");
  }
  try {
    const db = await jsonFile(join(dir, "plugins", "installed_plugins.json"));
    if (!dict(db.plugins)) return { entries, issues };
    const enabled: Record<string, unknown> = {};
    for (const file of [
      join(dir, "settings.json"),
      join(cwd, ".claude", "settings.json"),
      join(cwd, ".claude", "settings.local.json"),
    ]) {
      const s = await jsonFile(file, file === join(dir, "settings.json"));
      if (dict(s.enabledPlugins)) Object.assign(enabled, s.enabledPlugins);
    }
    for (const [plugin, installs] of Object.entries(db.plugins)) {
      if (!/^[\w.-]+@[\w.-]+$/.test(plugin) || !Array.isArray(installs) || enabled[plugin] !== true) continue;
      const install =
        installs.find((x) => x?.projectPath === cwd) ?? installs.find((x) => x?.scope === "user");
      if (!install || !isAbsolute(install.installPath ?? "")) continue;
      try {
        const base = await realpath(install.installPath);
        if (!base.startsWith(join(dir, "plugins") + sep)) continue;
        const manifest = await jsonFile(join(base, ".claude-plugin", "plugin.json"));
        const sources = manifest.mcpServers ?? ".mcp.json";
        for (const spec of Array.isArray(sources) ? sources : [sources]) {
          if (typeof spec === "string" && !resolve(base, spec).startsWith(base + sep)) continue;
          const obj = typeof spec === "string" ? await jsonFile(resolve(base, spec)) : spec;
          if (dict(obj)) add("plugin:" + plugin, obj.mcpServers ?? obj, base);
        }
      } catch {
        issues.push(plugin);
      }
    }
  } catch {
    issues.push("plugins");
  }
  return { entries, issues };
}
