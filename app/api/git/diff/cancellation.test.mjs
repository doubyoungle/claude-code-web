import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { createJiti } from "jiti";

// Pretend to be a slow Git for one command in each phase. A PATH shell shim
// cannot stand in for git on Windows (CreateProcess only finds .exe), so patch
// the execFile the module captures instead and let a real signal cancel it.
const require = createRequire(import.meta.url);
const childProcess = require("child_process");
const nodeChildProcess = require("node:child_process");
const realExecFile = childProcess.execFile;
let activeArg = null;
let activeMarker = null;
function patchedExecFile(file, args, options, callback) {
  if (file === "git" && activeArg && args.includes(activeArg)) {
    fs.writeFileSync(activeMarker, "");
    return realExecFile(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], options, callback);
  }
  return realExecFile.call(this, file, args, options, callback);
}
patchedExecFile[promisify.custom] = (file, args, options) =>
  new Promise((resolve, reject) => {
    patchedExecFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
childProcess.execFile = patchedExecFile;
nodeChildProcess.execFile = patchedExecFile;
test.after(() => {
  childProcess.execFile = realExecFile;
  nodeChildProcess.execFile = realExecFile;
});

const { getGitFileDiff, getGitStatus } = await createJiti(import.meta.url).import(
  "../../../../lib/git-changes.ts",
);

for (const phase of ["--name-status", "cat-file", "--verify", "--unified=3", "tracked"]) {
  test("abort propagates during " + phase, async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "diff-cancel-")));
    const repo = join(root, "repo"),
      file = join(repo, "change.txt");
    t.after(() => {
      activeArg = null;
      activeMarker = null;
      fs.rmSync(root, { recursive: true, force: true });
    });
    fs.mkdirSync(repo);
    const git = (...args) => childProcess.execFileSync("git", ["-C", repo, ...args]);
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
    const marker = join(root, "started");
    activeArg = phase === "tracked" ? "--unified=3" : phase;
    activeMarker = marker;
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
    activeArg = null;
    activeMarker = null;
    const normal = await getGitFileDiff(repo, file);
    assert.equal(normal.supported, true);
    assert.match(normal.patch, phase === "tracked" ? /\+edited/ : /\+base/);
  });
}
