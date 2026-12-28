import { lstat, opendir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { getSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { canonicalClaudeDir } from "./claude-transcript.mjs";
import { sameCwd } from "./cwd-match";

const sessionIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const ambiguousSessionMessage = "发现多个同 ID 的 Claude 会话，当前会话仅供查看。请核对项目目录后重新打开。";

/** The SDK deduplicates global listings by UUID. Check the transcript names
 * separately before any operation that resumes or changes a session. */
async function hasUniqueTranscript(id: string): Promise<boolean> {
  const root = join(await canonicalClaudeDir(), "projects");
  let matches = 0;
  let pending: string[] = [];
  function exists(name: string) {
    return lstat(join(root, name, id + ".jsonl")).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
        throw error;
      },
    );
  }
  for await (const entry of await opendir(root)) {
    if (entry.isDirectory() || entry.isSymbolicLink()) pending.push(entry.name);
    if (pending.length === 32) {
      matches += (await Promise.all(pending.map(exists))).filter(Boolean).length;
      if (matches > 1) return false;
      pending = [];
    }
  }
  matches += (await Promise.all(pending.map(exists))).filter(Boolean).length;
  return matches === 1;
}

export async function resolveClaudeSession(id: string, cwd: string) {
  if (!sessionIdPattern.test(id) || !isAbsolute(cwd)) return;
  const info = await getSessionInfo(id, { dir: cwd });
  if (!info?.cwd || info.sessionId !== id || !(await sameCwd(info.cwd, cwd))) return;
  // Keep scoped history available if the metadata agrees, but never resume a
  // session when permissions or changes to its directory prevent verification.
  const ambiguous = !(await hasUniqueTranscript(id).catch(() => false));
  return { info, cwd: info.cwd, ambiguous };
}
