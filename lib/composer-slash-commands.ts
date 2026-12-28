export type SlashCommandInfo = {
  name: string;
  description?: string;
  aliasOf?: string;
  source: "extension" | "prompt" | "skill" | "custom" | "plugin" | "mcp" | "unknown";
};

export type SlashCommandPaletteItem = SlashCommandInfo;

export const TEXT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function slashMatchRank(command: SlashCommandInfo, query: string): number {
  const name = command.name.toLowerCase();
  const bareName = command.source === "skill" && name.startsWith("skill:") ? name.slice(6) : name;
  if (bareName === query || name === query) return 0;
  if (bareName.startsWith(query) || name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  return 3;
}

export function filterSlashCommands(commands: SlashCommandInfo[], query: string): SlashCommandInfo[] {
  const ranked = commands.map((command) => ({ command, rank: slashMatchRank(command, query) }));
  const byName = ranked.filter(({ rank }) => rank < 3);
  const matches =
    byName.length > 0
      ? byName
      : ranked.filter(({ command }) => (command.description ?? "").toLowerCase().includes(query));
  return matches
    .sort((a, b) => a.rank - b.rank || TEXT_COLLATOR.compare(a.command.name, b.command.name))
    .map(({ command }) => command);
}

export function buildSlashCommandLayout(commands: SlashCommandInfo[], query = "") {
  const sources: SlashCommandInfo["source"][] = ["extension", "prompt", "skill", "custom", "plugin", "mcp", "unknown"];
  // Keep Enter on an exact match even if a higher group has a prefix match.
  const exact = query && commands.find((command) => slashMatchRank(command, query) === 0);
  if (exact) sources.unshift(...sources.splice(sources.indexOf(exact.source), 1));
  let index = 0;
  const groups = sources
    .map((source) => ({
      source,
      items: commands
        .filter((command) => command.source === source)
        .map((command) => ({ command, index: index++ })),
    }))
    .filter((group) => group.items.length > 0);
  return { commands: groups.flatMap((group) => group.items.map(({ command }) => command)), groups };
}

export interface ProjectCatalog {
  cwd: string;
  commands: SlashCommandInfo[];
  error: boolean;
  expires: number;
}

export function failedCatalog(cwd: string, previous?: ProjectCatalog): ProjectCatalog {
  return {
    cwd,
    commands: previous?.cwd === cwd ? previous.commands : [],
    error: true,
    expires: Date.now() + 3000,
  };
}

/** An unknown command directory cannot authorize a destructive local alias. */
export function resolveSlashPrompt(prompt: string, catalog?: ProjectCatalog): string | null {
  const name = prompt.match(/^\/([^\s]+)/)?.[1];
  if (!name || catalog?.commands.some((c) => c.name === name)) return prompt;
  const exact = catalog?.commands.find(
    (c) => c.source === "skill" && slashMatchRank(c, name.toLowerCase()) === 0,
  );
  if (exact) return "/" + exact.name + prompt.slice(name.length + 1);
  if (name === "reset") {
    if (!catalog || catalog.error || catalog.expires <= Date.now()) return null;
    return "/clear" + prompt.slice("/reset".length);
  }
  return prompt;
}

export const webSlashCommandNames = [
  "new", "clear", "resume", "model", "effort", "plan", "context", "terminal", "tasks", "help",
] as const;
const webCommands = new Set<string>(webSlashCommandNames);
const directCliExcluded = new Set([
  "reset", "compact", "auto-compact", "autocompact", "rewind", "fork", "rename", "delete",
  "exit", "quit", "logout", "login", "permissions", "reload-plugins", "plugin",
]);

export function slashCommandName(prompt: string): string | undefined {
  return prompt.trimStart().match(/^\/([^/\s]+)(?=\s|$)/)?.[1];
}

export function slashSubmissionState(prompt: string, catalog?: ProjectCatalog, trusted = true) {
  const name = slashCommandName(prompt);
  if (!name || webCommands.has(name)) return "ready";
  if (!trusted) {
    return ["cost", "status", "compact", "autocompact", "auto-compact"].includes(name) ? "ready" : "untrusted";
  }
  if (catalog?.error) return "failed";
  if (!catalog || catalog.expires <= Date.now()) return "loading";
  return "ready";
}

export function canSendDirectCliCommand(prompt: string): boolean {
  const name = slashCommandName(prompt)?.toLowerCase();
  return !!name && !webCommands.has(name) && !directCliExcluded.has(name);
}
