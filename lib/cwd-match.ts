import { realpath } from "node:fs/promises";
import { samePath } from "./paths";

/** Resolve symlinks/junctions and Windows 8.3 or case differences; fall back to the input when missing. */
export async function canonicalizePath(value: string): Promise<string> {
  try {
    return await realpath(value);
  } catch {
    return value;
  }
}

/** Whether two project path spellings refer to the same directory. */
export async function sameCwd(a: unknown, b: unknown): Promise<boolean> {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  if (samePath(a, b)) return true;
  const [left, right] = await Promise.all([canonicalizePath(a), canonicalizePath(b)]);
  return samePath(left, right);
}
