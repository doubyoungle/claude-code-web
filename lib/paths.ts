import { lstatSync, realpathSync } from "fs";
import { dirname, join, normalize, parse, relative, resolve, sep } from "path";
import { isWindowsPathSyntax } from "./at-path";

// ============================================================================
// Path primitives.
//
// Two canonical forms coexist deliberately — pick by where the path is going:
//
//   toNativePath()  Native separators (`D:\repo` on Windows). Use for anything
//                   that reaches fs/path APIs, gets compared against a session
//                   cwd, or is shown to the user. This is the form Claude Code records
//                   cwds in, so it is the default for user-facing paths.
//
//   toSlashPath()   Forward slashes (`D:/repo`). Use only for internal,
//                   never-displayed bookkeeping — the allowed-roots set, and
//                   separator-insensitive text matching. Containment checks
//                   re-normalize their inputs anyway (see path-security.ts),
//                   so this form is about consistent keys, not correctness.
//
// Comparison always goes through samePath()/isPathWithinRoots(), never `===`:
// git emits POSIX-style paths even on Windows, and Windows itself is
// case-insensitive, so raw string equality silently fails on both counts.
// ============================================================================

/** `C:\\`, `C:/`, `\\\\host\\share` or `//host/share`. */
export function isWindowsAbsolutePath(filePath: string): boolean {
  return isWindowsPathSyntax(filePath) || filePath.startsWith("//");
}

/** Rebuild an absolute filesystem path from Next.js catch-all route segments. */
export function filePathFromApiSegments(segments: string[]): string {
  const joined = segments.join("/");
  const slashJoined = toSlashPath(joined);
  if (/^[a-zA-Z]:$/.test(slashJoined)) return `${slashJoined}/`;
  if (isWindowsAbsolutePath(slashJoined)) return slashJoined;
  return "/" + joined.replace(/^\/+/, "");
}

/**
 * Convert a path to native separators. Chiefly for git output: git prints
 * POSIX-style absolute paths even on Windows (`D:/repo/sub`), which never
 * string-compares equal to the native paths Node and Claude Code produce.
 *
 * Only pass paths — a branch name like `feature/x` would become `feature\x`.
 */
export function toNativePath(p: string): string {
  if (!p || process.platform !== "win32") return p;
  return normalize(p);
}

/** Convert a path to forward slashes. See the form guidance above. */
export function toSlashPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function normalizeForComparison(p: string): string {
  const normalized = normalize(toNativePath(p));
  const rootLength = parse(normalized).root.length;
  let end = normalized.length;
  while (end > rootLength && normalized[end - 1] === sep) end--;
  return normalized.slice(0, end);
}

/** Compare alternate spellings of one directory entry on the mounted Mac volume.
 * Matching folded strings alone would conflate separate files on sensitive volumes.
 * lstat keeps two separate symlinks to the same target from counting as one entry.
 */
export function sameMacPathEntry(a: string, b: string): boolean {
  if (process.platform !== "darwin" || !parse(a).root || !parse(b).root) return false;
  if (a.normalize("NFC").toLowerCase() !== b.normalize("NFC").toLowerCase()) return false;
  try {
    if (realpathSync.native(a) !== realpathSync.native(b)) return false;
    const left = lstatSync(a, { bigint: true });
    const right = lstatSync(b, { bigint: true });
    return left.dev === right.dev && left.ino === right.ino;
  } catch {
    return false;
  }
}

/** Canonical spelling for a Mac file that can still be addressed at this path. */
export function macPathSpelling(filePath: string): string {
  if (process.platform !== "darwin") return filePath;
  try {
    const real = realpathSync.native(filePath);
    return real === filePath || sameMacPathEntry(filePath, real) ? real : filePath;
  } catch {
    return filePath;
  }
}

/**
 * Whether two paths denote the same location, tolerating separator style and —
 * on Windows, where the filesystem is case-insensitive — case, including the
 * drive letter (`d:\repo` vs `D:\repo`).
 *
 * Compares lexically: callers wanting symlinks resolved should realpath first.
 */
export function samePath(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const normalizedA = normalizeForComparison(a);
  const normalizedB = normalizeForComparison(b);
  if (process.platform === "win32") {
    return normalizedA.toLowerCase() === normalizedB.toLowerCase();
  }
  return normalizedA === normalizedB || sameMacPathEntry(normalizedA, normalizedB);
}

/**
 * One path with every symlink in it that exists resolved, the missing remainder kept
 * as written. `samePath()` compares lexically and leaves symlinks to the caller, and
 * this is what that means in practice: `/tmp` and `/var/folders/…` are links on
 * macOS, so a folder reached through one is not the same *string* as what the
 * filesystem and git name it, though it is the same place. A deleted file has nothing
 * of its own to resolve, so its nearest existing ancestor is what gets resolved.
 */
export function resolveExistingPath(target: string): string {
  const absolute = resolve(target);
  let candidate = absolute;
  for (;;) {
    try {
      // Git for Windows expands 8.3 aliases like RUNNER~1. Use the native
      // long name for comparisons, including the ancestor of a deleted file.
      const real = process.platform === "win32" || process.platform === "darwin"
        ? realpathSync.native(candidate)
        : realpathSync(candidate);
      return join(real, relative(candidate, absolute));
    } catch {
      const parent = dirname(candidate);
      if (parent === candidate) return absolute;
      candidate = parent;
    }
  }
}

/** `path` resolved, then its real path when it exists; the resolved path when it does not. */
export function realPathOrResolved(path: string): string {
  const resolved = resolve(path);
  try {
    return process.platform === "darwin" ? realpathSync.native(resolved) : realpathSync(resolved);
  } catch {
    return resolved;
  }
}
