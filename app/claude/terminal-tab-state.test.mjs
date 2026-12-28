import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const tabs = await jiti.import("../../components/terminal-tab-state.ts");

test("terminal state keys normalize Windows path casing and separators", () => {
  assert.equal(tabs.terminalStorageKey("C:\\Repo\\App"), tabs.terminalStorageKey("c:/repo/app"));
  assert.equal(tabs.terminalCwdKey("C:\\Repo\\App"), tabs.terminalCwdKey("c:/repo/APP"));
  assert.notEqual(tabs.terminalStorageKey("/Repo/App"), tabs.terminalStorageKey("/repo/app"));
  const existing = [
    { id: "a".repeat(32), cwd: "C:\\Repo\\App", n: 1 },
    { id: "b".repeat(32), cwd: "c:/repo/app", n: 2 },
  ];
  assert.equal(tabs.nextTerminalNumber(existing, "C:\\REPO\\APP"), 3);
  assert.equal(tabs.nextTerminalNumber(existing, "C:\\Repo\\Other"), 1);
  assert.equal(tabs.newTerminalTab("C:\\Repo\\App", 2).cwd, "C:/Repo/App");
});

test("restored terminal tabs normalize saved cwd spellings", () => {
  const id = "c".repeat(32);
  const restored = tabs.restoreTerminalTabs(
    JSON.stringify({ tabs: [{ id, cwd: "C:\\Repo\\App", n: 1 }], activeId: id, open: true }),
  );
  assert.equal(restored.tabs[0].cwd, "C:/Repo/App");
  assert.equal(restored.tabs[0].restored, true);
});

test("restored tabs restore on first mount and recreate after reconnect", () => {
  assert.equal(tabs.terminalStartMode(true, 0), "restore");
  assert.equal(tabs.terminalStartMode(true, 1), "create");
  assert.equal(tabs.terminalStartMode(true, 2), "create");
  assert.equal(tabs.terminalStartMode(false, 0), "create");
  assert.equal(tabs.terminalStartMode(undefined, 0), "create");
});
