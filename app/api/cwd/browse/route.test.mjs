import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../../../../", import.meta.url)) },
});

// Windows ignores the mode bits, and root reads every folder.
const skip = process.platform === "win32" || process.getuid?.() === 0;

test("a folder that cannot be read is refused as such, not reported missing", { skip }, async () => {
  const { GET } = await jiti.import("./route.ts");
  const browse = async (directory) => {
    const response = await GET(new NextRequest(`http://localhost/api/cwd/browse?path=${encodeURIComponent(directory)}`));
    return [response.status, (await response.json()).error];
  };
  const root = await mkdtemp(path.join(tmpdir(), "pi-web-browse-route-"));
  const locked = path.join(root, "locked");
  try {
    await mkdir(path.join(locked, "inner"), { recursive: true });
    await chmod(locked, 0o000);
    assert.deepEqual(await browse(locked), [403, "Permission denied"]);
    assert.deepEqual(await browse(path.join(locked, "inner")), [403, "Permission denied"]);
    assert.deepEqual(await browse(path.join(root, "missing")), [404, "Directory does not exist"]);
  } finally {
    await chmod(locked, 0o755);
    await rm(root, { recursive: true, force: true });
  }
});

test("browse and create retain canonical paths and distinguish missing, file and conflicting names", async (t) => {
  const { GET, POST } = await jiti.import("./route.ts");
  const root = await mkdtemp(path.join(tmpdir(), "desk-browse-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const url = "http://localhost/api/cwd/browse";
  const browse = (dir) => GET(new NextRequest(url + "?path=" + encodeURIComponent(dir)));
  const create = (name) => POST(new Request(url, {
    method: "POST", headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ path: root, name }),
  }));
  assert.equal((await browse(path.join(root, "missing"))).status, 404);
  const file = path.join(root, "plain.txt");
  await writeFile(file, "");
  assert.equal((await browse(file)).status, 400);
  assert.equal((await browse(root + "\0")).status, 400);
  assert.equal((await create("../escape")).status, 400);
  const name = "中文 空格";
  const created = await create(name);
  assert.equal(created.status, 200);
  const expected = await realpath(path.join(root, name));
  assert.equal((await created.json()).path, expected);
  assert.equal((await create(name)).status, 409);
  const listing = await browse(root);
  assert.equal(listing.status, 200);
  assert.deepEqual((await listing.json()).directories, [{ name, path: expected }]);
});

test("unexpected native errors never expose their message or path", async () => {
  const { directoryFailure } = await jiti.import("./errors.ts");
  for (const action of ["browse", "create"]) {
    const response = directoryFailure(Object.assign(Error("/private/secret"), { code: "EIO" }), action);
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /private|secret|EIO/);
  }
});
