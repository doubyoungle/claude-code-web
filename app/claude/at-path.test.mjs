import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { isOutsideCwdPathQuery, lastPathSeparator, splitAtPath } = await jiti.import("../../lib/at-path.ts");
const { parseAtPath } = await jiti.import("../../lib/path-listing.ts");
const { runtimeHome } = await jiti.import("../../lib/runtime-home.ts");

test("@ parsing keeps POSIX literal backslashes unless the cwd is Windows", () => {
  assert.equal(isOutsideCwdPathQuery("..\\x"), false);
  assert.equal(splitAtPath("..\\x"), null);
  assert.equal(lastPathSeparator("a\\b"), -1);
  assert.equal(isOutsideCwdPathQuery("~/dev"), true);
  assert.deepEqual(splitAtPath("~/dev/x"), { displayBase: "~/dev/", namePrefix: "x" });
});

test("@ parsing recognizes Windows home, dot and backslash relative paths", {
  skip: process.platform !== "win32",
}, () => {
  assert.equal(isOutsideCwdPathQuery("~\\dev", true), true);
  assert.equal(isOutsideCwdPathQuery(".\\src", true), true);
  assert.equal(isOutsideCwdPathQuery("..\\other", true), true);
  assert.deepEqual(splitAtPath("..\\other", true), { displayBase: "..\\", namePrefix: "other" });
  assert.deepEqual(splitAtPath("~\\dev\\x", true), { displayBase: "~\\dev\\", namePrefix: "x" });
  assert.equal(lastPathSeparator("~\\dev\\x", true), 5);

  const cwd = "C:\\Repo";
  const home = parseAtPath(cwd, "~\\dev\\x");
  assert.equal(home.displayBase, "~\\dev\\");
  assert.equal(home.directory, path.resolve(runtimeHome(), "dev"));
  const local = parseAtPath(cwd, ".\\src\\x");
  assert.equal(local.directory, path.resolve(cwd, ".\\src"));
  const parent = parseAtPath(cwd, "..\\other\\");
  assert.equal(parent.directory, path.resolve(cwd, "..\\other"));
  const forward = parseAtPath(cwd, "src/");
  assert.equal(forward.directory, path.resolve(cwd, "src"));
});
