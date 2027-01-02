// Build the Windows app and installer:
//   build/windows/Claude-Code-Web-Setup-<version>-<arch>.exe
// and a portable zip beside it. Run from the repository root with:
//
//   npm run package:win
//
// Needs Node.js + npm (for the Next.js build), Inno Setup (ISCC.exe, e.g.
// scoop-install inno-setup), and the .NET Framework 4.8 C# compiler that ships
// with Windows 10/11 (or a Visual Studio Build Tools install). Stop dev servers
// before running because the Next.js build writes .next.
import { stageWindowsPty } from "./stage-pty.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const pkg = JSON.parse(fs.readFileSync(join(repo, "package.json"), "utf8"));
const version = pkg.version;
const arch = process.env.ARCH || process.arch;
assert.ok(["x64", "arm64"].includes(arch), "ARCH must be x64 or arm64");
assert.equal(process.platform, "win32", "The Windows installer must be built on Windows");
const mode = process.argv[2];
assert.ok(process.argv.length <= 3 && [undefined, "--verify-stage"].includes(mode),
  "Usage: node packaging/windows/build.mjs [--verify-stage]");
const verifyStage = mode === "--verify-stage";
if (process.env.CCW_WINDOWS_LONG_TEST) {
  assert.ok(verifyStage, "CCW_WINDOWS_LONG_TEST requires --verify-stage");
  assert.match(process.env.CCW_WINDOWS_LONG_TEST, /^(5\.1|7)$/);
}
if (verifyStage) {
  assert.equal(arch, process.arch, "Native Node architecture required for staging verification");
}

const NODE_VERSION = "24.24.0";
const NODE_SHA256 = {
  x64: "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
  arm64: "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
};
const temporaryOutput = verifyStage ? fs.mkdtempSync(join(tmpdir(), "claude-stage-win-")) : undefined;
const outDir = temporaryOutput ?? join(repo, "build", "windows");
const workDir = join(outDir, "work-" + arch);
const cacheDir = join(outDir, "cache");
const stageDir = join(workDir, "stage");
const appRoot = join(stageDir, "Claude Code Web");
const payload = join(appRoot, "payload");
const nodeDir = join(payload, "node");
const runtime = join(payload, "runtime");

function log(message) {
  console.log("==> " + message);
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function findOnPath(name) {
  const result = spawnSync("where.exe", [name], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) return null;
  const first = result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first || null;
}

function findCompiler() {
  const windir = process.env.WINDIR || process.env.SystemRoot || "C:\\Windows";
  const candidates = [
    join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) {
    throw new Error("找不到 .NET Framework 4.8 C# 编译器 (csc.exe)。请安装 Windows 的 .NET Framework 4.8 或 Visual Studio Build Tools。");
  }
  return { csc: found, framework: dirname(found) };
}

function findIscc() {
  const home = process.env.USERPROFILE || "";
  const candidates = [
    process.env.ISCC,
    join(home, "scoop", "shims", "ISCC.exe"),
    join(home, "scoop", "apps", "inno-setup", "current", "ISCC.exe"),
    "C:\\Program Files (x86)\\Inno Setup 7\\ISCC.exe",
    "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
    "C:\\Program Files\\Inno Setup 7\\ISCC.exe",
    "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
    findOnPath("ISCC.exe"),
  ].filter(Boolean);
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) {
    throw new Error("找不到 Inno Setup 编译器 ISCC.exe。请先运行 scoop-install inno-setup，或设置环境变量 ISCC 指向 ISCC.exe。");
  }
  return found;
}

async function download(url, target) {
  log("Download " + url);
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error("Download failed (" + response.status + "): " + url);
  const bytes = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(target + ".download", bytes);
  fs.renameSync(target + ".download", target);
}

function extractZip(archive, destination) {
  const tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  if (fs.existsSync(tar)) {
    execFileSync(tar, ["-xf", archive, "-C", destination], { stdio: "inherit" });
    return;
  }
  const seven = findOnPath("7z.exe") || join(process.env.USERPROFILE || "", "scoop", "shims", "7z.exe");
  if (!fs.existsSync(seven)) throw new Error("No tar.exe or 7z.exe to extract " + archive);
  execFileSync(seven, ["x", "-y", "-o" + destination, archive], { stdio: "inherit" });
}

function normalizeRelative(from, file) {
  return relative(from, file).replace(/\\/g, "/");
}

function copyStandalone() {
  const standalone = join(repo, ".next", "standalone");
  assert.ok(fs.existsSync(join(standalone, "server.js")), "Run the CLAUDE_DESKTOP_BUILD=1 Next.js build first (.next/standalone/server.js missing)");
  const target = runtime;
  fs.mkdirSync(target, { recursive: true });
  const skipPrefixes = ["build", ".git", ".next/cache"];
  fs.cpSync(standalone, target, {
    recursive: true,
    force: true,
    dereference: false,
    filter(source) {
      const rel = normalizeRelative(standalone, source);
      if (!rel) return true;
      const base = rel.split("/").pop();
      if (base === ".git" || base.startsWith(".env") || base.startsWith(".claude")) return false;
      if (skipPrefixes.some((prefix) => rel === prefix || rel.startsWith(prefix + "/"))) return false;
      if (/^node_modules\/@anthropic-ai\/claude-agent-sdk-(darwin|linux|win32)-/.test(rel)) return false;
      if (rel.startsWith("node_modules/node-pty/prebuilds/")) {
        const rest = rel.slice("node_modules/node-pty/prebuilds/".length);
        const platform = rest.split("/")[0];
        if (platform !== "win32-" + arch) return false;
      }
      if (rel.includes("/prebuilds/")) {
        const after = rel.slice(rel.indexOf("/prebuilds/") + "/prebuilds/".length);
        const platform = after.split("/")[0];
        if (/^(darwin|linux|win32)-/.test(platform) && platform !== "win32-" + arch) return false;
      }
      return true;
    },
  });
  // Native bindings and SDK lazy imports aren't always included by Next tracing.
  const sdkSource = join(repo, "node_modules", "@anthropic-ai", "claude-agent-sdk");
  const sdkTarget = join(target, "node_modules", "@anthropic-ai", "claude-agent-sdk");
  fs.rmSync(sdkTarget, { recursive: true, force: true });
  fs.mkdirSync(dirname(sdkTarget), { recursive: true });
  fs.cpSync(sdkSource, sdkTarget, { recursive: true, force: true, dereference: false });
  const ptySource = join(repo, "node_modules", "node-pty");
  const ptyTarget = join(target, "node_modules", "node-pty");
  stageWindowsPty(ptySource, ptyTarget, arch);
  const staticSource = join(repo, ".next", "static");
  const staticTarget = join(target, ".next", "static");
  fs.mkdirSync(dirname(staticTarget), { recursive: true });
  fs.cpSync(staticSource, staticTarget, {
    recursive: true,
    force: true,
    dereference: false,
    filter(source) {
      const rel = normalizeRelative(staticSource, source);
      const base = rel.split("/").pop();
      return !(base === ".env" || (base && base.startsWith(".env")));
    },
  });
  const publicSource = join(repo, "public");
  const publicTarget = join(target, "public");
  fs.mkdirSync(publicTarget, { recursive: true });
  fs.cpSync(publicSource, publicTarget, {
    recursive: true,
    force: true,
    dereference: false,
    filter(source) {
      const rel = normalizeRelative(publicSource, source);
      const base = rel.split("/").pop();
      return !(base === ".env" || (base && base.startsWith(".env")));
    },
  });
}

async function prepareNode() {
  const name = `node-v${NODE_VERSION}-win-${arch}`;
  const archive = join(cacheDir, name + ".zip");
  // Reuse the local package download for offline staging. Verify the
  // temporary copy below, leaving the original build cache untouched.
  const cached = join(repo, "build", "windows", "cache", name + ".zip");
  if (verifyStage && fs.existsSync(cached)) fs.copyFileSync(cached, archive);
  if (!fs.existsSync(archive)) {
    await download(`https://nodejs.org/dist/v${NODE_VERSION}/${name}.zip`, archive);
  }
  const expected = NODE_SHA256[arch];
  const actual = sha256(archive);
  if (actual !== expected) {
    fs.rmSync(archive, { force: true });
    throw new Error(`Node archive checksum mismatch: expected ${expected}, got ${actual}`);
  }
  log(`Node.js v${NODE_VERSION} (${arch}) checksum OK`);
  const extractDir = join(workDir, "node-extract");
  fs.mkdirSync(extractDir, { recursive: true });
  extractZip(archive, extractDir);
  const extracted = join(extractDir, name);
  assert.ok(fs.existsSync(join(extracted, "node.exe")), "node.exe missing in " + extracted);
  fs.mkdirSync(nodeDir, { recursive: true });
  fs.copyFileSync(join(extracted, "node.exe"), join(nodeDir, "node.exe"));
  fs.copyFileSync(join(extracted, "LICENSE"), join(appRoot, "NODE-LICENSE"));
  fs.rmSync(extractDir, { recursive: true, force: true });
}

function compileLauncher() {
  log("Compile Windows tray launcher");
  const { csc, framework } = findCompiler();
  const launcherDir = join(here, "launcher");
  const icon = join(launcherDir, "claude.ico");
  const manifest = join(launcherDir, "app.manifest");
  const source = join(launcherDir, "Program.cs");
  const exe = join(appRoot, "Claude Code Web.exe");
  const args = [
    "/nologo",
    "/target:winexe",
    "/platform:anycpu",
    "/optimize+",
    "/lib:" + framework,
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Windows.Forms.dll",
    "/r:System.Drawing.dll",
    "/win32icon:" + icon,
    "/win32manifest:" + manifest,
    "/out:" + exe,
    source,
    join(launcherDir, "ProcessJob.cs"),
  ];
  execFileSync(csc, args, { cwd: framework, stdio: "inherit" });
  assert.ok(fs.existsSync(exe), "Launcher compilation failed");
  if (verifyStage) {
    const testArgs = args.map(arg => arg.startsWith("/out:") ? "/out:" + join(appRoot, "TrayTest.exe") : arg);
    execFileSync(csc, [
      "/define:LIFECYCLE_TEST;LOGIN_ITEM_TEST", "/main:ClaudeCodeWeb.Program",
      ...testArgs, join(here, "verify-login.cs"),
    ], { cwd: framework, stdio: "inherit" });
  }
  execFileSync(csc, [
    "/nologo", "/target:exe", "/platform:anycpu", "/optimize+",
    "/out:" + join(nodeDir, "TerminalHost.exe"),
    join(launcherDir, "ProcessJob.cs"), join(launcherDir, "TerminalHost.cs"),
  ], { cwd: framework, stdio: "inherit" });
}

function copyNotices() {
  fs.copyFileSync(join(repo, "LICENSE"), join(appRoot, "LICENSE"));
  fs.copyFileSync(join(repo, "NOTICE.md"), join(appRoot, "NOTICE.md"));
  fs.copyFileSync(join(here, "README.md"), join(appRoot, "README-Windows.md"));
}

function verifyStagedTree() {
  const bad = [];
  let longest = 0;
  let longestPath = "";
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      const rel = normalizeRelative(appRoot, full);
      if (entry.name === ".git" || entry.name.startsWith(".env") || entry.name.startsWith(".claude")) {
        bad.push(rel);
      }
      if (/^(windows-terminal-(detach|ui)-check\.mjs|verify-(idle|tree)\.ps1)$/.test(entry.name) ||
          (!verifyStage && entry.name === "TrayTest.exe")) bad.push(rel);
      if (entry.isSymbolicLink()) {
        const destination = relative(appRoot, fs.realpathSync(full));
        if (isAbsolute(destination) || destination === ".." || destination.startsWith(".." + sep)) bad.push(rel);
      }
      if (entry.isDirectory()) walk(full);
      else {
        const fullLength = join("C:\\Users\\Administrator\\AppData\\Local\\Programs\\Claude Code Web", rel).length;
        if (fullLength > longest) {
          longest = fullLength;
          longestPath = rel;
        }
      }
    }
  };
  walk(appRoot);
  if (bad.length) throw new Error("Unexpected payload entries or external links: " + bad.slice(0, 5).join(", "));
  if (!fs.existsSync(join(runtime, "node_modules", "node-pty", "prebuilds", "win32-" + arch, "conpty.node"))) {
    throw new Error("node-pty win32-" + arch + " prebuild is missing");
  }
  log(`Staged tree check OK (longest installed path ~${longest} chars: ${longestPath})`);
  if (longest > 240) {
    console.warn("Warning: an installed path may approach the Windows 260-character limit: " + longestPath);
  }
}

function buildInstaller() {
  log("Build Inno Setup installer");
  const iscc = findIscc();
  const template = fs.readFileSync(join(here, "installer.iss"), "utf8");
  const generated = template
    .replaceAll("__VERSION__", version)
    .replaceAll("__ARCH__", arch)
    .replaceAll("__ARCH_ALLOWED__", arch === "arm64" ? "arm64" : "x64compatible")
    .replaceAll("__ARCH_MODE__", arch === "arm64" ? "arm64" : "x64compatible")
    .replaceAll("__STAGE_DIR__", appRoot.replaceAll("/", "\\"))
    .replaceAll("__OUTPUT_DIR__", outDir.replaceAll("/", "\\"))
    .replaceAll("__ICON_FILE__", join(here, "launcher", "claude.ico").replaceAll("/", "\\"));
  const issPath = join(workDir, "installer.generated.iss");
  fs.writeFileSync(issPath, generated);
  execFileSync(iscc, ["/Qp", issPath], { stdio: "inherit" });
}

function makePortableZip() {
  const seven = findOnPath("7z.exe") || join(process.env.USERPROFILE || "", "scoop", "shims", "7z.exe");
  const zip = join(outDir, `Claude-Code-Web-${version}-${arch}-portable.zip`);
  fs.rmSync(zip, { force: true });
  if (!fs.existsSync(seven)) {
    log("7z not found; skipping portable zip");
    return null;
  }
  log("Create portable zip");
  execFileSync(seven, ["a", "-tzip", "-bso0", "-bsp0", "-mx=7", zip, "Claude Code Web"], {
    cwd: stageDir,
    stdio: "inherit",
  });
  return zip;
}

async function main() {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(appRoot, { recursive: true });

  if (!verifyStage) {
    log("Build Next.js standalone app");
    const nextBin = join(repo, "node_modules", "next", "dist", "bin", "next");
    execFileSync(process.execPath, [nextBin, "build", "--webpack"], {
      cwd: repo,
      env: { ...process.env, CLAUDE_DESKTOP_BUILD: "1" },
      stdio: "inherit",
    });
  }
  assert.ok(fs.existsSync(join(repo, ".next", "standalone", "server.js")), "Next.js standalone output missing");

  await prepareNode();
  log("Copy Next.js runtime");
  copyStandalone();
  copyNotices();
  compileLauncher();
  verifyStagedTree();

  log("Smoke test staged app");
  execFileSync(process.execPath, [join(here, "smoke.mjs"), appRoot], { stdio: "inherit" });

  if (verifyStage) {
    execFileSync(process.execPath, [join(here, "lifecycle.mjs"), appRoot, "--test-menu"], { stdio: "inherit" });
    assert.ok(!fs.existsSync(join(appRoot, "login-write")), "Test tray attempted to change a login item");
    console.log("Windows desktop staging and runtime verification passed");
    return;
  }
  buildInstaller();
  const zip = makePortableZip();
  const installer = join(outDir, `Claude-Code-Web-Setup-${version}-${arch}.exe`);
  assert.ok(fs.existsSync(installer), "Installer was not produced: " + installer);
  console.log("");
  console.log("Installer: " + installer);
  console.log("SHA-256:   " + sha256(installer));
  if (zip && fs.existsSync(zip)) {
    console.log("Portable:  " + zip);
    console.log("SHA-256:   " + sha256(zip));
  }
  console.log("Staged:    " + appRoot);
}

try {
  await main();
} finally {
  if (temporaryOutput) {
    fs.rmSync(temporaryOutput, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 });
  }
}
