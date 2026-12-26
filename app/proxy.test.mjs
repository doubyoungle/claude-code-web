import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { proxy } = await jiti.import("../proxy.ts");
const host = "127.0.0.1:30142";
const origin = "http://" + host;

function request(path, headers = {}, method = "GET") {
  return proxy(new NextRequest(origin + path, { method, headers: { host, ...headers } }));
}

test("reject untrusted hosts on pages, APIs and token previews", () => {
  for (const path of ["/", "/claude", "/api/terminal", "/api/html-preview/token/file"]) {
    for (const invalid of ["external.test", "192.0.2.1:30142", "localhost.example.org"]) {
      assert.equal(request(path, { host: invalid }).status, 403);
    }
  }
  assert.match(request("/").headers.get("content-security-policy"), /frame-ancestors 'self'/);
});

test("workspace requests reject cross-origin and sibling-port traffic", () => {
  for (const path of ["/api/cwd/validate", "/api/terminal", "/api/terminal/id", "/api/git/status",
    "/api/file-index", "/api/files/a", "/api/claude/settings"]) {
    assert.equal(request(path, { origin: "http://127.0.0.1:30141" }, "POST").status, 403);
    assert.equal(request(path, { "sec-fetch-site": "same-site" }).status, 403);
    assert.equal(request(path, { origin: "null" }, "DELETE").status, 403);
    assert.equal(request(path, { origin, "content-type": "application/json" }, "POST").status, 200);
    assert.equal(request(path, { "sec-fetch-site": "same-origin" }).status, 200);
  }
  assert.equal(request("/api/terminal", { "content-type": "text/plain" }, "POST").status, 415);
  assert.equal(request("/api/files/path", { "content-type": "multipart/form-data" }, "POST").status, 200);
});

test("opaque preview requests retain only the read exception", () => {
  const path = "/api/html-preview/token/image.png";
  const opaque = { origin: "null", "sec-fetch-site": "cross-site" };
  for (const method of ["GET", "HEAD"]) assert.equal(request(path, opaque, method).status, 200);
  assert.equal(request(path, opaque, "POST").status, 403);
  assert.equal(request("/api/files/path", opaque).status, 403);
});
