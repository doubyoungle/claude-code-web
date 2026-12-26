import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

test("process cwd is not authorized until the UI explicitly validates a project root", async () => {
  const previousRoots = globalThis.__claudeWebAllowedRootsCache;
  const previousAdditional = globalThis.__claudeWebAdditionalAllowedRoots;
  delete globalThis.__claudeWebAllowedRootsCache;
  delete globalThis.__claudeWebAdditionalAllowedRoots;
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const { getAllowedFileRoots, isFilePathAllowed } = await jiti.import("../../../lib/file-access.ts");
  try {
    const roots = await getAllowedFileRoots();
    assert.equal(isFilePathAllowed(process.cwd(), roots), false);
  } finally {
    globalThis.__claudeWebAllowedRootsCache = previousRoots;
    globalThis.__claudeWebAdditionalAllowedRoots = previousAdditional;
  }
});
