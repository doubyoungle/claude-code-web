import { filePathKey, normalizeFilePathSlashes } from "@/lib/file-paths";

export interface TerminalTab {
  id: string;
  cwd: string;
  /** Which of its folder's terminals this is, shown as "name (2)" from the second on. Fixed for the tab's life. */
  n: number;
  restored?: boolean;
  closing?: "close" | "restart";
}

export const TERMINAL_TABS_KEY = "claude-web:terminal-tabs";

export function terminalCwdKey(cwd: string): string {
  return filePathKey(cwd);
}

export function terminalStorageKey(cwd: string, canonicalCwd?: string): string {
  if (canonicalCwd) return "claude:terminals:resolved:" + normalizeFilePathSlashes(canonicalCwd);
  return "claude:terminals:" + terminalCwdKey(cwd);
}

/** A restored tab first asks for its old shell; reconnecting after an error recreates it instead. */
export function terminalStartMode(restored: boolean | undefined, reconnectKey: number): "restore" | "create" {
  return restored && reconnectKey === 0 ? "restore" : "create";
}

export function newTerminalTab(cwd: string, n = 1): TerminalTab {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return { id, cwd: normalizeFilePathSlashes(cwd), n };
}

/** The lowest number no open terminal of `cwd` has, so a closed terminal's number is used again. */
export function nextTerminalNumber(tabs: readonly TerminalTab[], cwd: string): number {
  const key = terminalCwdKey(cwd);
  let n = 1;
  while (tabs.some((tab) => terminalCwdKey(tab.cwd) === key && tab.n === n)) n += 1;
  return n;
}

export function terminalTabLabel(tab: TerminalTab, folderName: string): string {
  return tab.n > 1 ? `${folderName} (${tab.n})` : folderName;
}

export function restoreTerminalTabs(raw: string | null, canonicalCwd?: string): {
  tabs: TerminalTab[];
  activeId: string | null;
  open: boolean;
} {
  try {
    const saved = JSON.parse(raw ?? "null");
    const tabs: TerminalTab[] = [];
    for (const tab of Array.isArray(saved?.tabs) ? saved.tabs : []) {
      if (
        tab &&
        typeof tab.id === "string" &&
        /^[a-f0-9]{32}$/.test(tab.id) &&
        typeof tab.cwd === "string" &&
        tab.cwd.trim() &&
        !tabs.some((existing) => existing.id === tab.id)
      ) {
        // Tabs saved before a folder could have several terminals have no number: each was its folder's only one.
        tabs.push({
          id: tab.id,
          cwd: normalizeFilePathSlashes(canonicalCwd ?? tab.cwd),
          n: Number.isSafeInteger(tab.n) && tab.n > 0 ? tab.n : 1,
          restored: true,
        });
      }
    }
    return {
      tabs,
      activeId: tabs.some((tab) => tab.id === saved.activeId) ? saved.activeId : null,
      open: saved?.open === true,
    };
  } catch {
    return { tabs: [], activeId: null, open: false };
  }
}
