// Requires the local Web server. Use disposable files and a genuine opaque frame.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { encodeFilePathForApi } from "../lib/file-paths.ts";

const origin = "http://127.0.0.1:30142";
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cc-preview-")));
const write = (name, value) => fs.writeFileSync(path.join(root, name), value);

// Synthetic four-second silent PCM file. No media downloads or player plugins.
function wav() {
  const bytes = Buffer.alloc(44 + 32000, 128);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

async function inspect() {
  const audio = document.querySelector("audio");
  audio.textTracks[0].mode = "showing";
  audio.muted = true;
  audio.load();
  audio.play().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const track = document.querySelector("track");
  const image = document.getElementById("photo");
  const svg = document.getElementById("picture");
  const css = getComputedStyle(document.body).color;
  await document.fonts.ready;
  let seeked = false;
  if (audio.readyState >= 1) {
    seeked = await new Promise((done) => {
      const timer = setTimeout(() => done(false), 3000);
      audio.addEventListener(
        "seeked",
        () => {
          clearTimeout(timer);
          done(Math.abs(audio.currentTime - 2) < 0.1);
        },
        { once: true },
      );
      audio.currentTime = 2;
    });
  }
  return {
    css,
    image: image.naturalWidth,
    svg: svg.naturalWidth,
    font: Array.from(document.fonts).some((f) => f.status === "loaded"),
    captions: track.track.cues?.[0]?.text || "",
    media: audio.duration,
    seeked,
    scripts: document.body.dataset.executed === "true",
  };
}

const expected = {
  css: "rgb(9, 10, 11)",
  image: 1,
  svg: 12,
  font: true,
  captions: "Caption",
  media: 4,
  seeked: true,
  scripts: false,
};
try {
  fs.copyFileSync("node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2", path.join(root, "font.woff2"));
  write(
    "index.html",
    `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="style.css" crossorigin="anonymous">
    <body>Font fixture
    <img id="photo" crossorigin src="image.png">
    <img id="picture" crossorigin src="picture.svg">
    <audio controls preload="auto" crossorigin="anonymous" src="silent.wav">
      <track default kind="captions" srclang="en" src="captions.vtt">
    </audio>
    <script>document.body.dataset.executed="true"</script>`,
  );
  write(
    "style.css",
    '@font-face{font-family:Fixture;src:url("font.woff2")}body{font-family:Fixture;color:rgb(9,10,11)}',
  );
  write(
    "picture.svg",
    '<svg width="12" height="12" xmlns="http://www.w3.org/2000/svg"><rect width="12" height="12"/></svg>',
  );
  write(
    "image.png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  write("captions.vtt", "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nCaption\n\n");
  write("silent.wav", wav());
  const registration = await fetch(origin + "/api/cwd/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cwd: root }),
  });
  assert.equal(registration.status, 200);
  const grant = await fetch(
    origin + "/api/files/" + encodeFilePathForApi(path.join(root, "index.html")) + "?type=html-preview",
  );
  assert.equal(grant.status, 200);
  const url = origin + (await grant.json()).url;
  const html = `<iframe sandbox="allow-scripts" src="${url}"></iframe>`;
  if (process.argv.includes("--webkit")) {
    const output = execFileSync("swift", ["scripts/claude-preview-webkit.swift", html, inspect.toString()], {
      encoding: "utf8",
      timeout: 30000,
    });
    assert.deepEqual(JSON.parse(output), expected);
    console.log(
      "Native WKWebView opaque CSS, image, SVG, font, VTT, media seek and script restriction passed",
    );
  } else {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const page = await browser.newPage();
      await page.route(origin + "/", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(origin);
      const frame = page.frames().find((f) => f.url() === url);
      assert.ok(frame);
      assert.deepEqual(await frame.evaluate(inspect), expected);
      console.log("Chrome opaque CSS, image, SVG, font, VTT, media seek and script restriction passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
