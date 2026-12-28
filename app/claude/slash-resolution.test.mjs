import assert from "node:assert/strict";
import test from "node:test";
import { failedCatalog, resolveSlashPrompt, slashSubmissionState, canSendDirectCliCommand } from "../../lib/composer-slash-commands.ts";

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

test("argument-bearing slash prompts wait for current discovery and retain their text", () => {
  assert.equal(slashSubmissionState("/review  x\ny", undefined), "loading");
  assert.equal(slashSubmissionState("/review x", { ...catalog, expires: 0 }), "loading");
  assert.equal(slashSubmissionState("/review x", catalog), "ready");
  assert.equal(slashSubmissionState("/review x", failedCatalog("/one", catalog)), "failed");
  assert.equal(slashSubmissionState("Ordinary text", undefined), "ready");
  assert.equal(slashSubmissionState("/tmp/workspace/file.txt", undefined), "ready");
});

test("explicit fallback admits only eligible CLI commands", () => {
  assert.equal(canSendDirectCliCommand("/external:skill  keep spacing\n"), true);
  for (const prompt of ["/reset x", "/COMPACT", "/rewind x", "/clear", "/exit", "/auto-compact 30k", "/tasks", "text"]) {
    assert.equal(canSendDirectCliCommand(prompt), false, prompt);
  }
});
