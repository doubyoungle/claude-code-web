import { chromium } from "playwright";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function launchBrowser() {
  return chromium.launch({ channel: process.env.CLAUDE_TEST_CHROMIUM === "1" ? undefined : "chrome" });
}

export function fixturePath(...parts) {
  return join(tmpdir(), ...parts);
}

// A closed response makes the client re-sync its history on a timer. Keep the
// stream open until the page unsubscribes, just like a quiet local Claude CLI.
export function installTaskWatch(page, { manualReady = false } = {}) {
  return page.addInitScript((manualReady) => {
    const original = window.fetch;
    window.fetch = async (input, options = {}) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname !== "/api/claude/watch") return original(input, options);
      return new Response(new ReadableStream({
        start(controller) {
          window.sendTaskEvent = (event) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
          window.disconnectTaskWatch = () => controller.error(new Error("fixture connection closed"));
          if (!manualReady) window.sendTaskEvent({ ready: true, tasks: [] });
          options.signal?.addEventListener("abort", () => {
            if (controller.desiredSize !== null) controller.close();
          });
        },
      }));
    };
  }, manualReady);
}
