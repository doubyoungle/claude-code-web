import { chromium } from "playwright";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function launchBrowser() {
  return chromium.launch({ channel: process.env.CLAUDE_TEST_CHROMIUM === "1" ? undefined : "chrome" });
}

export function fixturePath(...parts) {
  return join(tmpdir(), ...parts);
}
