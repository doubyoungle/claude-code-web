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

const { extractAtQuery, buildClaudeMention } = await jiti.import("../../lib/file-fuzzy.ts");

test("POSIX quoted mentions round-trip embedded quotes and literal backslashes", () => {
  const file = 'a "quoted"\\end';
  const input = 'see @' + JSON.stringify(file).slice(0, -1);
  assert.deepEqual(extractAtQuery(input, false), { start: 4, query: file, quoted: true });
  assert.equal(extractAtQuery(input + '"', false), null);
  assert.equal(buildClaudeMention(file, { windows: false }).text, '@' + JSON.stringify(file) + " ");
  const dir = buildClaudeMention(file, { windows: false, folder: true });
  assert.equal(extractAtQuery(dir.text.slice(0, dir.cursorOffset), false).query, file + "/");
  assert.equal(buildClaudeMention("tail\\", { windows: false }).text, "@tail\\ ");
  assert.equal(buildClaudeMention("tail\\", { windows: false, folder: true }).text, "@tail\\/");
});

test("Windows mentions preserve single backslashes and one-shot folders close", () => {
  const folder = "C:\\my folder\\";
  const quoted = '@"' + folder + '"';
  assert.equal(extractAtQuery(quoted, true), null);
  assert.equal(extractAtQuery(quoted.slice(0, -1), true).query, folder);
  assert.deepEqual(buildClaudeMention(folder, { windows: true }), { text: quoted, cursorOffset: quoted.length - 1 });
  assert.deepEqual(buildClaudeMention(folder, { windows: true, close: true }), {
    text: quoted + " ", cursorOffset: quoted.length + 1,
  });
});
