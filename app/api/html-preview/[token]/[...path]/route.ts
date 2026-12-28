import fs from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { streamFile } from "@/lib/file-stream-response";
import { getWebAssetMime } from "@/lib/file-types";
import {
  htmlEntryError,
  htmlPreviewPage,
  lookupHtmlPreview,
  resolveHtmlPreviewFile,
} from "@/lib/html-preview";
import { HTML_PREVIEW_SANDBOX, HTML_PREVIEW_PATH_PREFIX } from "@/lib/html-preview-sandbox";
import { SANDBOX_STORAGE_POLYFILL_SCRIPT } from "@/lib/html-sandbox-polyfill";
import { HTML_PREVIEW_PICK_SCRIPT } from "@/lib/html-preview-pick";

// The opaque frame can run the two fixed helpers only. Never authorize code
// supplied by the page, inline event handlers, or arbitrary network requests.
const scripts = [SANDBOX_STORAGE_POLYFILL_SCRIPT, HTML_PREVIEW_PICK_SCRIPT]
  .map((tag) => {
    const body = tag.slice(tag.indexOf(">") + 1, tag.lastIndexOf("</script>"));
    return "'sha256-" + createHash("sha256").update(body).digest("base64") + "'";
  })
  .join(" ");
const PREVIEW_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-DNS-Prefetch-Control": "off",
  "Cache-Control": "no-store, no-transform",
};

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: PREVIEW_HEADERS });
}

async function readPage(file: FileHandle, size: number) {
  const bytes = Buffer.alloc(size + 1);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  return offset === size ? bytes.subarray(0, offset) : null;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string; path: string[] }> },
) {
  const { token, path: segments } = await params;
  const grant = lookupHtmlPreview(token);
  if (!grant) return notFound();
  const filePath = resolveHtmlPreviewFile(grant, segments);
  if (!filePath) return notFound();
  let file: FileHandle | undefined;
  try {
    const stat = await fs.promises.lstat(filePath);
    if (!stat.isFile() || stat.nlink !== 1 || resolveHtmlPreviewFile(grant, segments) !== filePath)
      return notFound();
    file = await fs.promises.open(
      filePath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const opened = await file.stat();
    if (
      !opened.isFile() ||
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino ||
      opened.size !== stat.size ||
      opened.nlink !== 1 ||
      resolveHtmlPreviewFile(grant, segments) !== filePath
    )
      return notFound();
    const contentType = getWebAssetMime(filePath);
    if (contentType === "text/html") {
      if (htmlEntryError(filePath, opened)) return notFound();
      const bytes = await readPage(file, opened.size);
      if (!bytes) return notFound();
      const host = request.headers.get("host") || new URL(request.url).host;
      if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) return notFound();
      const assets = "http://" + host + HTML_PREVIEW_PATH_PREFIX + token + "/";
      const body = htmlPreviewPage(bytes, new URL(request.nextUrl.pathname, assets), assets);
      const policy = [
        "sandbox " + HTML_PREVIEW_SANDBOX,
        "default-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "script-src " + scripts,
        "style-src 'unsafe-inline' " + assets,
        "img-src data: " + assets,
        "font-src data: " + assets,
        "media-src data: " + assets,
        "connect-src 'none'",
        "frame-src 'none'",
      ].join("; ");
      return new Response(new Uint8Array(body), {
        headers: {
          ...PREVIEW_HEADERS,
          "Content-Security-Policy": policy,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(body.length),
        },
      });
    }
    if (
      !/^(image|audio|video|font)\//.test(contentType) &&
      !["text/css", "text/vtt", "application/vnd.ms-fontobject"].includes(contentType)
    )
      return notFound();
    // A sandboxed frame has an opaque origin, including for sibling URLs.
    // Only the validated static assets above can be read by anonymous CORS
    // requests. No credentialed CORS, preflight, or HTML exception.
    const mode = request.headers.get("sec-fetch-mode");
    const anonymous =
      request.headers.get("origin") === "null" &&
      (!mode || mode === "cors") &&
      !request.headers.has("cookie") &&
      !request.headers.has("authorization");
    const extra = anonymous
      ? { ...PREVIEW_HEADERS, "Access-Control-Allow-Origin": "null", Vary: "Origin, Sec-Fetch-Mode" }
      : PREVIEW_HEADERS;
    const response = streamFile(filePath, opened, contentType, request.headers, false, extra, file);
    if (response.body) file = undefined; // FileHandle.createReadStream closes it on end or cancellation.
    return response;
  } catch {
    return notFound();
  } finally {
    await file?.close();
  }
}
