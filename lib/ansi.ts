const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

/** Remove terminal escape sequences (including OSC/CSI) before rendering tool output as text. */
export function stripAnsi(text: string): string {
  if (!text.includes("\x1B")) return text;
  return text.replace(ANSI_ESCAPE_RE, "");
}
