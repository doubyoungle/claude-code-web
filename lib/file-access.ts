import { getAdditionalAllowedRoots } from "./allowed-roots";
import { isExistingPathWithinRoots, isPathWithinRoots } from "./path-security";
export { allowFileRoot, normalizeSlashes } from "./allowed-roots";
export { isWindowsAbsolutePath } from "./paths";

declare global {
  var __claudeWebAllowedRootsCache: { roots: Set<string>; expiresAt: number } | undefined;
}

// Project folders become allowed only after the UI validates a selected
// workspace or linked folder for this server lifetime.
export async function getAllowedFileRoots(): Promise<Set<string>> {
  const now = Date.now();
  const cached = globalThis.__claudeWebAllowedRootsCache;
  if (cached && cached.expiresAt > now) return cached.roots;
  const roots = new Set<string>(getAdditionalAllowedRoots());
  globalThis.__claudeWebAllowedRootsCache = { roots, expiresAt: now + 5000 };
  return roots;
}

/** Authorize a path lexically, without touching the filesystem. */
export function isFilePathAllowed(target: string, allowedRoots: Set<string>): boolean {
  return isPathWithinRoots(target, allowedRoots);
}

/** Authorize an existing path after resolving symbolic links. */
export function isExistingFilePathAllowed(target: string, allowedRoots: Set<string>): boolean {
  return isExistingPathWithinRoots(target, allowedRoots);
}

export async function cwdAccessRefusal(cwd: string | null | undefined): Promise<Response | undefined> {
  if (!cwd) return Response.json({ error: "cwd required" }, { status: 400 });
  if (!isExistingFilePathAllowed(cwd, await getAllowedFileRoots()))
    return Response.json({ error: "Access denied" }, { status: 403 });
  return undefined;
}
