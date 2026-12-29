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

test("an HTML file in an allowed folder gets a page URL under its own directory", async () => {
  const { status, body } = await grantUrl(path.join(project, "site/index.html"));
  assert.equal(status, 200);
  assert.match(body.url, /^\/api\/html-preview\/[A-Za-z0-9_-]+\/index\.html$/);
  assert.equal((await grantUrl(path.join(project, "site/style.css"))).status, 400);
  assert.equal((await grantUrl(path.join(base, "loose.html"))).status, 403);
});

test("the page and its files come back sandboxed, the page with the storage shim", async () => {
  const { body } = await grantUrl(path.join(project, "site/index.html"));
  const page = await serve(body.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  const policy = page.headers.get("content-security-policy");
  assert.ok(policy.startsWith("sandbox " + HTML_PREVIEW_SANDBOX + ";"));
  assert.ok(policy.includes("connect-src 'none'"));
  assert.ok(policy.includes("form-action 'none'"));
  assert.match(policy, /script-src 'sha256-[^']+' 'sha256-[^']+';/);
  assert.equal(page.headers.get("access-control-allow-origin"), null);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.match(
    await page.text(),
    /^<!doctype html><html data-claude-l="1"><head data-claude-l="1"><script data-claude-web-polyfill="storage">[\s\S]*<script data-claude-web-polyfill="pick">[\s\S]*<link data-claude-l="1" rel=stylesheet href=style.css>/,
  );
  assert.equal(fs.readFileSync(path.join(project, "site/index.html"), "utf8").includes("polyfill"), false);

  const css = await serve(body.url.replace("index.html", "style.css"));
  assert.equal(css.headers.get("content-type"), "text/css");
  assert.equal(await css.text(), "body{color:red}");

  // Standalone SVG documents get no script permissions.
  const svg = await serve(body.url.replace("index.html", "pic.svg"));
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.equal(
    svg.headers.get("content-security-policy"),
    "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'",
  );
  assert.equal(await svg.text(), fs.readFileSync(path.join(project, "site/pic.svg"), "utf8"));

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
    body.url.replace("index.html", ".env"),
    body.url.replace("index.html", "missing.css"),
    body.url.replace("index.html", "site"),
  ]) {
    const response = await serve(url);
    assert.equal(response.status, 404, url);
    assert.equal(
      response.headers.get("content-security-policy"),
      "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'",
    );
  }
});

test("preview covers static assets only, without sibling folders or oversized pages", async () => {
  const { body } = await grantUrl(path.join(project, "site/index.html"));
  fs.writeFileSync(path.join(project, "sibling.css"), "outside");
  fs.writeFileSync(path.join(project, "site/private.json"), "{}");
  fs.writeFileSync(path.join(project, "site/app.js"), "");
  fs.writeFileSync(path.join(project, "site/large.html"), "");
  fs.truncateSync(path.join(project, "site/large.html"), 10 * 1024 * 1024 + 1);
  for (const file of ["sibling.css", "private.json", "app.js", "large.html"]) {
    assert.equal((await serve(body.url.replace("index.html", file))).status, 404, file);
  }
  if (process.platform !== "win32") {
    fs.symlinkSync("../sibling.css", path.join(project, "site/escape.css"));
    assert.equal((await serve(body.url.replace("index.html", "escape.css"))).status, 404);
  }
});

test("picked page rejects decoded separators, dot paths and different tokens", async () => {
  const { pickedPagePath } = await jiti.import("../../../lib/html-preview-pick-client.ts");
  const entry = "/api/html-preview/token/index.html";
  const pick = (name) => pickedPagePath("/project/site/index.html", entry, entry.replace("index.html", name));
  assert.equal(pick("child/page%20two.html"), "/project/site/child/page two.html");
  for (const name of ["a%2Fb.html", "a%5Cb.html", ".env/file.html", "%2E%2E/test.html"])
    assert.equal(pick(name), null);
  assert.equal(pickedPagePath("/project/site/index.html", entry, "/api/html-preview/other/t.html"), null);
});

test("grant and page agree on canonical HTML, size, visibility and link count", async () => {
  const root = path.join(project, "root.html");
  fs.writeFileSync(root, "<h1>root</h1>");
  const { body } = await grantUrl(root);
  assert.equal((await serve(body.url)).status, 200);
  fs.linkSync(root, path.join(project, "alias.html"));
  assert.equal((await grantUrl(root)).status, 403);
  assert.equal((await serve(body.url)).status, 404);
  fs.unlinkSync(path.join(project, "alias.html"));
  fs.truncateSync(root, 10 * 1024 * 1024 + 1);
  assert.equal((await grantUrl(root)).status, 413);
  assert.equal((await serve(body.url)).status, 404);
  fs.writeFileSync(path.join(project, ".hidden.html"), "");
  assert.equal((await grantUrl(path.join(project, ".hidden.html"))).status, 403);
  if (process.platform !== "win32") {
    fs.symlinkSync("site/style.css", path.join(project, "alias.html"));
    assert.equal((await grantUrl(path.join(project, "alias.html"))).status, 400);
  }
  const { lookupHtmlPreview } = await jiti.import("../../../lib/html-preview.ts");
  assert.equal(lookupHtmlPreview(body.url.split("/")[3], Date.now() + 31 * 60_000), null);
  assert.equal((await serve(body.url)).status, 404);
});

test("asset replacement cannot redirect an opened range, invalid ranges and cancellation release handles", async (t) => {
  const { body } = await grantUrl(path.join(project, "site/index.html"));
  const asset = path.join(project, "site/movie.mp4");
  fs.writeFileSync(asset, "0123456789");
  const url = body.url.replace("index.html", "movie.mp4");
  const open = fs.promises.open;
  const handles = [];
  t.mock.method(fs.promises, "open", async (...args) => {
    const handle = await open(...args);
    if (args[0] === asset) {
      handles.push(handle);
      if (handles.length === 1) {
        fs.renameSync(asset, asset + ".old");
        fs.writeFileSync(asset, "replaced!!");
      }
    }
    return handle;
  });
  const ranged = await serve(url, { headers: { range: "bytes=2-5" } });
  assert.equal(ranged.status, 206);
  assert.equal(await ranged.text(), "2345");
  assert.equal((await serve(url, { headers: { range: "bytes=100-" } })).status, 416);
  await (await serve(url)).body.cancel();
  assert.equal(handles.length, 3);
  for (const handle of handles) {
    if (handle.fd !== -1) await new Promise((resolve) => handle.once("close", resolve));
    assert.equal(handle.fd, -1);
  }
});

test("navigation checks handle encoded refresh, UTF-16, link hints and SVG anchors", async () => {
  const pagePath = path.join(project, "site/utf16.html");
  fs.writeFileSync(
    pagePath,
    Buffer.from(
      '\uFEFF<meta http-equiv="refr&#101;sh" content="0;url=https://example.invalid">' +
        '<link rel="preconnect" href="https://example.invalid">' +
        '<a href="https://example.invalid" href="/other">外链</a>' +
        '<svg><a xlink:href="https://example.invalid"><set attributeName="href" to="https://example.invalid"/></a></svg>' +
        '<a href="index.html#part">返回</a>',
      "utf16le",
    ),
  );
  const { body } = await grantUrl(pagePath);
  const page = await serve(body.url);
  const html = await page.text();
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.doesNotMatch(html, /example\.invalid|http-equiv|preconnect|href="\/other"/);
  assert.ok(html.includes('href="' + body.url.replace("utf16.html", "index.html#part") + '"'));
  assert.ok(html.includes("外链"));
});

test("only anonymous opaque CORS reads of granted static assets get an origin header", async () => {
  const { body } = await grantUrl(path.join(project, "site/index.html"));
  const headers = { origin: "null", "sec-fetch-mode": "cors" };
  const asset = body.url.replace("index.html", "style.css");
  for (const [url, extra, expected] of [
    [asset, {}, "null"],
    [asset, {cookie:"test=1"}, null],
    [asset, {authorization:"test"}, null],
    [asset, {origin:"https://example.invalid"}, null],
    [asset, {"sec-fetch-mode":"navigate"}, null],
    [body.url, {}, null],
    [body.url.replace("index.html","missing.css"), {}, null],
  ]) {
    const response = await serve(url,{headers:{...headers,...extra}});
    assert.equal(response.headers.get("access-control-allow-origin"),expected);
    assert.equal(response.headers.get("access-control-allow-credentials"),null);
    await response.body?.cancel();
  }
});
