#!/bin/bash
# Run after CLAUDE_DESKTOP_BUILD=1 npm run build.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname)" == Darwin && -f .next/standalone/server.js ]] || {
  echo "Requires macOS and a Next.js standalone build" >&2
  exit 1
}
export COPYFILE_DISABLE=1
arch="$(node -p process.arch)"
case "$arch" in
  arm64) sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14; target=arm64 ;;
  x64) sha=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272; target=x86_64 ;;
  *) exit 1 ;;
esac
out="$PWD/build/macos"
mkdir -p "$out"
nodeName="node-v24.24.0-darwin-$arch"
archive="$out/$nodeName.tar.gz"
if [[ ! -f "$archive" ]]; then
  curl -fsSL --retry 2 "https://nodejs.org/dist/v24.24.0/$nodeName.tar.gz" -o "$archive.download"
  mv "$archive.download" "$archive"
fi
[[ "$(shasum -a 256 "$archive" | cut -c 1-64)" == "$sha" ]] || {
  echo "Node archive checksum mismatch" >&2
  exit 1
}
version="$(node -p 'require("./package.json").version')"
id=local.claudecodeweb.menubar
stage="$(mktemp -d "$out/stage.XXXXXXXX")"
app="$stage/Claude Code Web.app"
resources="$app/Contents/Resources"
runtime="$resources/runtime"
mkdir -p "$app/Contents/MacOS" "$resources" "$runtime"
swiftc -O -target "$target-apple-macosx14.0" packaging/macos/main.swift -o "$app/Contents/MacOS/ClaudeCodeWeb"
iconRoot="$(mktemp -d "$out/icon.XXXXXXXX")"
# The .app is an advertised output. Only remove this run's transient iconset.
cleanup_iconset() {
  node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true,force:true})' "$iconRoot"
}
trap cleanup_iconset EXIT
icons="$iconRoot/Claude.iconset"
mkdir "$icons"
swift packaging/macos/icon.swift "$icons"
iconutil -c icns "$icons" -o "$resources/Claude.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleIconFile</key><string>Claude.icns</string>
<key>CFBundleName</key><string>Claude Code Web</string>
<key>CFBundleExecutable</key><string>ClaudeCodeWeb</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
tar -xzf "$archive" --strip-components 1 -C "$resources" "$nodeName/bin/node" "$nodeName/LICENSE"
mv "$resources/LICENSE" "$resources/NODE-LICENSE"
cp LICENSE NOTICE.md "$resources/"
# Never embed an environment file, CLI, session history or build cache.
# File tracing can include Git metadata, even inside earlier macOS stages.
rsync -a --safe-links --exclude='.git' --exclude='/build/' --exclude='.env*' --exclude='.claude*' --exclude='/.next/cache/' \
  --exclude='claude-agent-sdk-darwin-*' --exclude='claude-agent-sdk-linux-*' \
  --exclude='claude-agent-sdk-win32-*' .next/standalone/ "$runtime/"
rsync -a --safe-links --exclude='.env*' .next/static/ "$runtime/.next/static/"
rsync -a --safe-links --exclude='.env*' public/ "$runtime/public/"
# Native bindings and SDK lazy imports aren't always included by Next tracing.
rsync -a --safe-links node_modules/@anthropic-ai/claude-agent-sdk/ "$runtime/node_modules/@anthropic-ai/claude-agent-sdk/"
mkdir -p "$runtime/node_modules/node-pty/prebuilds"
rsync -a --safe-links node_modules/node-pty/prebuilds/darwin-"$arch"/ "$runtime/node_modules/node-pty/prebuilds/darwin-$arch/"
chmod +x "$runtime/node_modules/node-pty/prebuilds/darwin-$arch/spawn-helper"
(
  cd "$runtime"
  "$resources/bin/node" --input-type=module -e '
    import "next"
    import { spawn } from "node-pty"
    import { query } from "@anthropic-ai/claude-agent-sdk"
    if (typeof query !== "function" || typeof spawn !== "function") process.exit(1)
  '
)
if [[ -d "$runtime/build" || -n "$(find "$resources" \( -name .git -o -name '.env*' -o -name .claude \) -print -quit)" ]]; then
  echo "Unexpected development or configuration files in application resources" >&2
  exit 1
fi
codesign --force --sign - "$app"
codesign --verify --strict "$app"
pkg="$out/Claude-Code-Web-$version-$arch.pkg"
pkgbuild --analyze --root "$stage" "$out/components.plist"
plutil -replace 0.BundleIsRelocatable -bool false "$out/components.plist"
pkgbuild --root "$stage" --component-plist "$out/components.plist" --identifier "$id.pkg" \
  --version "$version" --install-location /Applications --ownership recommended "$pkg"
echo "App: $app"
shasum -a 256 "$pkg"
