// Run from the matching source tree, only on a trusted, locally built package.
// This executes the extracted runtime. It does not install or assess notarization.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const [, , input, candidate] = process.argv;
assert.equal(process.platform, "darwin");
assert(input && /^RC[1-9]\d*$/.test(candidate), "Usage: node packaging/macos/verify-package.mjs <local.pkg> RC<number>");
const pkg = resolve(input);
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const id = "local.claudecodeweb.menubar";
const target = process.arch === "x64" ? "x86_64" : process.arch;
const temp = mkdtempSync(join(tmpdir(), "ccw-pkg-"));
const run = (tool, ...args) => execFileSync(tool, args, { encoding: "utf8" }).trim();
const entries = dir => readdirSync(dir, { recursive: true, withFileTypes: true });
const pathOf = file => join(file.parentPath, file.name);
try {
  const expanded = join(temp, "expanded");
  run("pkgutil", "--expand-full", pkg, expanded);
  const info = attr => run("xmllint", "--nonet", "--xpath", "string(/pkg-info/@" + attr + ")", join(expanded, "PackageInfo"));
  assert.equal(info("install-location"), "/Applications");
  assert.equal(info("identifier"), id + ".pkg");
  assert.equal(info("version"), version);
  assert.equal(info("relocatable"), "false");
  assert(!existsSync(join(expanded, "Scripts")));
  const payload = join(expanded, "Payload");
  assert.deepEqual(readdirSync(payload), ["Claude Code Web.app"]);
  const app = join(payload, "Claude Code Web.app");
  const contents = join(app, "Contents");
  const resources = join(contents, "Resources");
  const runtime = join(resources, "runtime");
  const plist = key => run("plutil", "-extract", key, "raw", join(contents, "Info.plist"));
  assert.equal(plist("CFBundleIdentifier"), id);
  assert.equal(plist("CFBundleShortVersionString"), version);
  assert.equal(plist("CFBundleVersion"), version);
  assert.equal(plist("ClaudeWebCandidate"), candidate);
  assert.equal(plist("LSMinimumSystemVersion"), "14.0");
  run("codesign", "--verify", "--deep", "--strict", app);

  const required = JSON.parse(readFileSync(join(runtime, ".next/required-server-files.json"), "utf8"));
  assert.equal(required.config.experimental.isrFlushToDisk, false);
  for (const file of required.files) assert(existsSync(join(runtime, file)), file);
  const assets = entries("public").filter(f => f.isFile()).map(pathOf);
  for (const asset of assets) assert(readFileSync(join(runtime, asset)).equals(readFileSync(asset)), asset);
  for (const file of ["LICENSE", "NOTICE.md", "NODE-LICENSE", "ThirdPartyNotices/next/license.md",
    "ThirdPartyNotices/node-pty/LICENSE", "ThirdPartyNotices/@anthropic-ai/claude-agent-sdk/README.md"]) {
    assert(statSync(join(resources, file)).size > 0, file);
  }

  const forbidden = /^(?:\.git|\.env.*|\.claude.*|\.npmrc|.*\.jsonl|claude-agent-sdk-(?:darwin|linux|win32)-.*)$/i;
  const home = homedir() + "/";
  const native = [];
  for (const entry of entries(contents)) {
    const file = pathOf(entry);
    const name = relative(contents, file);
    assert(!entry.isSymbolicLink() && !forbidden.test(entry.name), name);
    if (!entry.isFile()) continue;
    // The app includes a /claude route directory, never the CLI executable.
    assert(!/^claude(?:\.exe)?$/i.test(entry.name), name);
    assert(!readFileSync(file).includes(home), "Builder home in " + name);
    if (!/\.(node|dylib)$/.test(file) && !(statSync(file).mode & 0o111)) continue;
    if (!run("file", "-b", file).includes("Mach-O")) continue;
    run("lipo", "-verify_arch", target, file);
    run("codesign", "--verify", "--strict", file);
    native.push(name);
  }
  for (const binary of ["MacOS/ClaudeCodeWeb", "Resources/bin/node", "/pty.node", "/spawn-helper"]) {
    assert(native.some(name => name.endsWith(binary)), binary);
  }
  console.log({ version, candidate, target, native, assets: assets.length, required: required.files.length });
  execFileSync(process.execPath, ["packaging/macos/smoke.mjs", app], { stdio: "inherit" });
  run("codesign", "--verify", "--deep", "--strict", app);
  console.log("Local payload verified. Developer ID, notarization and installation are separate checks.");
  console.log(run("shasum", "-a", "256", pkg));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
