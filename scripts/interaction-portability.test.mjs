import { strict as assert } from "node:assert";
import test from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { tmpdir } from "node:os";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const picker = await jiti.import("../lib/directory-browser.ts");
const { filePathFromApiSegments } = await jiti.import("../lib/paths.ts");
const { isAbsoluteProjectPath } = await jiti.import("../lib/at-path.ts");
const { createTerminalStream } = await jiti.import("../lib/terminal-stream.ts");

test("Windows drive and UNC roots, POSIX paths and home shorthand keep distinct picker semantics", () => {
  const { getParentDirectory, getWindowsDriveCandidates, shouldShowWindowsDrivePicker, isHomeRelative } = picker;
  assert.equal(getWindowsDriveCandidates().length, 26);
  for (const { name, path: root } of getWindowsDriveCandidates()) {
    assert.equal(isAbsoluteProjectPath(name), false);
    assert.equal(isAbsoluteProjectPath(root), true);
    assert.equal(getParentDirectory(root), null);
    assert.equal(getParentDirectory(name + "/中文 项目"), root);
    assert.equal(filePathFromApiSegments([name]), name + "/");
  }
  const share = "\\\\server\\share\\";
  assert.ok(isAbsoluteProjectPath(share));
  assert.equal(getParentDirectory(share + "项目"), share);
  assert.equal(getParentDirectory(share), null);
  assert.equal(getParentDirectory("/mnt/c/项目"), "/mnt/c");
  assert.equal(getParentDirectory("/"), null);
  assert.equal(filePathFromApiSegments(["D:", "中文 空格", "A.txt"]), "D:/中文 空格/A.txt");
  for (const platform of ["darwin", "linux", "win32"]) {
    assert.equal(shouldShowWindowsDrivePicker("", platform), platform === "win32");
    assert.equal(shouldShowWindowsDrivePicker("C:/", platform), false);
    assert.ok(isHomeRelative("~/a", platform));
    assert.equal(isHomeRelative("~\\a", platform), platform === "win32");
    assert.equal(isHomeRelative("~someone/a", platform), false);
  }
  for (const name of ["..", ".", "a/b", "a\\b", "a\0b"]) assert.equal(picker.isValidDirectoryName(name), false);
});

// Deterministic even under root and on Windows, where chmod cannot emulate traversal denial.
test("EACCES and EPERM are sanitized at every read and create step, regardless of host ACLs", async (t) => {
  const { GET, POST } = await jiti.import("../app/api/cwd/browse/route.ts");
  const root = await fs.mkdtemp(path.join(tmpdir(), "desk-private-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const url = "http://localhost/api/cwd/browse";
  for (const code of ["EACCES", "EPERM"]) {
    for (const op of ["realpath", "stat", "readdir", "mkdir"]) {
      const stub = t.mock.method(fs, op, () => { throw Object.assign(new Error(root), { code }); });
      syncBuiltinESMExports();
      try {
        const response = op === "mkdir" ? await POST(new Request(url, {
          method: "POST", headers: { host: "localhost", "Content-Type": "application/json" },
          body: JSON.stringify({ path: root, name: "child" }),
        })) : await GET(new NextRequest(url + "?path=" + encodeURIComponent(root)));
        assert.equal(response.status, 403, code + "/" + op);
        assert.deepEqual(await response.json(), { error: "Permission denied" });
      } finally {
        stub.mock.restore();
        syncBuiltinESMExports();
      }
    }
  }
});

test("a trimmed Windows terminal replay resumes from the absolute UTF-16 offset across tab changes", async () => {
  const sources = [];
  const stream = createTerminalStream((url) => {
    const source = { slots: new URL(url, "http://localhost").searchParams.getAll("t"), close() {} };
    sources.push(source);
    return source;
  }, () => true);
  let cursor;
  const id = "a".repeat(32);
  const listener = {
    offset: () => cursor, open() {}, down() {},
    event(e) { cursor = e.offset; },
  };
  const detach = stream.subscribe(id, listener);
  await Promise.resolve();
  const data = "PS C:\\项目> 𠮷🚀\r\n";
  const offset = 256 * 1024 + data.length;
  const late = sources[0].onmessage;
  late({ data: JSON.stringify({ id, type: "output", reset: true, data, offset }) });
  const remove = stream.subscribe("b".repeat(32), { ...listener, offset: () => undefined });
  await Promise.resolve();
  assert.deepEqual(sources[1].slots, [id + ":" + offset, "b".repeat(32)]);
  late({ data: JSON.stringify({ id, type: "output", data: "x", offset: offset + 1 }) });
  remove();
  await Promise.resolve();
  assert.deepEqual(sources[2].slots, [id + ":" + offset]);
  detach();
});
