// HTML preview tokens cover static resources under the opened page’s own folder.
// They expire after 30 idle minutes or when the server restarts.
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { parse } from "parse5";
import { getWebAssetMime, HTML_PREVIEW_MAX_BYTES } from "./file-types";
import { injectSandboxedHtmlPolyfill } from "./html-sandbox-polyfill";
import { HTML_PREVIEW_PICK_SCRIPT, tagHtmlSourceLines } from "./html-preview-pick";
import { HTML_PREVIEW_PATH_PREFIX } from "./html-preview-sandbox";
import { hasWindowsStreamSegment, isPathWithinRoots, resolveRealRoots } from "./path-security";

/** Grant and read must agree even when the requested name is an alias. */
export function htmlEntryError(realFile: string, stat: fs.Stats) {
  if (!stat.isFile() || getWebAssetMime(realFile) !== "text/html")
    return { status: 400, error: "Not an HTML file" };
  const name = path.basename(realFile);
  if (stat.nlink !== 1 || name.startsWith(".") || name.includes("\\"))
    return { status: 403, error: "Preview requires a visible, single-link HTML file" };
  if (stat.size > HTML_PREVIEW_MAX_BYTES) return { status: 413, error: "HTML preview exceeds 10 MiB" };
  return null;
}

const GRANT_IDLE_MS = 30 * 60_000;
const MAX_GRANTS = 200;

export interface HtmlPreviewGrant {
  token: string;
  /** Canonical folder the token may read. */
  root: string;
  /** Canonical folder of the HTML file the grant was made for. */
  entryDir: string;
  expiresAt: number;
}

declare global {
  // Survives Next.js hot reload, like the other per-process registries.
  var __claudeWebHtmlPreviewGrants: Map<string, HtmlPreviewGrant> | undefined;
}

function grants(): Map<string, HtmlPreviewGrant> {
  globalThis.__claudeWebHtmlPreviewGrants ??= new Map();
  return globalThis.__claudeWebHtmlPreviewGrants;
}

// Map order is the eviction order: a grant used again moves to the end.
function touch(grant: HtmlPreviewGrant, now: number): void {
  grant.expiresAt = now + GRANT_IDLE_MS;
  const map = grants();
  map.delete(grant.token);
  map.set(grant.token, grant);
}

/** The token for reading `root` on behalf of an HTML file in `entryDir`. */
export function grantHtmlPreview(root: string, entryDir: string, now = Date.now()): string {
  const map = grants();
  for (const [token, grant] of map) {
    if (grant.expiresAt <= now) map.delete(token);
  }
  for (const grant of map.values()) {
    if (grant.root === root && grant.entryDir === entryDir) {
      touch(grant, now);
      return grant.token;
    }
  }
  while (map.size >= MAX_GRANTS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  const grant: HtmlPreviewGrant = {
    token: crypto.randomBytes(24).toString("base64url"),
    root,
    entryDir,
    expiresAt: now + GRANT_IDLE_MS,
  };
  map.set(grant.token, grant);
  return grant.token;
}

export function lookupHtmlPreview(token: string, now = Date.now()): HtmlPreviewGrant | null {
  const grant = grants().get(token);
  if (!grant) return null;
  if (grant.expiresAt <= now) {
    grants().delete(token);
    return null;
  }
  touch(grant, now);
  return grant;
}

function realHome(): string | null {
  try {
    return fs.realpathSync(os.homedir());
  } catch {
    return null;
  }
}

/** Check the project boundary, then give the page only its own directory. */
export function htmlPreviewRoot(
  realFile: string,
  allowedRoots: Set<string>,
  home = realHome(),
): string | null {
  const own = path.dirname(realFile);
  if (home !== null && isPathWithinRoots(home, new Set([own]))) return null;
  if (own.split(path.sep).some((segment) => segment.toLowerCase() === ".git")) return null;
  return isPathWithinRoots(realFile, resolveRealRoots(allowedRoots)) ? own : null;
}

function relativeSegments(root: string, target: string): string[] {
  const relative = path.relative(root, target);
  return relative ? relative.split(path.sep) : [];
}

function sameSegment(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Whether a path below the root names a dot entry the grant does not cover.
 * Inside the HTML file's own folder, the dot folders on the way to it are
 * covered (a report written to `.claude/out/` loads its own `style.css`); outside
 * it they are not (`.claude/mcp.json` beside it, `~/.claude/agent/auth.json` above a
 * package's docs page), any other dot segment never is, and `.git` never is.
 */
function isHiddenBelowRoot(segments: string[], entrySegments: string[]): boolean {
  let shared = 0;
  while (
    shared < segments.length &&
    shared < entrySegments.length &&
    sameSegment(segments[shared], entrySegments[shared])
  )
    shared++;
  const inEntryDir = shared === entrySegments.length;
  return segments.some(
    (segment, index) =>
      segment.toLowerCase() === ".git" || (segment.startsWith(".") && !(inEntryDir && index < shared)),
  );
}

/**
 * The canonical file a preview request names, or null when the grant does not
 * cover it: a `..`, an empty or separator-bearing segment, a dot entry, or a
 * link that leads out of the root.
 */
export function resolveHtmlPreviewFile(grant: HtmlPreviewGrant, segments: string[]): string | null {
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || /[\\/\0]/.test(segment)) return null;
  }
  const lexical = path.join(grant.root, ...segments);
  if (!isPathWithinRoots(lexical, new Set([grant.entryDir])) || hasWindowsStreamSegment(lexical)) return null;
  const entrySegments = relativeSegments(grant.root, grant.entryDir);
  if (isHiddenBelowRoot(segments, entrySegments)) return null;
  let real: string;
  try {
    real = fs.realpathSync(lexical);
  } catch {
    return null;
  }
  if (!isPathWithinRoots(real, new Set([grant.entryDir]))) return null;
  if (isHiddenBelowRoot(relativeSegments(grant.root, real), entrySegments)) return null;
  return real;
}

/** The preview URL of a file inside a grant's root. */
export function htmlPreviewUrl(token: string, root: string, realFile: string): string {
  const segments = relativeSegments(root, realFile).map(encodeURIComponent);
  return `${HTML_PREVIEW_PATH_PREFIX}${token}/${segments.join("/")}`;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

interface HeadNode {
  tagName?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: HeadNode[];
}

/**
 * The encoding a page's `<meta>` declares, as the header has to spell it. A
 * browser obeys the header to the letter but reads a `<meta>` by other rules:
 * one that says UTF-16 means UTF-8 (the tag was just read as ASCII), and
 * `x-user-defined` means windows-1252. parse5 finds the tag, so one in a
 * comment or a script, or a description that mentions `charset=`, is none.
 */
function declaredCharset(head: string): string | null {
  const visit = (node: HeadNode): string | null => {
    if (node.tagName === "meta") {
      const attribute = (name: string) => node.attrs?.find((attr) => attr.name === name)?.value;
      const label = (
        attribute("charset") ??
        (attribute("http-equiv")?.trim().toLowerCase() === "content-type"
          ? /charset\s*=\s*["']?\s*([^\s;"']+)/i.exec(attribute("content") ?? "")?.[1]
          : undefined)
      )?.trim();
      if (label && /^[A-Za-z0-9._:-]+$/.test(label)) return headerCharset(label);
    }
    for (const child of node.childNodes ?? []) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return visit(parse(head) as unknown as HeadNode);
}

function headerCharset(label: string): string {
  if (label.toLowerCase() === "x-user-defined") return "windows-1252";
  try {
    return new TextDecoder(label).encoding.startsWith("utf-16") ? "utf-8" : label;
  } catch {
    return "utf-8";
  }
}

/** A BOM wins over a declared encoding, with UTF-8 preferred for unlabelled text. */
function htmlPreviewCharset(bytes: Buffer): string {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  const declared = declaredCharset(bytes.subarray(0, 1024).toString("latin1"));
  if (declared) return declared;
  try {
    UTF8.decode(bytes);
    return "utf-8";
  } catch {
    return "windows-1252";
  }
}

/** Parse and serve the same Unicode text, including for UTF-16 and legacy input.
 * Otherwise the browser may see navigation tags that the server never parsed. */
export function htmlPreviewPage(bytes: Buffer, entryUrl: URL, assets: string): Buffer {
  const html = new TextDecoder(htmlPreviewCharset(bytes)).decode(bytes);
  const tagged = tagHtmlSourceLines(html, entryUrl, assets);
  return Buffer.from(injectSandboxedHtmlPolyfill(tagged, HTML_PREVIEW_PICK_SCRIPT));
}
