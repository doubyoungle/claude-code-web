import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { getSessionMessages, type SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeDir } from "./claude-env.mjs";
import { commandText, commandParts } from "./claude-command.mjs";

type Command = { text: string; name: string };
type NativeRows = {
  typed: Set<string>;
  local: Set<string>;
  caveats: Set<string>;
  outputs: Map<string, SessionMessage[]>;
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
  selected: Set<string>,
  commands: Map<string, Command>,
): Promise<NativeRows | undefined> {
  if (!isAbsolute(cwd) || !/^[0-9a-f-]{36}$/i.test(id)) return;
  const typed = new Set<string>(),
    local = new Set<string>(),
    caveats = new Set<string>();
  const outputs = new Map<string, SessionMessage[]>();
  const roots = new Map<string, string>();
  for (const uuid of commands.keys()) roots.set(uuid, uuid);
  try {
    const path = join(claudeDir(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), id + ".jsonl");
    if ((await realpath(path)) !== path) return;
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
          !line.includes("<task-notification>") &&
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
          record.cwd !== cwd ||
          typeof record.uuid !== "string"
        )
          continue;
        const { uuid, parentUuid } = record;
        if (record.type === "user" && selected.has(uuid)) {
          if (
            !record.isMeta &&
            (record.rowSource === "user" || record.promptId || record.rowSource === "human")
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
        local.add(root);

        const group = outputs.get(root) ?? [];
        group.push({
          type: "system",
          uuid,
          session_id: id,
          parent_tool_use_id: null,
          parent_agent_id: null,
          message: { role: "system", content: record.content },
        });
        outputs.set(root, group);
      }
    } finally {
      await file.close();
    }
    return { typed, local, caveats, outputs };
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

export async function commandHistory(id: string, cwd: string, json = false) {
  const rows = await getSessionMessages(id, { dir: cwd, includeSystemMessages: json });
  const commands = new Map<string, Command>();
  const candidates = new Map<string, string>();
  for (const row of rows) {
    const raw = userText(row);
    if (!raw || (!raw.includes("<task-notification>") && !/^\s*<(?:command-|local-command-)/.test(raw)))
      continue;
    candidates.set(row.uuid, raw);
    const text = commandText(raw);
    if (text !== raw) commands.set(row.uuid, { text, name: text.slice(1).split(/\s/, 1)[0] });
  }
  if (!candidates.size) return rows;
  const native = await nativeRows(id, cwd, new Set(rows.map((row) => row.uuid)), commands);
  if (json) {
    const originals = new Map([...(native?.outputs.values() ?? [])].flat().map((row) => [row.uuid, row]));
    const seen = new Set<string>();
    const merged: SessionMessage[] = [];
    for (const row of rows) {
      for (const item of [row, ...(native?.outputs.get(row.uuid) ?? [])]) {
        if (seen.has(item.uuid)) continue;
        seen.add(item.uuid);
        merged.push(originals.get(item.uuid) ?? item);
      }
    }
    return merged;
  }
  const result: SessionMessage[] = [];
  let previous: Command | undefined;
  for (const row of rows) {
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
    if (native?.typed.has(row.uuid) && raw?.includes("<task-notification>")) {
      result.push({ ...row, message: { ...(row.message as object), literalInput: true } });
      previous = undefined;
      continue;
    }
    const command = commands.get(row.uuid);
    if (local && command) {
      result.push({ ...row, message: { role: "user", content: command.text } });
      previous = command;
      for (const output of native?.outputs.get(row.uuid) ?? []) {
        const text = (output.message as { content: string }).content;
        result.push(...outputRows(output, text, command.name).filter((item) => item.message.content.trim()));
      }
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
    result.push(row);
  }
  return result;
}
