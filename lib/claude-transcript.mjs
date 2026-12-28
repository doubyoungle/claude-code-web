import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { claudeDir } from "./claude-env.mjs";

const MAX_PROJECT_DIR_NAME = 200;
const OVERRIDE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RESERVED_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

export function javaStringHash(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0;
  return hash;
}

/**
 * The CLI's projects/<dir> key: resolved real path, NFC on macOS, then sanitized;
 * names over 200 chars are truncated with the Java-style string hash suffix.
 */
export function claudeProjectDirName(cwd, env = process.env, platform = process.platform) {
  let normalized = resolve(cwd ?? ".");
  try {
    normalized = realpathSync.native(normalized);
  } catch {
    // A missing cwd still maps by its resolved spelling.
  }
  if (platform === "darwin") normalized = normalized.normalize("NFC");
  const override = env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CODE_PROJECT_DIR_NAME : undefined;
  if (override && OVERRIDE_RE.test(override) && !RESERVED_RE.test(override)) return override;
  const sanitized = normalized.replace(/[^a-zA-Z0-9]/g, "-");
  if (sanitized.length <= MAX_PROJECT_DIR_NAME) return sanitized;
  return `${sanitized.slice(0, MAX_PROJECT_DIR_NAME)}-${Math.abs(javaStringHash(normalized)).toString(36)}`;
}

export async function canonicalClaudeDir(dir = claudeDir()) {
  return realpath(dir).catch(() => dir);
}

export async function claudeProjectDir(cwd, configDir = claudeDir()) {
  return join(await canonicalClaudeDir(configDir), "projects", claudeProjectDirName(cwd));
}
