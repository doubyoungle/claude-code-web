import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { claudeDir } from "../../../../lib/claude-env.mjs";
import { claudeProjectDirName, canonicalClaudeDir } from "../../../../lib/claude-transcript.mjs";
import { samePath } from "../../../../lib/paths";
import { canonicalizePath } from "../../../../lib/cwd-match";
import { join, resolve, relative, isAbsolute, sep } from "node:path";
import { createInterface } from "node:readline";

type Backup = { backupFileName: string | null };
type Snapshot = { timestamp?: string; trackedFileBackups: Record<string, Backup> };

// SDK dry runs report the exact changed files but not the line contents.
// Native metadata is advisory only. Never write to either history store.
export async function snapshots(id: string, cwd: string, uuid: string) {
  const projects = join(await canonicalClaudeDir(claudeDir()), "projects");
  const name = id + ".jsonl";
  const points = new Map<string, { timestamp?: string; tracked: number }>();
  let backups: Snapshot["trackedFileBackups"] = {};
  try {
    const path = join(projects, claudeProjectDirName(cwd), name);
    const actual = await realpath(path).catch(() => null);
    if (!actual || !samePath(actual, path)) return { points, backups };
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1) return { points, backups };
      const lines = createInterface({
        input: handle.createReadStream({ autoClose: false }),
        crlfDelay: Infinity,
      });
      for await (const line of lines) {
        if (!line.includes('"file-history-snapshot"')) continue;
        try {
          const row = JSON.parse(line);
          if (row.type !== "file-history-snapshot" || typeof row.messageId !== "string") continue;
          const snapshot = row.snapshot as Snapshot;
          if (!snapshot?.trackedFileBackups) continue;
          points.set(row.messageId, {
            timestamp: snapshot.timestamp,
            tracked: Object.keys(snapshot.trackedFileBackups).length,
          });
          if (row.messageId === uuid) backups = snapshot.trackedFileBackups;
        } catch {
          continue;
        }
      }
    } finally {
      await handle.close();
    }
  } catch {
    /* A fork or nonstandard transcript layout may lack native metadata. */
  }
  return { points, backups };
}

async function readText(path: string, missing = false) {
  const actual = await realpath(path).catch((e) => {
    if (missing && e.code === "ENOENT") return null;
    throw e;
  });
  if (actual === null) return "";
  if (!samePath(actual, path)) throw Error();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 96 * 1024) throw Error();
    const bytes = Buffer.alloc(stat.size + 1);
    if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== stat.size) throw Error();
    const raw = bytes.subarray(0, stat.size);
    if (raw.includes(0)) throw Error();
    return new TextDecoder("utf8", { fatal: true }).decode(raw);
  } finally {
    await handle.close();
  }
}

export async function previewFiles(
  id: string,
  cwd: string,
  files: string[],
  backups: Snapshot["trackedFileBackups"],
) {
  const base = await canonicalizePath(cwd);
  const targets = new Map(
    Object.entries(backups).map(([path, backup]) => [resolve(base, path), backup?.backupFileName]),
  );
  return Promise.all(
    files.slice(0, 12).map(async (path) => {
      const absolute = resolve(base, path);
      const local = relative(base, absolute);
      const backup = targets.get(absolute);
      if (
        !local ||
        local === ".." ||
        local.startsWith(".." + sep) ||
        isAbsolute(local) ||
        /(^|[\\/])(\.env(?:\.|$)|\.claude(?:[\\/]|$)|\.ssh(?:[\\/]|$)|\.(?:aws|gnupg|kube|azure|docker|gcloud)(?:[\\/]|$)|\.(?:netrc|npmrc|pypirc|git-credentials)$|(?:credentials|secrets)(?:\.json)?$|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$|.*\.(?:pem|key|p12|pfx)$)/i.test(
          local,
        )
      )
        return null;
      if (backup !== null && (typeof backup !== "string" || !/^[a-f0-9]{16}@v\d+$/i.test(backup)))
        return null;
      try {
        const oldText = await readText(absolute, true);
        const newText =
          backup === null
            ? ""
            : await readText(join(await canonicalClaudeDir(claudeDir()), "file-history", id, backup));
        return { path, oldText, newText, remove: backup === null };
      } catch {
        return null;
      }
    }),
  );
}
