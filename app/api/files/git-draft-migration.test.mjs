import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: true, alias: { "@": process.cwd() } });
const { changedFileNode } = await jiti.import("../../../components/FileExplorer.tsx");
const { movedFilePath, retargetFileTabs, dropDeletedFileTabs } = await jiti.import("../../../components/file-tab-state.ts");
const drafts = await jiti.import("../../../lib/file-drafts.ts");
const { getGitStatus } = await jiti.import("../../../lib/git-changes.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { POST } = await jiti.import("./[...path]/route.ts");
const { NextRequest } = await jiti.import("next/server");

async function manage(file, type, body) {
  const encoded = encodeFilePathForApi(file);
  const response = await POST(new NextRequest(`http://localhost/api/files/${encoded}?type=${type}`, {
    method: "POST", headers: { host: "localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) });
  assert.equal(response.status, 200, await response.text());
}

test("Git view draft follows native rename and confirmed deletion across mixed separators", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git draft-")));
  const cache = globalThis.__claudeWebAllowedRootsCache;
  t.after(() => {
    globalThis.__claudeWebAllowedRootsCache = cache;
    fs.rmSync(root, { recursive: true, force: true });
  });
  globalThis.__claudeWebAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 60_000 };
  execFileSync("git", ["init", "-q", root]);
  const folder = path.join(root, "old");
  fs.mkdirSync(folder);
  const file = path.join(folder, "草稿.txt");
  fs.writeFileSync(file, "disk");
  const result = await getGitStatus(root);
  assert.equal(result.files.length, 1, JSON.stringify({ result, root, native: fs.realpathSync.native(root) }));
  const [status] = result.files;
  assert.equal(status.filePath, file);
  const { fullPath } = changedFileNode(status);
  assert.equal(fullPath, root.replaceAll(path.sep, "/") + "/old/草稿.txt");
  drafts.startFileDraft(fullPath, { text: "disk", base: "1", returnMode: "diff" });
  drafts.setFileDraftText(file, "unsaved");
  const revision = drafts.getFileDraft(fullPath).revision;
  const tabs = [{ id: "file:" + fullPath, filePath: fullPath }];
  const target = root + "/new";
  await manage(folder, "move", { destination: root, name: "new" });
  drafts.moveFileDrafts(p => movedFilePath(p, folder, target));
  const moved = retargetFileTabs(tabs, folder, target);
  const next = path.join(root, "new", "草稿.txt");
  assert.equal(fs.readFileSync(next, "utf8"), "disk");
  assert.equal(drafts.findFileDraft(revision).filePath, moved[0].filePath);
  assert.equal(drafts.getFileDraft(next).text, "unsaved");
  assert.equal(drafts.getFileDraft(file), undefined);
  const matches = p => movedFilePath(p, next, next) !== null;
  assert.ok(drafts.hasDirtyFileDraftMatching(matches));
  const confirm = drafts.prepareDraftDeletion(matches);
  await manage(moved[0].filePath, "delete", { isDir: false });
  confirm();
  assert.equal(fs.existsSync(next), false);
  assert.equal(drafts.findFileDraft(revision), undefined);
  assert.deepEqual(dropDeletedFileTabs(moved, next), []);
});

test("Git drive letters and mixed separators keep different volumes separate", () => {
  const { fullPath } = changedFileNode({ filePath: "D:\\repo/sub\\a.txt" });
  assert.equal(fullPath, "D:/repo/sub/a.txt");
  assert.equal(movedFilePath(fullPath, "D:\\repo\\sub", "D:/repo/new"), "D:/repo/new/a.txt");
  assert.equal(movedFilePath(fullPath, "C:/repo/sub", "C:/repo/new"), null);
});
