import { validMode } from "@/app/claude/permission-mode";
import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import { redactClaudeSettings, SECRET_MASK } from "@/lib/claude-settings";
import { readSettingsJson, authStrategy } from "../../../lib/claude-env.mjs";
import { effortLevels } from "../../../app/claude/permission-mode";

const efforts = effortLevels;
export function isEffort(value: unknown): value is EffortLevel {
  return efforts.some((e) => e === value);
}
export function isModel(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= 200 && /^[a-zA-Z0-9][a-zA-Z0-9._:/@+[\]-]*$/.test(value)
  );
}
// Match the runtime catalog's redaction without changing CLI model validation.
function visibleModel(value: unknown): value is string {
  return isModel(value) && redactClaudeSettings({ model: value }).settings.model !== SECRET_MASK;
}
export function modelSettings() {
  // Only return whitelisted model fields, never serialize settings.env.
  let settings;
  try {
    settings = readSettingsJson();
  } catch {
    settings = {};
  }
  const env = settings.env ?? {};
  const model = settings.model || env.ANTHROPIC_MODEL;
  const effort = settings.effortLevel || env.CLAUDE_CODE_EFFORT_LEVEL;
  const models = [
    model,
    env.ANTHROPIC_MODEL,
    env.ANTHROPIC_DEFAULT_OPUS_MODEL,
    env.ANTHROPIC_DEFAULT_SONNET_MODEL,
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    env.ANTHROPIC_DEFAULT_FABLE_MODEL,
    "sonnet",
    "opus",
    "haiku",
  ];
  return {
    auth: authStrategy(),
    models: [...new Set(models.filter(visibleModel))],
    defaultPermission:
      validMode(settings.permissions?.defaultMode) && settings.permissions.defaultMode !== "bypassPermissions"
        ? "inherit"
        : "strict",
    defaultModel: visibleModel(model) ? model : "",
    defaultEffort: isEffort(effort) ? effort : "",
  };
}

type Usage = { used: number; model?: string; total?: number };
// The most recent model input includes the prior turns. Do not add up
// successive requests, which would count the same context multiple times.
export function messageUsage(message: unknown): Usage | undefined {
  const { usage, model } = message as { usage?: Record<string, number>; model?: string };
  if (!usage || model === "<synthetic>") return;
  const used = [
    "input_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "output_tokens",
  ].reduce((sum, k) => sum + (Number.isFinite(usage[k]) ? usage[k] : 0), 0);
  if (used > 0) return { used, model };
}
