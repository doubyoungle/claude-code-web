import assert from "node:assert/strict";
import test from "node:test";
import { foldSearchText, searchHighlightRanges, searchTerms } from "../../lib/search-text.ts";

test("search folds ASCII I independently of locale and preserves original Unicode highlight offsets", () => {
  assert.equal(foldSearchText("INDEX"), "index");
  assert.deepEqual(searchTerms(" INDEX İ  INDEX "), ["index", "i\u0307"]);
  const text = "İ INDEX ı";
  const ranges = searchHighlightRanges(text, "i index");
  assert.deepEqual(ranges.map(([start, end]) => text.slice(start, end)), ["İ", "INDEX"]);
  assert.deepEqual(searchHighlightRanges(text, "ı"), [[8, 9]]);
});
