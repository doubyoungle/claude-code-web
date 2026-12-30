import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { getSessionInfo, getSessionMessages, type SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeDir } from "./claude-env.mjs";
import { commandText, commandParts } from "./claude-command.mjs";
import { assistantFailure } from "../app/claude/turn-end.mjs";
import { claudeProjectDirName, canonicalClaudeDir } from "./claude-transcript.mjs";
import { samePath } from "./paths";
import { sameCwd } from "./cwd-match";

type Command = { text: string; name: string };
type NativeRows = {
  typed: Set<string>;
  protocol: Set<string>;
  local: Set<string>;
  caveats: Set<string>;
  assistants: Map<string, string | null>;
  supersedes: Map<string, string[]>;
  outputs: Map<string, { row: SessionMessage; commandName: string }>;
};

function userText(row: SessionMessage) {
  if (row.type !== "user" || row.parent_tool_use_id || row.parent_agent_id) return;
  const content = (row.message as { content?: unknown })?.content;
  if (typeof content === "string") return content;
  if (
    Array.isArray(content) &&
    content.length === 1 &&
    content[0]?.type === "text" &&
    typeof content[0].text === "string"
  )
    return content[0].text as string;
}

// The SDK filters system/local_command and strips rowSource. Bind restored
// records to commands on its selected branch, never to arbitrary user XML.
async function nativeRows(
  id: string,
  cwd: string,
  selected: Map<string, SessionMessage["type"]>,
  commands: Map<string, Command>,
): Promise<NativeRows | undefined> {
  if (!isAbsolute(cwd) || !/^[0-9a-f-]{36}$/i.test(id)) return;
  const typed = new Set<string>(),
    protocol = new Set<string>(),
    local = new Set<string>(),
    caveats = new Set<string>();
  const outputs: NativeRows["outputs"] = new Map();
  const assistants: NativeRows["assistants"] = new Map();
  const supersedes: NativeRows["supersedes"] = new Map();
  const roots = new Map([...commands].map(([uuid, command]) => [uuid, { uuid, name: command.name }]));
  try {
    const path = join(await canonicalClaudeDir(claudeDir()), "projects", claudeProjectDirName(cwd), id + ".jsonl");
    const actual = await realpath(path).catch(() => null);
    if (!actual || !samePath(actual, path)) return;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) return;
      const lines = createInterface({
        input: file.createReadStream({ autoClose: false }),
        crlfDelay: Infinity,
      });
      for await (const line of lines) {
        if (/"type"\s*:\s*"api-request-(?:blob|shape)"/.test(line.slice(0, 512))) continue;
        if (
          !line.includes('"local_command"') &&
          !line.includes('"assistant"') &&
          !line.includes("<task-notification>") &&
          !line.includes("<system-reminder>") &&
          !line.includes("<command-") &&
          !line.includes("<local-command-")
        )
          continue;
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (
          record?.isSidechain ||
          record?.sessionId !== id ||
          typeof record.uuid !== "string" ||
          selected.get(record.uuid) !== record.type
        )
          continue;
        const { uuid, parentUuid } = record;
        if (record.type === "assistant") {
          if (Array.isArray(record.supersedes)) {
            supersedes.set(uuid, record.supersedes.filter((id: unknown) => typeof id === "string"));
          }
          // The SDK strips error flags even on regular models returning
          // end_turn. Index only the selected UUIDs, never raw diagnostics.
          const failure = assistantFailure(record);
          if (failure === "output_limit") assistants.set(uuid, "max_output_tokens");
          else if (failure === "context_limit") assistants.set(uuid, "model_context_window_exceeded");
          else if (failure) assistants.set(uuid, "api_error");
          else if (!assistants.has(uuid)) assistants.set(uuid, null);
          continue;
        }
        // Assistant cwd may be absent or track a mid-turn directory change.
        // Its envelope only restricts SDK output. Restoring native command
        // content still requires matching project metadata.
        if (!(await sameCwd(record.cwd, cwd))) continue;
        if (record.type === "user") {
          if (record.isMeta || record.rowSource === "harness" || record.origin?.kind === "task-notification")
            protocol.add(uuid);
          else if (
            record.origin?.kind === "human" ||
            record.rowSource === "user" ||
            record.promptId ||
            record.rowSource === "human"
          )
            typed.add(uuid);
          if (record.rowSource === "local") local.add(uuid);
          if (record.isMeta === true && record.rowSource === "harness") caveats.add(uuid);
          continue;
        }
        if (
          record.type !== "system" ||
          record.subtype !== "local_command" ||
          typeof record.content !== "string" ||
          roots.has(uuid)
        )
          continue;
        const root = roots.get(parentUuid);
        if (!root) continue;
        roots.set(uuid, root);
        local.add(root.uuid);
        outputs.set(uuid, {
          commandName: root.name,
          row: {
            type: "system",
            uuid,
            session_id: id,
            parent_tool_use_id: null,
            parent_agent_id: null,
            message: { role: "system", content: record.content },
          },
        });
      }
    } finally {
      await file.close();
    }
    return { typed, protocol, local, caveats, outputs, assistants, supersedes };
  } catch {
    return;
  }
}

function outputRows(row: SessionMessage, text: string, commandName?: string) {
  return commandParts(text).map(({ text: content, error }, index) => ({
    ...row,
    type: "assistant" as const,
    uuid: index ? row.uuid + ":" + index : row.uuid,
    message: {
      role: "assistant",
      content,
      commandOutput: true,
      ...(commandName && { commandName }),
      ...(error && { commandError: true }),
    },
  }));
}

// Scope replacements to earlier SDK-selected rows of the same turn. A
// transcript can name a tool result, but cannot retract a human prompt.
function retractedRows(rows: SessionMessage[], native: NativeRows | undefined) {
  const removed = new Set<string>();
  if (!native?.supersedes.size) return removed;
  const current = new Set<string>();
  for (const row of rows) {
    if (row.parent_tool_use_id || row.parent_agent_id) continue;
    if (row.type === "user") {
      const content = (row.message as { content?: unknown })?.content;
      if (Array.isArray(content) && content.length && content.every((b) => b?.type === "tool_result"))
        current.add(row.uuid);
      else if (!native.protocol.has(row.uuid)) current.clear();
    } else if (row.type === "assistant") {
      for (const id of native.supersedes.get(row.uuid) ?? []) {
        if (current.has(id)) removed.add(id);
      }
      current.add(row.uuid);
    }
  }
  return removed;
}

export async function commandHistory(id: string, cwd: string, json = false) {
  // SDK 0.3.358 selects the parent chain, but omits trailing system outputs
  // unless includeCommandRows is set (supported at runtime, not yet typed).
  // Keep its UUIDs and ordering authoritative even when restoring raw content.
  const options = { dir: cwd, includeSystemMessages: true, includeCommandRows: "all" };
  const rows = await getSessionMessages(id, options);
  const commands = new Map<string, Command>();
  const candidates = new Map<string, string>();
  const marked = (s: unknown) => typeof s === "string" && /<(?:task-notification|system-reminder)>/.test(s);
  let hasProtocol = false, hasAssistant = false;
  for (const row of rows) {
    if (!json && row.type === "assistant") {
      hasAssistant = true;
      continue;
    }
    if (row.type !== "user") continue;
    const content = (row.message as { content?: unknown })?.content;
    if (marked(content) || (Array.isArray(content) && content.some((b) => marked(b?.text))))
      hasProtocol = true;
    const raw = userText(row);
    if (!raw || !/^\s*<(?:command-|local-command-)/.test(raw)) continue;
    candidates.set(row.uuid, raw);
    const text = commandText(raw);
    if (text !== raw) commands.set(row.uuid, { text, name: text.slice(1).split(/\s/, 1)[0] });
  }
  if (!candidates.size && !hasProtocol && !hasAssistant) return json ? rows : rows.filter((row) => row.type !== "system");
  const info = await getSessionInfo(id, { dir: cwd });
  const transcriptCwd = info?.cwd && info.sessionId === id && (await sameCwd(info.cwd, cwd)) ? info.cwd : cwd;
  const native = await nativeRows(id, transcriptCwd, new Map(rows.map((row) => [row.uuid, row.type])), commands);
  if (json) return rows.map((row) => native?.outputs.get(row.uuid)?.row ?? row);
  const removed = retractedRows(rows, native);
  const removedTools = new Set<string>();
  const result: SessionMessage[] = [];
  let previous: Command | undefined;
  for (let row of rows) {
    if (removed.size) {
      // A provider may retract the call without listing its result. Remove
      // only that block from a batched result, including in the search input.
      const message = row.message as { content?: unknown };
      if (row.type === "assistant" && Array.isArray(message?.content)) {
        for (const block of message.content) {
          if (block?.type !== "tool_use" || typeof block.id !== "string") continue;
          if (removed.has(row.uuid)) removedTools.add(block.id);
          else removedTools.delete(block.id);
        }
      } else if (row.type === "user" && removedTools.size && Array.isArray(message?.content)) {
        const content = message.content.filter((b) => b?.type !== "tool_result" || !removedTools.has(b.tool_use_id));
        if (content.length !== message.content.length) {
          if (!content.length) continue;
          row = { ...row, message: { ...message, content } };
        }
      }
    }
    if (removed.has(row.uuid)) continue;
    if (row.type === "assistant") {
      const message = row.message as { model?: string };
      const error = native?.assistants.get(row.uuid);
      // A missing or unsafe file, or a concurrent branch replacement,
      // leaves the envelope unverified. Do not expose the untrusted body.
      if (error === undefined) {
        result.push({ ...row, message: { role: "assistant", content: [], historyUnverified: true } });
        continue;
      }
      if (error || (message && assistantFailure(message))) {
        result.push({ ...row, message: { ...message, content: [], ...(error && { error }) } });
        continue;
      }
    }
    if (row.type === "system") {
      const output = native?.outputs.get(row.uuid);
      if (output) {
        const text = (output.row.message as { content: string }).content;
        result.push(
          ...outputRows(output.row, text, output.commandName).filter((item) => item.message.content.trim()),
        );
      }
      continue;
    }
    const raw = candidates.get(row.uuid);
    // This flag is present on current SDK records but absent from its public typings.
    const local =
      (row as SessionMessage & { isCompletedLocalCommand?: boolean }).isCompletedLocalCommand === true ||
      native?.local.has(row.uuid);
    if (
      raw &&
      native?.caveats.has(row.uuid) &&
      /^\s*<local-command-caveat>[\s\S]*<\/local-command-caveat>\s*$/.test(raw)
    )
      continue;
    const command = commands.get(row.uuid);
    if (local && command) {
      result.push({ ...row, message: { role: "user", content: command.text, literalInput: true } });
      previous = command;
      continue;
    }
    if (local && raw) {
      const outputs = outputRows(row, raw, previous?.name);
      if (outputs.length) {
        result.push(...outputs.filter((item) => item.message.content.trim()));
        continue;
      }
    }
    previous = undefined;
    if (native?.typed.has(row.uuid) || native?.protocol.has(row.uuid)) {
      const source = native.typed.has(row.uuid) ? { literalInput: true } : { taskProtocol: true };
      result.push({ ...row, message: { ...(row.message as object), ...source } });
    } else result.push(row);
  }
  return result;
}
