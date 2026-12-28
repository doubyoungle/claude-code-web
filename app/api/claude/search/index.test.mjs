import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const { makeFilter, mayMatch } = await createJiti(import.meta.url).import("../../../../lib/claude-index.ts");
test("index retains substring matches across scripts and filters absent terms", () => {
  const text = "Alpha 猫 项目说明, ΔÉ😀";
  const bits = makeFilter([{ text }]);
  for (const term of ["alpha", "猫", "说明", "项目说", "ΔÉ😀", "😀"])
    assert.ok(mayMatch(bits, [term]));
  assert.equal(mayMatch(bits, ["absent"]), false);
});
