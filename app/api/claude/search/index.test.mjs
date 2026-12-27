import { test } from "node:test";
import assert from "node:assert/strict";
import { makeFilter, mayMatch } from "../../../../lib/claude-index.ts";
test("index retains substring matches across scripts and filters absent terms", () => {
  const text = "Alpha 猫 项目说明, ΔÉ😀";
  const bits = makeFilter([{ text }]);
  for (const term of ["alpha", "猫", "说明", "项目说", "ΔÉ😀", "😀"])
    assert.ok(mayMatch(bits, [term.toLocaleLowerCase()]));
  assert.equal(mayMatch(bits, ["absent"]), false);
});
