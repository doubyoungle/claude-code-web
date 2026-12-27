// Claude Code accepts /autocompact. Other aliases come from the CLI itself
// and must pass through unchanged (a project's exact command takes priority).
/** @param {string} prompt */
export function normalizeCommandAlias(prompt) {
  return prompt.replace(/^\/auto-compact(?=\s|$)/, "/autocompact");
}
