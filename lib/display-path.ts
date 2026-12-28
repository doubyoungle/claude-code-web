/**
 * Display-only path shortening for the settings panels and tool card headers.
 * Nothing reads these strings back: authorization and API calls always use the full path.
 */

function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("//");
}

/** A path with a macOS, Linux or Windows home folder shown as `~`. */
export function shortenPath(path: string): string {
  return path
    .replace(/^\/(?:Users|home)\/[^/]+/, "~")
    .replace(/^[A-Za-z]:[\\/](?:Users|home)[\\/][^\\/]+/i, "~");
}

/**
 * A path inside `root` as `./relative`, anything else as `shortenPath()`.
 * Only a whole leading folder counts, so `/repo-other/x` is not inside `/repo`.
 */
export function displayPathWithin(path: string, root: string): string {
  const windows = isWindowsStylePath(path) || isWindowsStylePath(root);
  const base = root.replace(windows ? /[/\\]+$/ : /\/+$/, "");
  if (!base) return shortenPath(path);
  const comparable = (value: string) => (windows ? value.replace(/\\/g, "/").toLowerCase() : value);
  const normalizedPath = comparable(path);
  const normalizedBase = comparable(base);
  if (normalizedPath === normalizedBase || normalizedPath.startsWith(`${normalizedBase}/`)) {
    return `./${path.slice(base.length).replace(/^[/\\]/, "")}`;
  }
  return shortenPath(path);
}
