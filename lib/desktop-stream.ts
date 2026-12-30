// Next waits for in-flight production responses on SIGTERM. The macOS menu
// app can stop while browser tabs still hold watches open indefinitely.
const host = globalThis as typeof globalThis & { __claudeWebDesktopStop?: AbortSignal };

export function desktopStreamSignal(client: AbortSignal): AbortSignal {
  if (process.platform !== "darwin" || process.env.CLAUDE_WEB_DESKTOP !== "1") return client;
  if (!host.__claudeWebDesktopStop) {
    // Route handlers can be bundled separately. Install one pair per server.
    const stop = new AbortController();
    host.__claudeWebDesktopStop = stop.signal;
    process.once("SIGTERM", () => stop.abort());
    process.once("SIGINT", () => stop.abort());
  }
  return AbortSignal.any([client, host.__claudeWebDesktopStop]);
}
