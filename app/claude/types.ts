export type ClaudeTool = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  status: "running" | "done" | "error" | "denied" | "pending";
  output?: string;
  children?: ClaudeTool[];
  agent?: {
    id: string;
    progress?: string;
    status: "running" | "completed" | "failed" | "stopped" | "paused";
    inferred?: true;
    calls?: number;
    tokens?: number;
    duration?: number;
    type?: string;
    depth?: number;
    lastTool?: string;
    background?: boolean;
    runId?: string;
    error?: string;
  };
};

export type ClaudeApproval = {
  requestId: string;
  tool: ClaudeTool;
  cwd: string;
};

export type ClaudeAttachment = {
  name: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "text/plain" | "application/pdf";
  data: string;
};

export type TurnEnd = "completed" | "output_limit" | "context_limit" | "stopped" | "permission_denied" | "error" | "unknown";

export type Message = {
  uuid?: string;
  role: string;
  text: string;
  turnEnd?: TurnEnd;
  commandOutput?: true;
  commandName?: string;
  commandError?: true;
  tool?: ClaudeTool;
  attachments?: ClaudeAttachment[];
  attachmentsUnavailable?: boolean;
};
