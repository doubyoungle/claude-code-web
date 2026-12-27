import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const claudeUiStateActions = ["pin", "unpin", "archive", "unarchive"] as const;
export type ClaudeUiStateAction = (typeof claudeUiStateActions)[number];

export type ClaudeUiState = {
  pinned: string[];
  archived: string[];
};

const UUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

declare global {
  var __claudeWebUiStateQueue: Promise<unknown> | undefined;
}

function emptyState(): ClaudeUiState {
  return { pinned: [], archived: [] };
}

export function claudeUiStatePath(): string {
  return join(homedir(), ".claude-web", "ui-state.json");
}

function uuidList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((id): id is string => typeof id === "string" && UUID_RE.test(id))
        .map((id) => id.toLowerCase()),
    ),
  ];
}

function normalizeState(value: unknown): ClaudeUiState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyState();
  const state = value as Record<string, unknown>;
  return { pinned: uuidList(state.pinned), archived: uuidList(state.archived) };
}

/** Read local UI metadata. Missing, unreadable or malformed files fail closed to empty state. */
export async function getClaudeUiState(): Promise<ClaudeUiState> {
  try {
    return normalizeState(JSON.parse(await readFile(claudeUiStatePath(), "utf8")));
  } catch {
    return emptyState();
  }
}

async function writeState(state: ClaudeUiState): Promise<void> {
  const path = claudeUiStatePath();
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, ".ui-state-" + process.pid + "-" + randomUUID() + ".tmp");
  const body = JSON.stringify({ version: 1, pinned: state.pinned, archived: state.archived }, null, 2) + "\n";
  try {
    await writeFile(temporary, body, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const previous = globalThis.__claudeWebUiStateQueue ?? Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  globalThis.__claudeWebUiStateQueue = next.catch(() => {});
  return next;
}

/** Pin, unpin, archive or unarchive one native Claude session. */
export function updateClaudeUiState(action: ClaudeUiStateAction, id: string): Promise<ClaudeUiState> {
  if (!UUID_RE.test(id) || !claudeUiStateActions.includes(action))
    return Promise.reject(new Error("无效的界面状态参数"));
  id = id.toLowerCase();
  return serialized(async () => {
    const state = await getClaudeUiState();
    const set = (list: string[], name: "pinned" | "archived") => {
      const next = list.filter((item) => item !== id);
      if (name === "pinned" ? action === "pin" : action === "archive") next.unshift(id);
      state[name] = next;
    };
    if (action === "pin" || action === "unpin") set(state.pinned, "pinned");
    else set(state.archived, "archived");
    await writeState(state);
    return state;
  });
}

/** Remove metadata when the corresponding Claude session is deleted. */
export function removeClaudeUiState(id: string): Promise<ClaudeUiState> {
  if (!UUID_RE.test(id)) return Promise.resolve(emptyState());
  id = id.toLowerCase();
  return serialized(async () => {
    const state = await getClaudeUiState();
    const pinned = state.pinned.filter((item) => item !== id);
    const archived = state.archived.filter((item) => item !== id);
    if (pinned.length === state.pinned.length && archived.length === state.archived.length) return state;
    const next = { pinned, archived };
    await writeState(next);
    return next;
  });
}
