export const PERMISSION_LIST_KEYS = ["allow", "deny", "ask", "additionalDirectories"] as const;

export function permissionRuleLines(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function parsePermissionRuleLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function permissionTextFor(value: unknown): string {
  return permissionRuleLines(value).join("\n");
}
