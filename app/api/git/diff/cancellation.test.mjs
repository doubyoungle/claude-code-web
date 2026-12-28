import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createJiti } from "jiti";
const { getGitFileDiff, getGitStatus } = await createJiti(import.meta.url).import(
  "../../../../lib/git-changes.ts",
);

for (const phase of ["--name-status", "cat-file", "--verify", "--unified=3", "tracked"]) {
  test("abort propagates during " + phase, { skip: process.platform === "win32" }, async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "diff-cancel-")));
    const repo = join(root, "repo"),
      file = join(repo, "change.txt");
    const original = process.env.PATH;
    t.after(() => {
      process.env.PATH = original;
      fs.rmSync(root, { recursive: true, force: true });
    });
    fs.mkdirSync(repo);
    const git = (...args) => execFileSync("git", ["-C", repo, ...args]);
    git("init", "-q");
    fs.writeFileSync(file, "base\n");
    git("add", "change.txt");
    if (phase === "tracked") {
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "--no-gpg-sign",
        "-qm",
        "base",
      );
      fs.writeFileSync(file, "edited\n");
    }
    const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const marker = join(root, "started");
    fs.writeFileSync(
      join(root, "git"),
      `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "${phase === "tracked" ? "--unified=3" : phase}" ]; then
    : > "${marker}"
    exec sleep 8
  fi
done
exec "${real}" "$@"
`,
      { mode: 0o700 },
    );
    process.env.PATH = root + ":" + original;
    const ctrl = new AbortController();
    const job =
      phase === "--verify" ? getGitStatus(repo, ctrl.signal) : getGitFileDiff(repo, file, ctrl.signal);
    const outcome = job.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    for (let i = 0; i < 300 && !fs.existsSync(marker); i++) await pause(10);
    ctrl.abort();
    const { error } = await outcome;
    assert.ok(fs.existsSync(marker));
    assert.equal(error?.name, "AbortError");
    process.env.PATH = original;
    const normal = await getGitFileDiff(repo, file);
    assert.equal(normal.supported, true);
    assert.match(normal.patch, phase === "tracked" ? /\+edited/ : /\+base/);
  });
}
