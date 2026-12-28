import { query, type SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SlashCommandInfo } from "../../../../lib/composer-slash-commands";
import { claudeExecutable } from "../../../../lib/claude-env.mjs";
import { spawnClaudeCodeProcess } from "../../../../lib/claude-spawn.mjs";

function validName(name: string) {
  return name && !name.startsWith("__") && !/[\s/\\\0]/.test(name);
}

// User/project skills and legacy Markdown commands share SDK metadata.
// Check only SDK-listed names, never read command bodies or send paths.
async function sourceFor(
  command: SlashCommand & { source?: string },
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<SlashCommandInfo["source"]> {
  if (command.builtin) return "prompt";
  if (command.source === "plugin" || command.source === "mcp" || command.source === "skill")
    return command.source;
  const parts = command.name.split(":");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\/]/.test(part))) return "unknown";
  const config = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");
  const project = join(cwd, ".claude");
  const roots =
    command.source === "user"
      ? [config]
      : command.source === "project"
        ? [project]
        : command.source
          ? []
          : [project, config];
  for (const root of roots) {
    if (
      await lstat(join(root, "commands", ...parts) + ".md").then(
        (s) => s.isFile(),
        () => false,
      )
    )
      return "custom";
    if (
      await lstat(join(root, "skills", ...parts, "SKILL.md")).then(
        (s) => s.isFile(),
        () => false,
      )
    )
      return "skill";
  }
  // Older CLIs have no source field. Only accept corroborated namespaces.
  if (!command.source && parts.length > 1 && command.description?.startsWith("(" + parts[0] + ") "))
    return "plugin";
  return !command.source && command.name.startsWith("skill:") ? "skill" : "unknown";
}

export async function menuCommands(commands: SlashCommand[], cwd: string, env: NodeJS.ProcessEnv) {
  const unique = new Map<string, SlashCommand>();
  for (const item of commands) {
    // The CLI appends a display suffix which is not part of the slash token.
    const command =
      !item.builtin && item.name.endsWith(" (MCP)")
        ? { ...item, name: item.name.slice(0, -6), source: "mcp" }
        : item;
    if (validName(command.name) && (!unique.has(command.name) || command.builtin))
      unique.set(command.name, command);
  }
  const rows: SlashCommandInfo[] = await Promise.all(
    [...unique.values()].map(async (command) => ({
      name: command.name,
      description: [command.argumentHint, command.description].filter(Boolean).join(" · ").slice(0, 500),
      source: await sourceFor(command, cwd, env),
    })),
  );
  const names = new Set(unique.keys());
  for (const entry of rows.slice()) {
    for (const alias of unique.get(entry.name)?.aliases ?? []) {
      if (!validName(alias) || names.has(alias)) continue;
      names.add(alias);
      rows.push({
        ...entry,
        name: alias,
        aliasOf: entry.name,
        description: `/${entry.name} 的别名 · ${entry.description}`,
      });
    }
  }
  return rows;
}

// An empty input stream only performs the SDK handshake. No user prompt,
// model turn, persisted session, hooks or MCP servers are needed for discovery.
export async function commandCatalog(cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const executable = claudeExecutable();
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 10000);
  let run: ReturnType<typeof query> | undefined;
  try {
    run = query({
      prompt: (async function* () {})(),
      options: {
        cwd,
        env: { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
        abortController,
        pathToClaudeCodeExecutable: executable,
        spawnClaudeCodeProcess,
        tools: [],
        settingSources: ["user", "project", "local"],
        strictMcpConfig: true,
        settings: { disableAllHooks: true },
        settingsDelivery: "initialize",
        permissionMode: "dontAsk",
        persistSession: false,
      },
    });
    return await menuCommands(await run.supportedCommands(), cwd, env);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    run?.close();
  }
}
