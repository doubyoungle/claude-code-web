import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

// Process-level options only: never take an executable or credential path from HTTP.
export function claudeDir() {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  if (!isAbsolute(dir)) throw Error("CLAUDE_CONFIG_DIR 必须为绝对路径");
  return dir;
}
export function claudeExecutable() {
  const path =
    process.env.CLAUDE_WEB_CLI ||
    execFileSync("which", ["claude"], { encoding: "utf8", timeout: 3000 }).trim();
  if (!isAbsolute(path)) throw Error("Claude CLI 路径必须是绝对路径");
  return path;
}
export function authStrategy() {
  const mode = process.env.CLAUDE_WEB_AUTH || "gateway";
  if (!["gateway", "native", "apiKey"].includes(mode)) throw Error("认证策略无效");
  return mode;
}
export function claudeEnvironment() {
  const mode = authStrategy();
  const env = { ...process.env };
  if (mode === "native") return env;
  const settings = JSON.parse(readFileSync(join(claudeDir(), "settings.json"), "utf8"));
  if (mode === "gateway" && (!settings.env?.ANTHROPIC_AUTH_TOKEN || !settings.env?.ANTHROPIC_BASE_URL))
    throw Error("用户配置缺少网关或认证信息");
  if (mode === "apiKey" && (!settings.env?.ANTHROPIC_API_KEY || settings.env.ANTHROPIC_AUTH_TOKEN))
    throw Error("请检查 API Key 配置及冲突");
  for (const key of Object.keys(env)) {
    if (
      key !== "CLAUDE_CONFIG_DIR" &&
      (key.startsWith("ANTHROPIC_") || Object.hasOwn(settings.env, key) || key === "CLAUDE_CODE_OAUTH_TOKEN")
    )
      delete env[key];
  }
  return env;
}
