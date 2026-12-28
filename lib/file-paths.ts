export function isWindowsStyleFilePath(filePath: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith("\\\\") || filePath.startsWith("//");
}

export function normalizeFilePathSlashes(filePath: string): string {
  if (isWindowsStyleFilePath(filePath)) {
    return filePath.replace(/\\/g, "/");
  }
  return filePath;
}

/**
 * Comparison key for a file path. Windows paths are case-insensitive on disk,
 * and browsers do not expose `process.platform`, so fold casing by path syntax
 * instead; POSIX paths stay case-sensitive (macOS volumes are handled separately).
 */
export function filePathKey(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  return isWindowsStyleFilePath(filePath) ? normalized.toLowerCase() : normalized;
}

export function sameFilePath(a: string, b: string): boolean {
  return filePathKey(a) === filePathKey(b);
}

/** Whether `filePath` is `folder` itself or an entry below it. */
export function isFilePathWithin(filePath: string, folder: string): boolean {
  const fileKey = filePathKey(filePath);
  const folderKey = filePathKey(folder).replace(/\/+$/, "");
  return fileKey === folderKey || fileKey.startsWith(`${folderKey}/`);
}

export function encodeFilePathForApi(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const segments = normalized.split("/").filter(Boolean);
  // A literal "//" prefix is normalized away by URL routing before it reaches
  // the catch-all handler, so a UNC root must live inside the first segment:
  // "//host" encodes as "%2F%2Fhost" and decodes back as a single segment.
  if (normalized.startsWith("//") && segments.length > 0) {
    segments[0] = `//${segments[0]}`;
  }
  return segments.map(encodeURIComponent).join("/");
}

export function getFileName(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath).replace(/\/+$/, "");
  return normalized.split("/").pop() ?? normalized;
}

export function getFileDirectory(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath).replace(/\/+$/, "");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) return "";
  if (lastSlash === 0) return "/";
  if (lastSlash === 2 && /^[a-zA-Z]:\//.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, lastSlash);
}

export function getRelativeFilePath(filePath: string, cwd?: string): string {
  if (!cwd) return filePath;

  const normalizedFile = normalizeFilePathSlashes(filePath);
  const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
  const fileKey = filePathKey(normalizedFile);
  // Keep the separator until the drive syntax has been recognized (C:/ vs C:).
  const cwdKey = filePathKey(cwd).replace(/\/$/, "");
  if (fileKey.startsWith(cwdKey + "/")) {
    return normalizedFile.slice(normalizedCwd.length + 1);
  }
  return filePath;
}

export function joinFilePath(parent: string, child: string): string {
  return `${normalizeFilePathSlashes(parent).replace(/\/$/, "")}/${child}`;
}
