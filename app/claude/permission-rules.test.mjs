import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { parsePermissionRuleLines, permissionTextFor, permissionRuleLines } = await jiti.import(
  "../../lib/permission-rules.ts",
);

test("permission rule text keeps lines while typing and saves trimmed non-empty rules", () => {
  assert.deepEqual(parsePermissionRuleLines("Read\n"), ["Read"]);
  assert.deepEqual(parsePermissionRuleLines("Read\n\n  Write  \r\nBash(ls:*)"), [
    "Read",
    "Write",
    "Bash(ls:*)",
  ]);
  assert.deepEqual(parsePermissionRuleLines("ReadWrite"), ["ReadWrite"]);
  assert.equal(permissionTextFor(["Read", "Write"]), "Read\nWrite");
  assert.equal(permissionTextFor(["Read", 2, null]), "Read");
  assert.deepEqual(permissionRuleLines("not-an-array"), []);
});
