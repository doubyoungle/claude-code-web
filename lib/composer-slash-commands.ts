export type SlashCommandInfo = {
  name: string;
  description?: string;
  aliasOf?: string;
  source: "extension" | "prompt" | "skill" | "custom" | "builtin";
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
  const sources: SlashCommandInfo["source"][] = ["extension", "prompt", "skill", "custom", "builtin"];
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
