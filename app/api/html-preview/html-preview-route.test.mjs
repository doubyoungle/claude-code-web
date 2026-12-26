import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claude-web-html-preview-route-")));
test.after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const files = await jiti.import("../files/[...path]/route.ts");
const preview = await jiti.import("./[token]/[...path]/route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/allowed-roots.ts");
const { HTML_PREVIEW_SANDBOX } = await jiti.import("../../../lib/html-preview-sandbox.ts");

const project = path.join(base, "project");
fs.mkdirSync(path.join(project, "site"), { recursive: true });
fs.writeFileSync(
  path.join(project, "site/index.html"),
  "<!doctype html><html><head><link rel=stylesheet href=style.css></head></html>",
);
fs.writeFileSync(path.join(project, "site/style.css"), "body{color:red}");
fs.writeFileSync(
  path.join(project, "site/pic.svg"),
  "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
);
fs.writeFileSync(path.join(project, ".env"), "SECRET=1");
fs.writeFileSync(path.join(base, "loose.html"), "<p>outside</p>");
allowFileRoot(project);

function segments(file) {
  return file.replace(/\\/g, "/").split("/").filter(Boolean);
}

async function grantUrl(file) {
  const response = await files.GET(new NextRequest("http://localhost/api/files/x?type=html-preview"), {
    params: Promise.resolve({ path: segments(file) }),
  });
  return { status: response.status, body: await response.json() };
}

function serve(url, init) {
  const [, , , token, ...rest] = new URL(url, "http://localhost").pathname.split("/");
  return preview.GET(new NextRequest(new URL(url, "http://localhost"), init), {
    params: Promise.resolve({ token, path: rest.map(decodeURIComponent) }),
  });
}

test("an HTML file in an allowed folder gets a page URL under its deepest root", async () => {
  const { status, body } = await grantUrl(path.join(project, "site/index.html"));
  assert.equal(status, 200);
  assert.match(body.url, /^\/api\/html-preview\/[A-Za-z0-9_-]+\/site\/index\.html$/);
  assert.equal((await grantUrl(path.join(project, "site/style.css"))).status, 400);
  assert.equal((await grantUrl(path.join(base, "loose.html"))).status, 403);
});

test("the page and its files come back sandboxed, the page with the storage shim", async () => {
  const { body } = await grantUrl(path.join(project, "site/index.html"));
  const page = await serve(body.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(page.headers.get("content-security-policy"), `sandbox ${HTML_PREVIEW_SANDBOX}`);
  assert.equal(page.headers.get("access-control-allow-origin"), "*");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.match(
    await page.text(),
    /^<!doctype html><html data-claude-l="1"><head data-claude-l="1"><script data-claude-web-polyfill="storage">[\s\S]*<script data-claude-web-polyfill="pick">[\s\S]*<link data-claude-l="1" rel=stylesheet href=style.css>/,
  );
  assert.equal(fs.readFileSync(path.join(project, "site/index.html"), "utf8").includes("polyfill"), false);

  const css = await serve(body.url.replace("index.html", "style.css"));
  assert.equal(css.headers.get("content-type"), "text/css");
  assert.equal(await css.text(), "body{color:red}");

  // An SVG takes the preview's sandbox, not the file route's script-free policy.
  const svg = await serve(body.url.replace("index.html", "pic.svg"));
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.equal(svg.headers.get("content-security-policy"), `sandbox ${HTML_PREVIEW_SANDBOX}`);

  const ranged = await serve(body.url.replace("index.html", "style.css"), {
    headers: { range: "bytes=0-3" },
  });
  assert.equal(ranged.status, 206);
  assert.equal(await ranged.text(), "body");
});

test("unknown tokens, dot files and missing files are not found", async () => {
  const { body } = await grantUrl(path.join(project, "site/index.html"));
  for (const url of [
    body.url.replace(/html-preview\/[^/]+/, "html-preview/nope"),
    body.url.replace("site/index.html", ".env"),
    body.url.replace("index.html", "missing.css"),
    body.url.replace("site/index.html", "site"),
  ]) {
    const response = await serve(url);
    assert.equal(response.status, 404, url);
    assert.equal(response.headers.get("content-security-policy"), `sandbox ${HTML_PREVIEW_SANDBOX}`);
  }
});
