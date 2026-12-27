import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { getSessionMessages, type SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeDir } from "./claude-env.mjs";
import { commandText, localOutput } from "./claude-command.mjs";

// The SDK omits system/local_command even with includeSystemMessages.
// Only restore direct children of commands on the SDK-selected branch.
export async function commandHistory(id: string, cwd: string, json = false) {
  const rows = await getSessionMessages(id, { dir: cwd, includeSystemMessages: json });
  if (!isAbsolute(cwd) || !/^[0-9a-f-]{36}$/i.test(id)) return rows;
  const ids = new Set<string>();
  for (const row of rows) {
    const text = (row.message as { content?: unknown })?.content;
    if (
      row.type === "user" &&
      !row.parent_tool_use_id &&
      typeof text === "string" &&
      commandText(text) !== text
    )
      ids.add(row.uuid);
  }
  if (!ids.size) return rows;
  const outputs = new Map<string, SessionMessage>();
  try {
    const path = join(claudeDir(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), id + ".jsonl");
    if ((await realpath(path)) !== path) return rows;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) return rows;
      const lines = createInterface({
        input: file.createReadStream({ autoClose: false }),
        crlfDelay: Infinity,
      });
      for await (const line of lines) {
        if (!line.includes('"local_command"')) continue;
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (
          record?.type !== "system" ||
          record.subtype !== "local_command" ||
          record.isSidechain ||
          record.sessionId !== id ||
          record.cwd !== cwd ||
          !ids.has(record.parentUuid) ||
          typeof record.uuid !== "string" ||
          typeof record.content !== "string"
        )
          continue;
        const output = localOutput(record.content);
        if (!output) continue;
        outputs.set(record.parentUuid, {
          type: json ? "system" : "assistant",
          uuid: record.uuid,
          session_id: id,
          parent_tool_use_id: null,
          parent_agent_id: null,
          message: { role: json ? "system" : "assistant", content: json ? record.content : output },
        });
      }
    } finally {
      await file.close();
    }
  } catch {
    return rows;
  }
  const seen = new Set(rows.map((row) => row.uuid));
  return rows.flatMap((row, index) => {
    const output = outputs.get(row.uuid);
    const next = (rows[index + 1]?.message as { content?: unknown })?.content;
    if (!output || seen.has(output.uuid) || (typeof next === "string" && localOutput(next) !== undefined))
      return [row];
    return [row, output];
  });
}
