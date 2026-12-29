import { lstatSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join } from "node:path";

const windowsExtensions = new Set([".COM", ".EXE", ".BAT", ".CMD"]);
const defaultPathExt = ".COM;.EXE;.BAT;.CMD";

/** Environment names are case insensitive on Windows, including in plain env objects. */
export function windowsEnvironmentValue(env, name) {
  return env[name] ?? Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1];
}

export function isWindowsExecutableExtension(executable) {
  return windowsExtensions.has(extname(executable).toUpperCase());
}

// Process-level options only: never take an executable or credential path from HTTP.
export function claudeDir() {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  if (!isAbsolute(dir)) throw Error("CLAUDE_CONFIG_DIR 必须为绝对路径");
  return dir;
}
export function resolveWindowsExecutable(command, env = process.env) {
  const pathExt = windowsEnvironmentValue(env, "PATHEXT") || defaultPathExt;
  const extensions = pathExt.split(";").map((ext) => ext.trim()).filter((ext) =>
    windowsExtensions.has(ext.toUpperCase()),
  );
  const hasExtension = extname(command) !== "";
  if (hasExtension && !isWindowsExecutableExtension(command)) return "";
  const pathValue = windowsEnvironmentValue(env, "PATH") ?? "";
  for (const rawDir of pathValue.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(dir)) continue;
    for (const candidate of hasExtension ? [join(dir, command)] : extensions.map((ext) => join(dir, command + ext))) {
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // Store app execution aliases reject stat with EACCES but lstat sees the link.
        try {
          if (lstatSync(candidate).isSymbolicLink()) return candidate;
        } catch {
          // Try the next extension or PATH entry.
        }
      }
    }
  }
  return "";
}
export function claudeExecutable() {
  const configured = process.env.CLAUDE_WEB_CLI?.trim();
  const path =
    configured ||
    (process.platform === "win32"
      ? resolveWindowsExecutable("claude")
      : execFileSync("which", ["claude"], { encoding: "utf8", timeout: 3000 }).trim());
  if (!isAbsolute(path)) throw Error("Claude CLI 路径必须是绝对路径");
  if (process.platform === "win32" && !isWindowsExecutableExtension(path)) {
    throw Error("Windows Claude CLI 必须为 .exe、.com、.cmd 或 .bat");
  }
  return path;
}
export function authStrategy() {
  const mode = process.env.CLAUDE_WEB_AUTH || "gateway";
  if (!["gateway", "native", "apiKey"].includes(mode)) throw Error("认证策略无效");
  return mode;
}
export function readSettingsJson() {
  const value = JSON.parse(readFileSync(join(claudeDir(), "settings.json"), "utf8").replace(/^\uFEFF/, ""));
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value.env !== undefined && (!value.env || typeof value.env !== "object" || Array.isArray(value.env)))
  )
    throw Error("Claude 用户设置或 env 必须是 JSON 对象");
  return value;
}

// Resource operations may initialize a missing configuration without requiring model credentials.
export function claudeEnvironment({ requireCredentials = true } = {}) {
  const mode = authStrategy();
  const env = { ...process.env };
  if (mode === "native") return env;
  let settings;
  try {
    settings = readSettingsJson();
  } catch (error) {
    if (requireCredentials || error.code !== "ENOENT") throw error;
    settings = {};
  }
  if (
    requireCredentials &&
    mode === "gateway" &&
    (!settings.env?.ANTHROPIC_AUTH_TOKEN || !settings.env?.ANTHROPIC_BASE_URL)
  )
    throw Error("用户配置缺少网关或认证信息");
  if (
    requireCredentials &&
    mode === "apiKey" &&
    (!settings.env?.ANTHROPIC_API_KEY || settings.env.ANTHROPIC_AUTH_TOKEN)
  )
    throw Error("请检查 API Key 配置及冲突");
  for (const key of Object.keys(env)) {
    if (
      key !== "CLAUDE_CONFIG_DIR" &&
      (key.startsWith("ANTHROPIC_") ||
        Object.hasOwn(settings.env ?? {}, key) ||
        key === "CLAUDE_CODE_OAUTH_TOKEN" ||
        /^CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)$/.test(key) ||
        key === "AWS_BEARER_TOKEN_BEDROCK")
    )
      delete env[key];
  }
  return env;
}
