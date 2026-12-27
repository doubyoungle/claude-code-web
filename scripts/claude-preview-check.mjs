// Drive the real route in an isolated browser context. No server or outbound network required.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";
import { chromium } from "playwright";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { grantHtmlPreview, htmlPreviewUrl } = await jiti.import("../lib/html-preview.ts");
const { GET } = await jiti.import("../app/api/html-preview/[token]/[...path]/route.ts");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claude-preview-")));
const origin = "http://127.0.0.1:30142";
const remote = "http://localhost:30142";
const token = grantHtmlPreview(root, root);
const entry = path.join(root, "index.html");
const url = origin + htmlPreviewUrl(token, root, entry);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  fs.writeFileSync(path.join(root, "style.css"), "body { color: rgb(1, 2, 3) }");
  fs.writeFileSync(path.join(root, "next.html"), "<p>Next page</p>");
  fs.writeFileSync(
    entry,
    `<!doctype html>
    <meta http-equiv="refr&#101;sh" content="0; url=${remote}/refresh">
    <link rel="stylesheet" href="style.css">
    <script>fetch("${remote}/fetch")</script>
    <body><img src="${remote}/image"><script>document.body.dataset.ran = "1"</script>
    <a id=external href="${remote}/click">Outside</a>
    <a id=next href="next.html">Next</a>
    <a id=escape href="/api/files/x">Other route</a></body>`,
  );
  const page = await browser.newPage({ serviceWorkers: "block" });
  const unexpected = [];
  await page.route("**/*", async (route) => {
    const requested = new URL(route.request().url());
    if (requested.href === origin + "/") {
      await route.fulfill({
        contentType: "text/html",
        body: `<iframe sandbox="allow-scripts" src="${url}"></iframe>`,
      });
    } else if (
      requested.origin === origin &&
      requested.pathname.startsWith("/api/html-preview/" + token + "/")
    ) {
      const res = await GET(new NextRequest(requested, { headers: { host: requested.host } }), {
        params: Promise.resolve({ token, path: requested.pathname.split("/").slice(4) }),
      });
      await route.fulfill({
        status: res.status,
        headers: Object.fromEntries(res.headers),
        body: Buffer.from(await res.arrayBuffer()),
      });
    } else {
      unexpected.push(requested.href);
      await route.abort();
    }
  });
  await page.goto(origin);
  const frame = page.frameLocator("iframe");
  await page.waitForTimeout(300);
  assert.deepEqual(unexpected, []);
  assert.equal(await frame.locator("body").getAttribute("data-ran"), null);
  assert.equal(await frame.locator("body").evaluate((body) => getComputedStyle(body).color), "rgb(1, 2, 3)");
  for (const id of ["external", "escape"]) {
    await frame.locator("#" + id).click();
    await page.waitForTimeout(150);
    assert.deepEqual(unexpected, []);
  }
  await frame.locator("#next").click();
  await frame.getByText("Next page").waitFor({ timeout: 3000 });
  assert.deepEqual(unexpected, []);
  console.log("HTML preview: local CSS and page navigation passed, no page scripts or unexpected loads.");
} finally {
  await browser.close();
  fs.rmSync(root, { recursive: true, force: true });
}
