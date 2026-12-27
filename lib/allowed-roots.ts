import { isWindowsAbsolutePath, toSlashPath } from "./paths";

// In-memory project roots explicitly approved by the local user. Stored on
// globalThis so Next.js hot reload keeps them until the server restarts.
declare global {
  var __claudeWebAllowedRootsCache: { roots: Set<string>; expiresAt: number } | undefined;
  var __claudeWebAdditionalAllowedRoots: Set<string> | undefined;
}

/**
 * Allowed roots are internal bookkeeping keys that are never displayed, so they
 * are stored slash-normalized for consistent Set membership. Correctness does
 * not depend on it — isPathWithinRoots() re-normalizes whatever it is given.
 */
export function normalizeSlashes(filePath: string): string {
  return process.platform === "win32" || isWindowsAbsolutePath(filePath) ? toSlashPath(filePath) : filePath;
}

export function getAdditionalAllowedRoots(): Set<string> {
  if (!globalThis.__claudeWebAdditionalAllowedRoots) {
    globalThis.__claudeWebAdditionalAllowedRoots = new Set();
  }
  return globalThis.__claudeWebAdditionalAllowedRoots;
}

export function allowFileRoot(root: string): void {
  if (!root) return;
  const normalizedRoot = normalizeSlashes(root);
  getAdditionalAllowedRoots().add(normalizedRoot);
  globalThis.__claudeWebAllowedRootsCache?.roots.add(normalizedRoot);
}
