import { realpathSync } from "node:fs";

/** Capture the directory a Windows shell opens through a junction or short path. */
export function windowsTerminalCwd(cwd: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    return realpathSync.native(cwd);
  } catch {
    return undefined;
  }
}
