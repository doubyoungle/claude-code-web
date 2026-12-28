import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { shortenPath, displayPathWithin } = await jiti.import("../../lib/display-path.ts");
const { projectNameOf } = await jiti.import("../../lib/session-tree.ts");

test("shortenPath folds Windows home paths while preserving POSIX behavior", () => {
  assert.equal(shortenPath("/Users/Alice/repo/src/a.ts"), "~/repo/src/a.ts");
  assert.equal(shortenPath("/home/alice/repo"), "~/repo");
  assert.equal(shortenPath("C:\\Users\\Alice\\repo\\src\\a.ts"), "~\\repo\\src\\a.ts");
  assert.equal(shortenPath("c:/users/alice/repo/src/a.ts"), "~/repo/src/a.ts");
  assert.equal(shortenPath("D:\\work\\repo\\src\\a.ts"), "D:\\work\\repo\\src\\a.ts");
  assert.equal(shortenPath("/opt/work/repo"), "/opt/work/repo");
});

test("displayPathWithin handles Windows separators, drive case and folder boundaries", () => {
  assert.equal(displayPathWithin("/repo/src/a.ts", "/repo"), "./src/a.ts");
  assert.equal(displayPathWithin("/repo-other/a.ts", "/repo"), "/repo-other/a.ts");
  assert.equal(displayPathWithin("C:/Repo/src/A.ts", "C:\\Repo"), "./src/A.ts");
  assert.equal(displayPathWithin("c:\\repo\\src\\a.ts", "C:\\Repo\\"), "./src\\a.ts");
  assert.equal(displayPathWithin("C:\\Repo-other\\a.ts", "C:\\Repo"), "C:\\Repo-other\\a.ts");
  assert.equal(displayPathWithin("C:\\Repo", "C:\\Repo"), "./");
});

test("projectNameOf returns the basename for Windows and POSIX project roots", () => {
  assert.equal(projectNameOf("C:\\Users\\Alice\\work\\my-project"), "my-project");
  assert.equal(projectNameOf("C:/Users/Alice/work/my-project/"), "my-project");
  assert.equal(projectNameOf("/Users/alice/work/my-project"), "my-project");
  assert.equal(projectNameOf("\\\\server\\share\\project"), "project");
});

test("POSIX project names retain literal backslashes including at the end", () => {
  assert.equal(projectNameOf("/tmp/a\\b"), "a\\b");
  assert.equal(projectNameOf("/tmp/a\\/"), "a\\");
  assert.equal(projectNameOf("/"), "/");
  assert.equal(projectNameOf("C:\\"), "C:");
  assert.equal(displayPathWithin("/tmp/a\\b/note", "/tmp/a\\b"), "./note");
  assert.equal(displayPathWithin("/tmp/a\\/note", "/tmp/a\\"), "./note");
});
