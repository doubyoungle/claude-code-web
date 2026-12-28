import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { isPathWithinRoots, isExistingPathWithinRoots } = await jiti.import("@/lib/path-security");
const { samePath } = await jiti.import("@/lib/paths");
const { getGitFileDiff } = await jiti.import("@/lib/git-changes");
const { GET } = await jiti.import("./[...path]/route.ts");
const { NextRequest } = await jiti.import("next/server");

function fixture(t) {
  const base = fs.realpathSync.native(
    fs.mkdtempSync(path.join(process.env.CLAUDE_TEST_APFS_DIR || os.tmpdir(), "claude-apfs-")),
  );
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const project = path.join(base, "Project");
  fs.mkdirSync(project);
  return { base, project, alias: path.join(base, "project") };
}

test("macOS path spelling follows the volume while authorization stays within the project", {
  skip: process.platform !== "darwin",
}, (t) => {
  const { base, project, alias } = fixture(t);
  const insensitive = fs.existsSync(alias);
  assert.equal(samePath(project, alias), insensitive);
  assert.equal(isPathWithinRoots(path.join(alias, "missing.txt"), new Set([project])), insensitive);
  if (!insensitive) fs.mkdirSync(alias);
  const other = path.join(base, "Other");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "neighbor.txt"), "outside");
  fs.symlinkSync(other, path.join(project, "linked"), "dir");
  fs.writeFileSync(path.join(project, "Café.txt"), "inside");
  assert.equal(isExistingPathWithinRoots(path.join(alias, "Café.txt"), new Set([project])), insensitive);
  assert.equal(isExistingPathWithinRoots(path.join(project, "Cafe\u0301.txt"), new Set([project])), true);
  assert.equal(isExistingPathWithinRoots(path.join(project, "linked", "neighbor.txt"), new Set([project])), false);
  assert.equal(isExistingPathWithinRoots(path.join(project, "linked", "neighbor.txt"), new Set([project, other])), true);
  if (!insensitive) {
    fs.linkSync(path.join(project, "Café.txt"), path.join(project, "CAFÉ.txt"));
    assert.equal(samePath(path.join(project, "Café.txt"), path.join(project, "CAFÉ.txt")), false);
  }
  console.log("APFS case-insensitive", insensitive);
});

test("macOS Git diffs the working file after a case-only spelling change", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const { project, alias } = fixture(t);
  const git = (...args) => execFileSync("git", ["-C", project, ...args], { stdio: "pipe" });
  git("init", "-q");
  const old = path.join(project, "Note.txt");
  const file = path.join(project, "note.txt");
  fs.writeFileSync(old, "original\n");
  git("add", "Note.txt");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "fixture");
  const insensitive = fs.existsSync(file);
  fs.renameSync(old, file);
  fs.writeFileSync(file, "updated\n");
  if (!insensitive) fs.writeFileSync(old, "separate\n");
  const root = insensitive ? alias : project;
  const diff = await getGitFileDiff(root, path.join(root, "note.txt"));
  assert.equal(diff.supported, true);
  assert.ok(diff.patch.includes("+updated"));
  assert.equal(diff.patch.includes("+separate"), false);
  assert.equal(diff.status, insensitive ? "modified" : "untracked");
});

test("authorized file metadata returns a single key for tab and draft spelling", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const { project, alias } = fixture(t);
  const upper = path.join(project, "Note.txt");
  fs.writeFileSync(upper, "first");
  const insensitive = fs.existsSync(alias);
  if (!insensitive) fs.writeFileSync(path.join(project, "note.txt"), "second");
  const old = globalThis.__claudeWebAllowedRootsCache;
  globalThis.__claudeWebAllowedRootsCache = { roots: new Set([project]), expiresAt: Date.now() + 60_000 };
  t.after(() => { globalThis.__claudeWebAllowedRootsCache = old; });

  const lower = path.join(insensitive ? alias : project, "note.txt");
  const params = { path: lower.split("/").filter(Boolean) };
  const response = await GET(
    new NextRequest("http://127.0.0.1:30142/api/files/?type=meta&identity=1"),
    { params: Promise.resolve(params) },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { filePath: insensitive ? upper : lower });
});
