import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { normalizeMarkdownFileLink } = await jiti.import("../../lib/markdown.ts");
const { resolveLocalFileLink } = await jiti.import("../../lib/file-links.ts");

test("Windows backslash, percent-encoded and UNC Markdown destinations become file URLs", () => {
  const resolve = (href) => {
    const normalized = normalizeMarkdownFileLink(href);
    assert.ok(normalized, href);
    return resolveLocalFileLink(normalized);
  };
  assert.deepEqual(resolve("C:\\Users\\me\\file.ts"), { path: "C:/Users/me/file.ts", target: undefined });
  assert.deepEqual(resolve("C:\\Users\\me\\My File.ts"), { path: "C:/Users/me/My File.ts", target: undefined });
  assert.deepEqual(resolve("C:\\Users\\me\\file.ts:42"), {
    path: "C:/Users/me/file.ts",
    target: { page: undefined, lines: { start: 42, end: 42 } },
  });
  assert.deepEqual(resolve("C:%5CUsers%5Cme%5Ca.png"), { path: "C:/Users/me/a.png", target: undefined });
  assert.equal(normalizeMarkdownFileLink("C:\\Users\\me\\a.png"), "file:///C:/Users/me/a.png");
  assert.equal(resolve("\\\\server\\share\\dir\\file.ts")?.path, "//server/share/dir/file.ts");
  assert.equal(normalizeMarkdownFileLink("https://example.com/a"), null);
  assert.equal(normalizeMarkdownFileLink("./relative.ts"), null);
});

test("Windows drive and UNC file URLs still resolve to local paths", () => {
  assert.equal(normalizeMarkdownFileLink("/C:/Users/me/file.ts"), "file:///C:/Users/me/file.ts");
  assert.equal(resolveLocalFileLink("file:///C:/Users/me/My%20File.ts")?.path, "C:/Users/me/My File.ts");
  assert.equal(resolveLocalFileLink("file://server/share/a.ts")?.path, "//server/share/a.ts");
});
