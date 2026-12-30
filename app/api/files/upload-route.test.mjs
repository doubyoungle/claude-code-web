import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claude-web-upload-route-")));
const previousRoots = globalThis.__claudeWebAllowedRootsCache;
test.after(() => {
  globalThis.__claudeWebAllowedRootsCache = previousRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { POST } = await jiti.import("./[...path]/route.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { NextRequest } = await jiti.import("next/server");

function fixture() {
  const directory = fs.mkdtempSync(path.join(base, "files-"));
  globalThis.__claudeWebAllowedRootsCache = { roots: new Set([directory]), expiresAt: Date.now() + 60_000 };
  const destination = path.join(directory, "important.txt");
  fs.writeFileSync(destination, "original contents");
  return { directory, destination };
}

async function upload(
  directory,
  strategy = "overwrite",
  names = ["important.txt"],
  contents = "replacement",
  paths = [],
) {
  const encoded = encodeFilePathForApi(directory);
  const form = new FormData();
  for (const name of names) form.append("files", new File([contents], name));
  for (const uploadPath of paths) form.append("paths", uploadPath);
  return POST(
    new NextRequest(`http://localhost/api/files/${encoded}?type=upload&conflict=${strategy}`, {
      method: "POST",
      headers: { host: "localhost" },
      body: form,
    }),
    { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) },
  );
}

for (const partial of [false, true]) {
  test(`failed overwrite preserves original and cleans staging (partial write: ${partial})`, async (t) => {
    const { directory, destination } = fixture();
    let injected = false;
    const write = fs.writeFile;
    t.mock.method(fs, "writeFile", (target, bytes, callback) => {
      if (typeof target !== "number") return write(target, bytes, callback);
      injected = true;
      if (partial) fs.writeFileSync(target, "partial replacement");
      callback(Object.assign(new Error("simulated ENOSPC"), { code: "ENOSPC" }));
    });
    const response = await upload(directory);
    assert.equal(injected, true);
    assert.equal(response.status, 207);
    assert.deepEqual(await response.json(), {
      uploaded: [],
      skipped: [],
      errors: [{ name: "important.txt", error: "simulated ENOSPC" }],
    });
    assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
    assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
  });
}

test("failed replacement rename preserves original and cleans staging", async (t) => {
  const { directory, destination } = fixture();
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === destination) {
      assert.equal(fs.readFileSync(from, "utf8"), "replacement");
      assert.equal(fs.readFileSync(to, "utf8"), "original contents");
      throw Object.assign(new Error("simulated EACCES"), { code: "EACCES" });
    }
    return rename(from, to);
  });
  const response = await upload(directory);
  assert.equal(response.status, 207);
  assert.equal((await response.json()).errors[0].error, "simulated EACCES");
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("successful overwrite and fresh upload leave only complete destination files", async () => {
  const { directory, destination } = fixture();
  const response = await upload(directory, "overwrite", ["important.txt", "new.txt"]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    uploaded: ["important.txt", "new.txt"],
    skipped: [],
    errors: [],
  });
  assert.equal(fs.readFileSync(destination, "utf8"), "replacement");
  assert.equal(fs.readFileSync(path.join(directory, "new.txt"), "utf8"), "replacement");
  assert.deepEqual(fs.readdirSync(directory).sort(), ["important.txt", "new.txt"]);
});

test("refuses a destination changed to a link while the replacement is staged", async (t) => {
  const { directory, destination } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "changed-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "private contents");
  const write = fs.writeFile;
  t.mock.method(fs, "writeFile", (target, bytes, callback) =>
    write(target, bytes, (error) => {
      fs.unlinkSync(destination);
      fs.symlinkSync(outside, destination, process.platform === "win32" ? "junction" : "dir");
      callback(error);
    }),
  );
  const response = await upload(directory);
  assert.equal(response.status, 207);
  assert.equal((await response.json()).errors[0].error, "Cannot replace a directory or symbolic link");
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "private contents");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("one file may fill the 100MB limit, and one byte more is refused", async () => {
  const { directory } = fixture();
  const limit = 100 * 1024 * 1024;

  const atLimit = await upload(directory, "error", ["full.bin"], Buffer.alloc(limit));
  assert.equal(atLimit.status, 200);
  assert.deepEqual(await atLimit.json(), { uploaded: ["full.bin"], skipped: [], errors: [] });
  assert.equal(fs.statSync(path.join(directory, "full.bin")).size, limit);

  const over = await upload(directory, "error", ["over.bin"], Buffer.alloc(limit + 1));
  assert.equal(over.status, 413);
  assert.deepEqual(await over.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(fs.readdirSync(directory).sort(), ["full.bin", "important.txt"]);
});

test("files that pass the limit only together are refused before any is written", async () => {
  const { directory } = fixture();
  const half = Buffer.alloc(50 * 1024 * 1024 + 1);
  const response = await upload(directory, "error", ["first.bin", "second.bin"], half);
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("error and skip conflict strategies preserve the existing file", async () => {
  const { directory, destination } = fixture();
  assert.equal((await upload(directory, "error")).status, 409);
  const response = await upload(directory, "skip");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: [], skipped: ["important.txt"], errors: [] });
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
});

test("overwrite refuses directories and directory links without touching their targets", async () => {
  const { directory } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "private contents");
  fs.mkdirSync(path.join(directory, "folder"));
  fs.symlinkSync(outside, path.join(directory, "linked"), process.platform === "win32" ? "junction" : "dir");
  const response = await upload(directory, "overwrite", ["folder", "linked"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.uploaded, []);
  assert.deepEqual(
    body.errors.map((entry) => entry.name),
    ["folder", "linked"],
  );
  assert.equal(fs.lstatSync(path.join(directory, "linked")).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "private contents");
});

async function check(directory, paths) {
  const encoded = encodeFilePathForApi(directory);
  return POST(
    new NextRequest(`http://localhost/api/files/${encoded}?type=upload-check`, {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({ paths }),
    }),
    { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) },
  );
}

test("a folder upload writes each file at its path, creating the folders", async () => {
  const { directory } = fixture();
  const paths = ["data/a.csv", "data/sub/b.csv"];
  const response = await upload(directory, "error", ["a.csv", "b.csv"], "rows", paths);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: paths, skipped: [], errors: [] });
  assert.equal(fs.readFileSync(path.join(directory, "data", "sub", "b.csv"), "utf8"), "rows");

  const checked = await check(directory, [...paths, "data/new.csv"]);
  assert.deepEqual(await checked.json(), { conflicts: paths, nonReplaceable: [] });
  const skipped = await upload(directory, "skip", ["a.csv", "new.csv"], "again", [
    "data/a.csv",
    "data/new.csv",
  ]);
  assert.deepEqual(await skipped.json(), { uploaded: ["data/new.csv"], skipped: ["data/a.csv"], errors: [] });
  assert.equal(fs.readFileSync(path.join(directory, "data", "a.csv"), "utf8"), "rows");
});

test("a folder upload refuses unsafe paths before writing anything", async () => {
  const { directory } = fixture();
  fs.mkdirSync(path.join(directory, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(directory, ".git", "config"), "[core]\n");
  for (const unsafe of [
    "../escape.txt",
    "/abs.txt",
    "data/../../escape.txt",
    ".git/hooks/pre-commit",
    ".git::$INDEX_ALLOCATION/config",
    ".git:$I30:$INDEX_ALLOCATION/hooks/post-commit",
    ".git::$DATA",
  ]) {
    const response = await upload(directory, "overwrite", ["ok.txt", "x.txt"], "x", ["ok.txt", unsafe]);
    assert.equal(response.status, 400, unsafe);
    const checked = await check(directory, [unsafe]);
    assert.equal(checked.status, 400, unsafe);
  }
  // Targeting `.git` via NTFS stream syntax as the upload directory itself is refused too.
  assert.equal(
    (await upload(path.join(directory, ".git::$INDEX_ALLOCATION"), "overwrite", ["config"], "pwned")).status,
    403,
  );
  assert.equal(fs.readFileSync(path.join(directory, ".git", "config"), "utf8"), "[core]\n");
  const mismatched = await upload(directory, "error", ["a.txt", "b.txt"], "x", ["a.txt"]);
  assert.equal(mismatched.status, 400);
  assert.deepEqual(fs.readdirSync(directory).sort(), [".git", "important.txt"]);
  assert.equal(fs.existsSync(path.join(base, "escape.txt")), false);
});

test("a folder upload never writes through a link or into a file on its way", async () => {
  const { directory } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "upload-link-outside-"));
  fs.symlinkSync(outside, path.join(directory, "linked"), process.platform === "win32" ? "junction" : "dir");
  const response = await upload(directory, "overwrite", ["x.txt", "y.txt", "z.txt"], "x", [
    "linked/x.txt",
    "important.txt/y.txt",
    "fine/z.txt",
  ]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.uploaded, ["fine/z.txt"]);
  assert.deepEqual(body.errors, [
    { name: "linked/x.txt", error: "linked is not a folder" },
    { name: "important.txt/y.txt", error: "important.txt is not a folder" },
  ]);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("a name taken after the check fails as already existing, without the server's path", async (t) => {
  const { directory } = fixture();
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (target, flags, ...args) => {
    if (flags === "wx" && target === path.join(directory, "data", "late.txt"))
      fs.writeFileSync(target, "theirs");
    return open(target, flags, ...args);
  });
  const response = await upload(directory, "error", ["late.txt"], "mine", ["data/late.txt"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.errors, [{ name: "data/late.txt", error: "Already exists" }]);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(fs.readFileSync(path.join(directory, "data", "late.txt"), "utf8"), "theirs");
});

test("on a case-insensitive disk, overwriting never lets one file of the upload replace another", async (t) => {
  const { directory } = fixture();
  if (!fs.existsSync(path.join(directory, "IMPORTANT.txt"))) {
    t.skip("case-sensitive disk: important.txt and IMPORTANT.txt are two files");
    return;
  }
  const encoded = encodeFilePathForApi(directory);
  const form = new FormData();
  form.append("files", new File(["first"], "important.txt"));
  form.append("files", new File(["second"], "IMPORTANT.txt"));
  const response = await POST(
    new NextRequest(`http://localhost/api/files/${encoded}?type=upload&conflict=overwrite`, {
      method: "POST",
      headers: { host: "localhost" },
      body: form,
    }),
    { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) },
  );
  assert.equal(response.status, 207);
  assert.deepEqual(await response.json(), {
    uploaded: ["important.txt"],
    skipped: [],
    errors: [{ name: "IMPORTANT.txt", error: "Already exists" }],
  });
  assert.equal(fs.readFileSync(path.join(directory, "important.txt"), "utf8"), "first");
});

test("upload checks Windows path aliases and preserves POSIX literal backslashes", async () => {
  const { hasParentDirectorySegment } = await jiti.import("@/lib/path-security");
  const { normalizeSlashes } = await jiti.import("@/lib/file-access");
  for (const name of [".. ", "file.", "CON", "LPT1.txt", "aux "])
    assert.equal(hasParentDirectorySegment("C:/root/" + name + "/file"), true);
  assert.equal(hasParentDirectorySegment("C:/root/.config/file"), false);
  if (process.platform !== "win32") assert.equal(normalizeSlashes("/root/a\\b"), "/root/a\\b");
});
test("a directory changed while uploading cannot receive the staged replacement", async (t) => {
  const { directory } = fixture();
  const parent = path.join(directory, "sub");
  fs.mkdirSync(parent);
  fs.writeFileSync(path.join(parent, "important.txt"), "old");
  const original = fs.closeSync;
  let swapped = false;
  t.mock.method(fs, "closeSync", (fd) => {
    original(fd);
    if (swapped) return;
    swapped = true;
    fs.renameSync(parent, parent + "-old");
    fs.mkdirSync(parent);
    fs.writeFileSync(path.join(parent, "important.txt"), "keep");
  });
  const response = await upload(directory, "overwrite", ["important.txt"], "new", ["sub/important.txt"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.equal(body.errors[0].error, "Upload directory changed");
  assert.deepEqual(body.warnings, ["sub/important.txt"]);
  assert.equal(fs.readFileSync(path.join(parent, "important.txt"), "utf8"), "keep");
});

test("cleanup failure after commit reports a warning without retrying a successful upload", async (t) => {
  const { directory, destination } = fixture();
  const remove = fs.rmdirSync;
  t.mock.method(fs, "rmdirSync", (p, ...args) => {
    if (path.basename(p).startsWith(".claude-upload-")) throw Error("cleanup failed");
    return remove(p, ...args);
  });
  const response = await upload(directory);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result.uploaded, ["important.txt"]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, ["important.txt"]);
  assert.equal(fs.readFileSync(destination, "utf8"), "replacement");
});

test("a failed write preserves the original error and never cleans a substituted file", async (t) => {
  const { directory, destination } = fixture();
  let target;
  t.mock.method(fs, "writeFile", (_fd, _bytes, done) => {
    target = path.join(directory, fs.readdirSync(directory).find(n => n.startsWith(".claude-upload-")), "upload");
    fs.renameSync(target, target + "-old");
    fs.writeFileSync(target, "unrelated");
    done(Error("original write error"));
  });
  const response = await upload(directory);
  const result = await response.json();
  assert.equal(response.status, 207);
  assert.equal(result.errors[0].error, "original write error");
  assert.equal(result.warnings.length, 1);
  assert.equal(fs.readFileSync(target, "utf8"), "unrelated");
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
});

test("concurrent edits during an overwrite survive the upload", async (t) => {
  const { directory, destination } = fixture();
  const write = fs.writeFile;
  t.mock.method(fs, "writeFile", (fd, bytes, done) => write(fd, bytes, (error) => {
    fs.writeFileSync(destination, "new local version");
    done(error);
  }));
  assert.equal((await upload(directory)).status, 207);
  assert.equal(fs.readFileSync(destination, "utf8"), "new local version");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("an external edit to a later batch destination survives earlier uploads", async (t) => {
  const { directory, destination } = fixture();
  const later = path.join(directory, "later.txt");
  fs.writeFileSync(later, "old");
  const write = fs.writeFile;
  let updated = false;
  t.mock.method(fs, "writeFile", (fd, bytes, done) => write(fd, bytes, (error) => {
    if (!updated) {
      fs.writeFileSync(later, "new local version");
      updated = true;
    }
    done(error);
  }));
  const response = await upload(directory, "overwrite", ["important.txt", "later.txt", "fresh.txt"]);
  assert.equal(response.status, 207);
  assert.deepEqual(await response.json(), {
    uploaded: ["important.txt", "fresh.txt"],
    skipped: [],
    errors: [{ name: "later.txt", error: "Upload destination changed" }],
  });
  assert.equal(fs.readFileSync(destination, "utf8"), "replacement");
  assert.equal(fs.readFileSync(later, "utf8"), "new local version");
  assert.equal(fs.readFileSync(path.join(directory, "fresh.txt"), "utf8"), "replacement");
  assert.deepEqual(fs.readdirSync(directory).sort(), ["fresh.txt", "important.txt", "later.txt"]);
});

test(
  "overwriting a read-only file keeps it and hides the server path",
  async () => {
    const { directory, destination } = fixture();
    fs.chmodSync(destination, 0o444);
    try {
      const response = await upload(directory, "overwrite");
      assert.equal(response.status, 207);
      const body = await response.json();
      assert.deepEqual(body.errors, [{ name: "important.txt", error: "File is read-only" }]);
      assert.equal(JSON.stringify(body).includes(directory), false);
      assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
      assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
    } finally {
      fs.chmodSync(destination, 0o666);
    }
  },
);

test(
  "overwriting through a different casing keeps the on-disk file name",
  { skip: process.platform !== "win32" },
  async () => {
    const { directory, destination } = fixture();
    const renamed = path.join(directory, "Important.txt");
    fs.renameSync(destination, renamed);
    const response = await upload(directory, "overwrite", ["important.txt"]);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      uploaded: ["important.txt"],
      skipped: [],
      errors: [],
    });
    assert.deepEqual(fs.readdirSync(directory), ["Important.txt"]);
    assert.equal(fs.readFileSync(renamed, "utf8"), "replacement");
  },
);

test("a replacement rename permission error hides the server path", async (t) => {
  const { directory, destination } = fixture();
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === destination) {
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${destination}'`), {
        code: "EPERM",
        path: destination,
        dest: from,
        syscall: "rename",
      });
    }
    return rename(from, to);
  });
  const response = await upload(directory, "overwrite");
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.errors, [{ name: "important.txt", error: "Permission denied" }]);
  assert.equal(JSON.stringify(body).includes(directory), false);
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test(
  "Windows rejects invalid file name characters with 400",
  { skip: process.platform !== "win32" },
  async () => {
    const { directory } = fixture();
    for (const name of ["bad<name", "bad>name", 'bad"name', "bad|name", "bad?name", "bad*name", "bad\u0001name"]) {
      const response = await upload(directory, "overwrite", ["ok.txt", name], "x", ["ok.txt", name]);
      assert.equal(response.status, 400, name);
      const body = await response.json();
      assert.equal(JSON.stringify(body).includes(directory), false, name);
      assert.equal((await check(directory, [name])).status, 400, name);
    }
    assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
  },
);

test("POSIX uploads preserve literal backslashes in files and nested paths", {
  skip: process.platform === "win32",
}, async () => {
  const { directory } = fixture();
  const name = "design\\v1.txt";
  const direct = await upload(directory, "overwrite", [name], "literal");
  assert.ok(direct.ok, await direct.text());
  assert.equal(fs.readFileSync(path.join(directory, name), "utf8"), "literal");
  const nested = await upload(directory, "overwrite", ["report.txt"], "nested", ["drafts\\2026/report.txt"]);
  assert.ok(nested.ok, await nested.text());
  assert.equal(fs.readFileSync(path.join(directory, "drafts\\2026", "report.txt"), "utf8"), "nested");
});
