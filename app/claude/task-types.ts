import type { ClaudeApproval, ClaudeTool, Message, TurnEnd } from "./types";
export type Usage = { used: number; total?: number; model?: string };
export type TaskStatus = "running" | "approval" | "stopping" | "completed" | "failed" | "stopped";
export type TaskInfo = {
  id: string;
  runId: string;
  cwd: string;
  summary: string;
  actual?: { model?: string; mode?: string; tools?: string[]; mcp?: string[] };
  status: TaskStatus;
  turnEnd?: TurnEnd;
  started: number;
  ended?: number;
  error?: string;
};
export type TaskSnapshot = {
  runId: string;
  id: string;
  turn: Message[];
  turnEnd?: TurnEnd;
  approval?: ClaudeApproval | null;
  usage?: Usage;
};
export type TaskUpdate = { tasks: TaskInfo[]; live?: TaskSnapshot };
export type TaskEvent = {
  id?: string;
  cwd?: string;
  tools?: string[];
  mcp?: string[];
  mode?: string;
  model?: string;
  tool?: ClaudeTool;
  replaceTurn?: Message[];
  delta?: string;
  commandOutput?: true;
  commandName?: string;
  commandError?: true;
  approval?: ClaudeApproval | null;
  usage?: Usage;
  done?: boolean;
  turnEnd?: TurnEnd;
  error?: string;
};
export function pendingTask(t?: TaskInfo) {
  return !!t && !t.ended;
}
