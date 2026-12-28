import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const paths = await jiti.import("../../lib/file-paths.ts");
const tabs = await jiti.import("../../components/file-tab-state.ts");

test("Windows file path keys fold case while POSIX paths keep it", () => {
  assert.equal(
    paths.getRelativeFilePath("C:\\Repo\\Src\\App.tsx", "c:/repo"),
    "Src/App.tsx",
  );
  assert.equal(
    paths.getRelativeFilePath("/Repo/src/app.tsx", "/repo"),
    "/Repo/src/app.tsx",
  );
  assert.equal(paths.filePathKey("C:\\Repo\\APP.tsx"), paths.filePathKey("c:/repo/app.tsx"));
  assert.notEqual(paths.filePathKey("/Repo/APP.tsx"), paths.filePathKey("/repo/app.tsx"));
  assert.equal(paths.isFilePathWithin("C:\\Repo\\Sub\\a.ts", "c:/repo"), true);
  assert.equal(paths.isFilePathWithin("C:\\Repo-other\\a.ts", "c:/repo"), false);
});

test("Windows file tabs treat casing and separators as one file", () => {
  const pathA = "C:/Repo/src/App.tsx";
  const pathB = "c:/repo/src/app.tsx";
  const idA = tabs.fileTabId(pathA);
  assert.equal(idA, tabs.fileTabId(pathB));
  let list = tabs.openFileTab([], { tabId: idA, filePath: pathA, fileName: "App.tsx" });
  list = tabs.openFileTab(list, { tabId: tabs.fileTabId(pathB), filePath: pathB, fileName: "App.tsx" });
  assert.equal(list.length, 1);

  const moved = tabs.retargetFileTabs(list, "C:\\REPO\\src\\App.tsx", "C:\\Repo\\src\\APP.tsx");
  assert.equal(moved.length, 1);
  assert.equal(moved[0].filePath, "C:/Repo/src/APP.tsx");
  assert.equal(moved[0].id, tabs.fileTabId("C:/Repo/src/APP.tsx"));
  assert.equal(
    tabs.movedFilePath("C:\\Repo\\src\\App.tsx", "C:\\Repo\\src", "C:\\Repo\\SRC"),
    "C:/Repo/SRC/App.tsx",
  );
  assert.equal(tabs.movedFilePath("/Repo/src/App.tsx", "/repo/src", "/new"), null);
  assert.deepEqual(tabs.dropDeletedFileTabs([{ id: idA, filePath: pathA }], "c:/repo/src/app.tsx"), []);
});

test("Windows drive roots retain their case-insensitive key after trimming the separator", () => {
  for (const cwd of ["C:/", "C:\\", "c:/"]) {
    assert.equal(paths.getRelativeFilePath("C:/Folder/Test.txt", cwd), "Folder/Test.txt");
    assert.equal(paths.getRelativeFilePath("D:/Folder/Test.txt", cwd), "D:/Folder/Test.txt");
  }
});
