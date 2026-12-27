import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const drafts = await jiti.import("../../lib/file-drafts.ts");
const { movedFilePath } = await jiti.import("../../components/file-tab-state.ts");
test("folder moves and deletes apply to drafts and their active save revisions only", () => {
  const begin = (file) => drafts.startFileDraft(file, { text: "a", base: "1", returnMode: "source" });
  begin("/x/site/page");
  begin("/x/site2/page");
  drafts.setFileDraftText("/x/site/page", "new");
  const revision = drafts.getFileDraft("/x/site/page").revision;
  drafts.moveFileDrafts((file) => movedFilePath(file, "/x/site", "/x/moved"));
  assert.equal(drafts.findFileDraft(revision).filePath, "/x/moved/page");
  assert.equal(drafts.getFileDraft("/x/moved/page").text, "new");
  assert.equal(drafts.getFileDraft("/x/site/page"), undefined);
  const matches = (file) => movedFilePath(file, "/x/moved", "/x/moved") !== null;
  assert.equal(drafts.hasDirtyFileDraftMatching(matches), true);
  drafts.prepareDraftDeletion(matches)();
  assert.equal(drafts.findFileDraft(revision), undefined);
  assert.ok(drafts.getFileDraft("/x/site2/page"));
  drafts.endFileDraft("/x/site2/page");
});

const { retargetFileTabs, dropDeletedFileTabs } = await jiti.import("../../components/file-tab-state.ts");
// Remount the recovery list and editors after all original tabs have closed.
function reopened(cwd) {
  function Recovery() {
    return drafts.useRecoveryPaths(cwd).map((path) => createElement(Editor, { key: path, path }));
  }
  function Editor({ path }) {
    return createElement("textarea", { defaultValue: drafts.getFileDraft(path).text });
  }
  return renderToStaticMarkup(createElement(Recovery));
}
function edit(path, text) {
  drafts.startFileDraft(path, { text: "original", base: "1", returnMode: "source" });
  drafts.setFileDraftText(path, text);
  return drafts.getFileDraft(path).revision;
}
test("POSIX literal backslashes survive folder operations; Git and tree Windows keys agree", () => {
  assert.equal(movedFilePath("/x/site\\page", "/x/site", "/x/new"), null);
  assert.equal(movedFilePath("/x/site2/page", "/x/site", "/x/new"), null);
  const tab = { filePath: "/x/site\\page", id: "file:/x/site\\page" };
  assert.deepEqual(dropDeletedFileTabs([tab], "/x/site"), [tab]);
  assert.equal(retargetFileTabs([tab], "/x", "/y")[0].label, "site\\page");
  assert.equal(movedFilePath("C:\\x\\site/page", "C:/x/site", "C:\\x\\new"), "C:/x/new/page");
  assert.equal(movedFilePath("\\\\server\\share\\page", "//server/share", "//server/to"), "//server/to/page");
  edit("C:\\x\\site\\page", "changed");
  assert.equal(drafts.getFileDraft("C:/x/site/page").text, "changed");
  drafts.endFileDraft("C:/x/site/page");
});
test("a late destination draft survives a move along with the source and both revisions", () => {
  const source = edit("/old/page", "source");
  const target = edit("/new/page", "target");
  const extra = edit("/old/other", "other");
  const conflicts = drafts.moveFileDrafts((p) => movedFilePath(p, "/old", "/new"));
  assert.deepEqual(conflicts, ["/old/page", "/new/page"]);
  assert.equal(drafts.findFileDraft(source).draft.text, "source");
  assert.equal(drafts.findFileDraft(target).draft.text, "target");
  assert.equal(drafts.findFileDraft(extra).filePath, "/new/other");
  assert.equal(reopened("/old"), "<textarea>source</textarea>");
  assert.equal(reopened("/new"), "<textarea>target</textarea>");
  assert.equal(reopened("/other"), "");
  const tabs = conflicts.map(filePath => ({ id: "file:" + filePath, filePath }));
  assert.equal(retargetFileTabs(tabs, "/old", "/new").length, 1);
  for (const path of [...conflicts, "/new/other"]) drafts.endFileDraft(path);
});
test("deleting a folder only discards the drafts confirmed before the async operation", async () => {
  const matches = (p) => movedFilePath(p, "/folder", "/folder") !== null;
  edit("/folder/unchanged", "discard");
  edit("/folder/edited", "one");
  edit("/folder/replaced", "same text");
  const apply = drafts.prepareDraftDeletion(matches);
  const pending = Promise.resolve().then(apply);
  drafts.setFileDraftText("/folder/edited", "two");
  edit("/folder/replaced", "same text");
  edit("/folder/new", "new");
  const kept = await pending;
  assert.deepEqual(kept, ["/folder/edited", "/folder/replaced", "/folder/new"]);
  assert.equal(drafts.getFileDraft("/folder/unchanged"), undefined);
  assert.equal(drafts.getFileDraft("/folder/edited").text, "two");
  assert.equal(reopened("/folder"), "<textarea>two</textarea><textarea>same text</textarea><textarea>new</textarea>");
  for (const path of kept) drafts.endFileDraft(path);
  assert.equal(reopened("/folder"), "");
});
test("a failed operation never applies the draft changes", async () => {
  const revision = edit("/failed", "still here");
  const apply = drafts.prepareDraftDeletion((p) => p === "/failed");
  await assert.rejects(Promise.reject(new Error("failed")).then(apply));
  assert.equal(drafts.findFileDraft(revision).draft.text, "still here");
  drafts.endFileDraft("/failed");
});
