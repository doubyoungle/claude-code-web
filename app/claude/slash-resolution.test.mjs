import assert from "node:assert/strict";
import test from "node:test";
import { failedCatalog, resolveSlashPrompt } from "../../lib/composer-slash-commands.ts";

const empty = { cwd: "/one", commands: [], expires: Date.now() + 60000, error: false };
const catalog = {
  ...empty,
  commands: [
    { name: "reset", source: "custom" },
    { name: "skill:review", source: "skill" },
    { name: "auto-compact", source: "custom" },
  ],
};

test("reset only maps to clear after successful discovery with no exact command", () => {
  assert.equal(resolveSlashPrompt("/reset"), null);
  assert.equal(resolveSlashPrompt("/reset", empty), "/clear");
  assert.equal(resolveSlashPrompt("/reset", { ...empty, expires: 0 }), null);
  assert.equal(resolveSlashPrompt("/reset", failedCatalog(empty.cwd, empty)), null);
  assert.equal(resolveSlashPrompt("/reset", catalog), "/reset");
  assert.equal(
    resolveSlashPrompt("/reset", { ...empty, commands: [{ name: "skill:reset", source: "skill" }] }),
    "/skill:reset",
  );
});

test("failed refresh retains only same-project entries, exact names win over bare skill matches", () => {
  const stale = failedCatalog("/one", catalog);
  assert.deepEqual(stale.commands, catalog.commands);
  assert.deepEqual(failedCatalog("/two", stale).commands, []);
  assert.equal(resolveSlashPrompt("/review  x\ny", stale), "/skill:review  x\ny");
  assert.equal(resolveSlashPrompt("/auto-compact 60k", stale), "/auto-compact 60k");
  assert.equal(resolveSlashPrompt("/reset args", stale), "/reset args");
  assert.equal(
    resolveSlashPrompt("/review", {
      ...catalog,
      commands: [...catalog.commands, { name: "review", source: "custom" }],
    }),
    "/review",
  );
});
