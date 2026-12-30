// Next traces server imports. Browser bundles and inlined dependencies need
// notices too, even when their package.json is absent from the traced runtime.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const resources = resolve(process.argv[2]);
const runtime = join(resources, "runtime", "node_modules");
const destination = join(resources, "ThirdPartyNotices");
const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
// Client-side imports from Next's vendored React and browser libraries can
// be bundled by webpack without their manifests being traced either.
const packages = new Set([
  "next/dist/compiled/react", "next/dist/compiled/react-dom", "next/dist/compiled/scheduler",
  "next/dist/compiled/react-server-dom-webpack", "next/dist/compiled/@babel/runtime",
  "next/dist/compiled/web-vitals", "next/dist/compiled/web-vitals-attribution",
]);
for (const [path, entry] of Object.entries(lock)) {
  if (!path.startsWith("node_modules/") || path.includes("/@types/")) continue;
  // Native CLI and build-time binaries are optional. Only include optional
  // modules actually present in this app, not every platform in the lock.
  if (!entry.dev && !entry.optional && !entry.devOptional) packages.add(path.slice("node_modules/".length));
}
for (const file of readdirSync(runtime, { recursive: true, withFileTypes: true })) {
  if (file.isFile() && file.name === "package.json") packages.add(relative(runtime, file.parentPath));
}

const noticePattern = /^(?:licen[cs]es?|notices?|copying|copyright|third-party-notices?)(?:-MPL)?(?:\.(?:md|markdown|txt))?$/i;
let count = 0;
function include(path, source = join("node_modules", path), section) {
  const target = join(destination, path);
  mkdirSync(dirname(target), { recursive: true });
  if (section) {
    const text = readFileSync(source, "utf8").match(section)?.[0];
    if (!text) throw new Error("Missing notice in " + source);
    writeFileSync(target, text.trimEnd() + "\n");
  } else {
    copyFileSync(source, target);
  }
  count++;
}

// These packages omit a separate license file from their npm archives.
// Keep upstream references and version-specific fallback texts in notices/.
const supplemental = new Map([
  ["dingbat-to-unicode@1.0.1", "dingbat-to-unicode.txt"],
  ["format@0.2.2", "format.txt"],
  ["remark-math@6.0.0", "remark-math.txt"],
  ["rehype-katex@7.0.1", "remark-math.txt"],
  ["standardwebhooks@1.1.1", "standardwebhooks.txt"],
]);
const readmeLicenses = new Set(["fastdom", "strictdom", "readable-stream/node_modules/isarray", "highlightjs-vue"]);
const reactMarkers = new Set(["client-only", "next/dist/compiled/client-only", "next/dist/compiled/server-only"]);
for (const name of packages) {
  if (name.split("/").some(part => !/^@?[\w-][\w.-]*$/.test(part))) throw new Error("Invalid module path " + name);
  const source = join("node_modules", name);
  const entry = lock[source];
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  if (entry && entry.version !== manifest.version) throw new Error("Stale dependency " + name);
  const before = count;
  for (const file of readdirSync(source, { withFileTypes: true })) {
    if (!file.isFile()) continue;
    const readme = file.name === "README.md" &&
      (name.startsWith("@img/sharp-libvips-") || name === "@anthropic-ai/claude-agent-sdk");
    if (noticePattern.test(file.name) || readme) include(join(name, file.name));
    if (readmeLicenses.has(name) && /^readme\.md$/i.test(file.name)) {
      include(join(name, "LICENSE.md"), join(source, file.name), /^#{2,3} License\r?\n[\s\S]+/m);
    }
  }
  const extra = supplemental.get(name + "@" + manifest.version);
  if (extra) include(join(name, "LICENSE.txt"), join("packaging/macos/notices", extra));
  if (reactMarkers.has(name)) include(join(name, "LICENSE"), "node_modules/react/LICENSE");
  if (entry && count === before) throw new Error("Missing third-party notice for " + name);
}

// Additional notices carried in distributed files rather than package roots.
if (lock["node_modules/next"].version !== "16.5.1") throw new Error("Review precompiled Next.js notices after upgrading");
include("next/dist/compiled/NOTICE.txt", "packaging/macos/notices/next-compiled.txt");
include("@anthropic-ai/sdk/src/internal/qs/LICENSE.md");
include("tinyexec/dist/LICENSES.txt");
include("dompurify/NOTICE.txt", "node_modules/dompurify/dist/purify.es.mjs", /^\/\*! @license DOMPurify .*?\*\//);
include("pako/NOTICE.txt", "node_modules/pako/lib/zlib/deflate.js", /^\/\/ \(C\) [^\n]+(?:\n\/\/[^\n]*)+/m);
console.log("Bundled third-party notices:", count);
