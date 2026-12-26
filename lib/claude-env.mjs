import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Keep credentials in the CLI's own settings loader, out of the browser.
// Remove stale overrides inherited from the desktop launcher or terminal.
export function claudeEnvironment() {
  const settings = JSON.parse(readFileSync(join(homedir(), ".claude/settings.json"), "utf8"));
  if (!settings.env?.ANTHROPIC_AUTH_TOKEN || !settings.env?.ANTHROPIC_BASE_URL) {
    throw new Error("用户配置缺少网关或认证信息");
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith("ANTHROPIC_") ||
      Object.hasOwn(settings.env, key) ||
      key === "CLAUDE_CODE_OAUTH_TOKEN" ||
      key === "CLAUDE_CONFIG_DIR"
    ) {
      delete env[key];
    }
  }
  return env;
}
