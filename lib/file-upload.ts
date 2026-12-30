import { unsafeWindowsName } from "./path-security";
import fs from "fs";
import path from "path";

export const UPLOAD_CONFLICT_STRATEGIES = ["error", "overwrite", "skip"] as const;
export type UploadConflictStrategy = (typeof UPLOAD_CONFLICT_STRATEGIES)[number];

const UPLOAD_CONFLICT_STRATEGY_SET = new Set<string>(UPLOAD_CONFLICT_STRATEGIES);

export interface UploadTargetInspection {
  conflicts: string[];
  nonReplaceable: string[];
  versions: Map<string, string>;
}

export function parseUploadConflictStrategy(value: string | null): UploadConflictStrategy | null {
  const candidate = value ?? "error";
  return UPLOAD_CONFLICT_STRATEGY_SET.has(candidate) ? (candidate as UploadConflictStrategy) : null;
}

/**
 * `.git` is never listed, so nothing the explorer shows is it or inside it.
 * Matched as Git's own `is_ntfs_dotgit()` does, on every platform: a
 * case-insensitive disk and NTFS read `.GIT`, `.git.`, `.git::$INDEX_ALLOCATION`
 * (a stream after `:`) and the 8.3 short name `GIT~1` as the same folder.
 */
export function isGitName(name: string): boolean {
  return /^(?:\.git|git~1)[. ]*(?::|$)/i.test(name);
}

function invalidNameError(name: string): string | null {
  if (
    !name ||
    (process.platform === "win32" && unsafeWindowsName(name)) ||
    name === "." ||
    name === ".." ||
    name.includes("\0")
  ) {
    return `Invalid file name: ${name || "(empty)"}`;
  }
  return null;
}

export function validateUploadFileNames(fileNames: string[]): string | null {
  if (fileNames.length === 0) return "No files selected";

  const seen = new Set<string>();
  for (const fileName of fileNames) {
    const invalid = invalidNameError(fileName);
    if (invalid) return invalid;
    if (fileName.includes("/") || path.basename(fileName) !== fileName) {
      return `File names must not contain a path: ${fileName}`;
    }
    if (process.platform === "win32" && fileName.includes(":")) {
      return `Invalid file name: ${fileName}`;
    }
    if (seen.has(fileName)) return `Duplicate file name in upload: ${fileName}`;
    seen.add(fileName);
  }

  return null;
}

/**
 * Checks each file's path inside the upload folder: relative, `/`-separated,
 * no empty, `.` or `..` segment, no `.git`. A path that is also another one's
 * folder is refused, since one of the two could never be written.
 */
export function validateUploadPaths(paths: string[]): string | null {
  if (paths.length === 0) return "No files selected";

  const seen = new Set<string>();
  const folders = new Set<string>();
  for (const uploadPath of paths) {
    const windows = process.platform === "win32";
    if (
      uploadPath.startsWith("/") ||
      /^[a-z]:[\\/]/i.test(uploadPath) ||
      (windows && (uploadPath.includes("\\") || path.win32.isAbsolute(uploadPath)))
    ) {
      return `Upload paths must be relative: ${uploadPath}`;
    }
    const segments = uploadPath.split("/");
    for (const segment of segments) {
      const invalid = invalidNameError(segment);
      if (invalid) return `${invalid} in ${uploadPath || "(empty)"}`;
      if (isGitName(segment)) return `Cannot upload into .git: ${uploadPath}`;
      // A drive (`C:`), NTFS stream (`name:stream`), or anything else the platform reads as more than a name.
      if (path.basename(segment) !== segment || (windows && segment.includes(":"))) {
        return `Invalid file name: ${segment} in ${uploadPath}`;
      }
    }
    if (seen.has(uploadPath)) return `Duplicate file name in upload: ${uploadPath}`;
    seen.add(uploadPath);
    for (let index = 1; index < segments.length; index += 1) folders.add(segments.slice(0, index).join("/"));
  }
  for (const uploadPath of paths) {
    if (folders.has(uploadPath)) return `${uploadPath} is both a file and a folder in the upload`;
  }

  return null;
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The existing entry's path with the spelling the disk holds. On Windows a
 * rename onto `foo.txt` changes the stored name of `Foo.txt`; callers that
 * replace an entry use this so a request's casing never renames the file.
 */
export function existingEntryPath(directory: string, name: string): string {
  if (process.platform !== "win32") return path.join(directory, name);
  try {
    const match = fs.readdirSync(directory).find((entry) => entry.toLowerCase() === name.toLowerCase());
    return path.join(directory, match ?? name);
  } catch {
    return path.join(directory, name);
  }
}

export class ReadOnlyFileError extends Error {
  readonly status = 403;
}

// Renaming a staged file can replace a read-only file in a writable directory.
// Check both an explicit read-only mode and the current user's POSIX access.
export function assertWritableFile(destination: string, stat: fs.Stats | fs.BigIntStats): void {
  if ((Number(stat.mode) & 0o222) === 0) throw new ReadOnlyFileError("File is read-only");
  if (process.platform !== "win32") fs.accessSync(destination, fs.constants.W_OK);
}

/**
 * Where a file of the upload goes. Its folders are looked at one segment at
 * a time with `lstat`, so a link on the way is seen and never followed.
 * @returns The destination, or null when a folder on the way is missing (nothing there yet)
 *   or is not a real folder (the write will be refused)
 */
function existingDestination(directory: string, uploadPath: string): string | null {
  const segments = uploadPath.split("/");
  let current = directory;
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null;
  }
  return path.join(current, segments[segments.length - 1]);
}

function uploadVersion(stat: fs.BigIntStats): string {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(":");
}

export function inspectUploadTargets(directory: string, uploadPaths: string[]): UploadTargetInspection {
  const conflicts: string[] = [];
  const nonReplaceable: string[] = [];
  const versions = new Map<string, string>();

  for (const uploadPath of uploadPaths) {
    const destination = existingDestination(directory, uploadPath);
    const stat = destination && fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false });
    if (!stat) continue;

    conflicts.push(uploadPath);
    if (!stat.isFile() || stat.isSymbolicLink()) nonReplaceable.push(uploadPath);
    else versions.set(uploadPath, uploadVersion(stat));
  }

  return { conflicts, nonReplaceable, versions };
}

/**
 * Creates the folders of one uploaded file's path inside the upload folder,
 * one segment at a time, and returns the file's destination. A segment that
 * is a file or a link is refused rather than followed, so a link inside the
 * project cannot send the write outside the allowed roots. Synchronous, so
 * nothing runs between a segment's check and the next one.
 */
export function prepareUploadDestination(directory: string, uploadPath: string): string {
  const segments = uploadPath.split("/");
  let current = directory;
  for (let index = 0; index < segments.length - 1; index += 1) {
    let candidate = existingEntryPath(current, segments[index]);
    let stat = lstatOrNull(candidate);
    if (!stat) {
      try {
        fs.mkdirSync(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      candidate = existingEntryPath(current, segments[index]);
      stat = fs.lstatSync(candidate);
    }
    current = candidate;
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`${segments.slice(0, index + 1).join("/")} is not a folder`);
    }
  }
  return existingEntryPath(current, segments[segments.length - 1]);
}

function replaceableMode(destination: string, stat: fs.Stats | fs.BigIntStats): number {
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("Cannot replace a directory or symbolic link");
  }
  assertWritableFile(destination, stat);
  return Number(stat.mode) & 0o777;
}

// A private directory beside the destination keeps the rename on the same
// filesystem and gives us ownership of the staging file, even on write failure.
function stagingDirectoryPrefix(destination: string): string {
  return path.join(path.dirname(destination), ".claude-upload-");
}

// Upload roots are canonical when authorized. Pin identity over all async
// boundaries, including reading form data and writing a large file.
export function pinDirectory(directory: string) {
  const original = fs.lstatSync(directory, { bigint: true });
  return () => {
    const current = fs.lstatSync(directory, { bigint: true });
    if (
      !current.isDirectory() ||
      original.dev !== current.dev ||
      original.ino !== current.ino ||
      fs.realpathSync(directory) !== directory
    )
      throw Error("Upload directory changed");
  };
}

// Only the write to a pinned descriptor can yield. Never reopen a path for
// chmod or cleanup after a different folder has taken its place.
export async function writeUpload(
  destination: string,
  bytes: Buffer,
  expectedVersion: string | undefined,
  onCleanupWarning?: () => void,
) {
  const overwrite = expectedVersion !== undefined;
  if (overwrite) destination = existingEntryPath(path.dirname(destination), path.basename(destination));
  const parent = pinDirectory(path.dirname(destination));
  parent();
  // The batch may have yielded while reading bytes or uploading earlier files.
  // Compare to the batch inspection both before staging and before replacement.
  const checkedMode = () => {
    const current = fs.lstatSync(destination, { bigint: true });
    const mode = replaceableMode(destination, current);
    if (uploadVersion(current) !== expectedVersion) throw Error("Upload destination changed");
    return mode;
  };
  const mode = overwrite ? checkedMode() : undefined;
  const stage = overwrite ? fs.mkdtempSync(stagingDirectoryPrefix(destination)) : null;
  let checkStage: (() => void) | undefined;
  const target = stage ? path.join(stage, "upload") : destination;
  let owned: fs.BigIntStats | undefined;
  const verify = () => {
    parent();
    checkStage?.();
    if (owned) {
      const stat = fs.lstatSync(target, { bigint: true });
      if (stat.dev !== owned.dev || stat.ino !== owned.ino || !stat.isFile())
        throw Error("Upload file changed");
    }
  };
  let committed = false;
  try {
    if (stage) checkStage = pinDirectory(stage);
    verify();
    const fd = fs.openSync(target, "wx", mode);
    try {
      owned = fs.fstatSync(fd, { bigint: true });
      await new Promise<void>((resolve, reject) =>
        fs.writeFile(fd, bytes, (error) => (error ? reject(error) : resolve())),
      );
      if (mode !== undefined) fs.fchmodSync(fd, mode);
    } finally {
      fs.closeSync(fd);
    }
    verify();
    if (stage) {
      checkedMode();
      fs.renameSync(target, destination);
    }
    committed = true;
  } finally {
    // Cleanup is secondary. Never replace a write error or report a committed
    // rename as failed. Leave uncertain paths untouched for manual inspection.
    try {
      if (!committed && owned) {
        verify();
        fs.unlinkSync(target);
      }
      if (stage) {
        parent();
        if (!checkStage) throw Error("Unverified upload folder");
        checkStage();
        fs.rmdirSync(stage);
      }
    } catch {
      onCleanupWarning?.();
    }
  }
}

/**
 * `writeUpload()` with nothing awaited, for the file viewer's save
 * (`lib/text-edit-write.ts`): its caller authorizes the path just before, so
 * the staging folder, the staging file and the rename all go to the folder
 * that check saw. `beforeRename` may throw to leave the file as it is.
 * Uploads keep the async one: a 100 MB file written synchronously would stall
 * the server, while a save is at most a few MB.
 */
export function replaceFileContentsSync(destination: string, bytes: Buffer, beforeRename?: () => void): void {
  destination = existingEntryPath(path.dirname(destination), path.basename(destination));
  const mode = replaceableMode(destination, fs.lstatSync(destination));
  const stagingDirectory = fs.mkdtempSync(stagingDirectoryPrefix(destination));
  const stagingFile = path.join(stagingDirectory, "upload");
  try {
    fs.writeFileSync(stagingFile, bytes, { flag: "wx", mode });
    fs.chmodSync(stagingFile, mode);
    replaceableMode(destination, fs.lstatSync(destination));
    beforeRename?.();
    fs.renameSync(stagingFile, destination);
  } finally {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
  }
}
