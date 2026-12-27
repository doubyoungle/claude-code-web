import assert from "node:assert/strict";
import test from "node:test";
import { turnFields, resolveTools } from "./permission-mode.ts";
test("bypass is scoped to a confirmed session and cannot cross into a replay", () => {
  const scope = { id: "one", cwd: "/tmp/one" };
  const build = (trusted, target) =>
    JSON.parse(JSON.stringify(turnFields(trusted, "", "", "bypassPermissions", "native", target)));
  assert.deepEqual(build(true, scope).confirmBypass, scope);
  assert.deepEqual(build(true, null), { trusted: true, toolPreset: "native" });
  assert.deepEqual(build(false, scope), { trusted: false });
});
test("replays preserve model, effort, inherited permissions and selected tools", () => {
  assert.deepEqual(turnFields(true, "opus", "high", "inherit", ["Grep"], null), {
    trusted: true,
    model: "opus",
    effort: "high",
    permissionMode: "inherit",
    toolPreset: ["Grep"],
  });
});
test("tool presets respect trust and plan mode before user overrides", () => {
  assert.deepEqual(resolveTools("native", false, false), []);
  assert.deepEqual(resolveTools("native", true, true), resolveTools("readonly", true, false));
  assert.equal(resolveTools(["unknown"], true, false), null);
  assert.deepEqual(resolveTools(["Read", "Read"], true, false), ["Read"]);
  assert.deepEqual(resolveTools("native", true, false), { type: "preset", preset: "claude_code" });
});
