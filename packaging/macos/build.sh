#!/bin/bash
# Run after CLAUDE_DESKTOP_BUILD=1 npm run build.
set -euo pipefail
cd "$(dirname "$0")/../.."
verify_stage=0
zip_only=0
case "${1:-}" in
  --verify-stage) verify_stage=1 ;;
  --zip) zip_only=1 ;;
  "") ;;
  *) echo "Usage: packaging/macos/build.sh [--verify-stage|--zip]" >&2; exit 2 ;;
esac
if [[ "$zip_only" == 1 && -n "${CLAUDE_WEB_CANDIDATE:-}" ]]; then
  echo "Public ZIP builds cannot carry a local candidate label" >&2
  exit 2
fi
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
verify_root=""
iconRoot=""
cleanup() {
  if [[ -n "$iconRoot" ]]; then node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true,force:true})' "$iconRoot"; fi
  if [[ -n "$verify_root" ]]; then node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true,force:true})' "$verify_root"; fi
}
trap cleanup EXIT
out="$PWD/build/macos"
if [[ "$verify_stage" == 1 ]]; then
  verify_root="$(mktemp -d "${TMPDIR:-/tmp}/claude-stage-mac.XXXXXXXX")"
  out="$verify_root"
fi
mkdir -p "$out"
nodeName="node-v24.24.0-darwin-$arch"
archive="$out/$nodeName.tar.gz"
if [[ "$verify_stage" == 1 && -f "$PWD/build/macos/$nodeName.tar.gz" ]]; then
  archive="$PWD/build/macos/$nodeName.tar.gz"
fi
if [[ ! -f "$archive" ]]; then
  curl -fsSL --retry 2 "https://nodejs.org/dist/v24.24.0/$nodeName.tar.gz" -o "$archive.download"
  mv "$archive.download" "$archive"
fi
[[ "$(shasum -a 256 "$archive" | cut -c 1-64)" == "$sha" ]] || {
  echo "Node archive checksum mismatch" >&2
  exit 1
}
version="$(node -p 'require("./package.json").version')"
id=io.github.doubyoungle.doubydesk
stage="$(mktemp -d "$out/stage.XXXXXXXX")"
app="$stage/Douby Desk.app"
resources="$app/Contents/Resources"
runtime="$resources/runtime"
mkdir -p "$app/Contents/MacOS" "$resources" "$runtime"
swiftc -O -target "$target-apple-macosx14.0" packaging/macos/main.swift -o "$app/Contents/MacOS/DoubyDesk"
iconRoot="$(mktemp -d "$out/icon.XXXXXXXX")"
icons="$iconRoot/DoubyDesk.iconset"
mkdir "$icons"
swift packaging/macos/icon.swift "$icons"
iconutil -c icns "$icons" -o "$resources/DoubyDesk.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleIconFile</key><string>DoubyDesk.icns</string>
<key>CFBundleName</key><string>Douby Desk</string>
<key>CFBundleExecutable</key><string>DoubyDesk</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
candidate=""
if [[ -n "${CLAUDE_WEB_CANDIDATE:-}" ]]; then
  [[ "$CLAUDE_WEB_CANDIDATE" =~ ^RC[1-9][0-9]*$ ]] || exit 2
  candidate="-$CLAUDE_WEB_CANDIDATE"
  plutil -insert ClaudeWebCandidate -string "$CLAUDE_WEB_CANDIDATE" "$app/Contents/Info.plist"
fi
plutil -lint "$app/Contents/Info.plist"
tar -xzf "$archive" --strip-components 1 -C "$resources" "$nodeName/bin/node" "$nodeName/LICENSE"
mv "$resources/LICENSE" "$resources/NODE-LICENSE"
cp LICENSE NOTICE.md "$resources/"
# Like pi-web, omit the native image optimizer only when the actual build
# disables that endpoint. Keep Next's own JS and the build-time dependencies.
node -e '
  const {config} = require("./.next/standalone/.next/required-server-files.json");
  if (config.images?.unoptimized !== true || require("./package.json").dependencies.sharp)
    throw Error("Review native image dependencies before packaging");
'
# Never embed an environment file, CLI, session history or build cache.
# File tracing can include Git metadata, even inside earlier macOS stages.
rsync -a --safe-links --exclude='.git' --exclude='/build/' --exclude='.env*' --exclude='.claude*' --exclude='/.next/cache/' \
  --exclude='/node_modules/sharp/' --exclude='/node_modules/@img/sharp-*' --exclude='/node_modules/@img/colour/' \
  --exclude='claude-agent-sdk-darwin-*' --exclude='claude-agent-sdk-linux-*' \
  --exclude='claude-agent-sdk-win32-*' .next/standalone/ "$runtime/"
rsync -a --safe-links --exclude='.env*' .next/static/ "$runtime/.next/static/"
rsync -a --safe-links --exclude='.env*' public/ "$runtime/public/"
cp packaging/macos/desktop-lifetime.mjs "$runtime/"
# Native bindings and SDK lazy imports aren't always included by Next tracing.
rsync -a --safe-links node_modules/@anthropic-ai/claude-agent-sdk/ "$runtime/node_modules/@anthropic-ai/claude-agent-sdk/"
mkdir -p "$runtime/node_modules/node-pty/prebuilds"
rsync -a --safe-links node_modules/node-pty/prebuilds/darwin-"$arch"/ "$runtime/node_modules/node-pty/prebuilds/darwin-$arch/"
chmod +x "$runtime/node_modules/node-pty/prebuilds/darwin-$arch/spawn-helper"
node packaging/macos/copy-notices.mjs "$resources"
for notice in next/license.md node-pty/LICENSE react/LICENSE @anthropic-ai/claude-agent-sdk/LICENSE.md; do
  cmp "node_modules/$notice" "$resources/ThirdPartyNotices/$notice"
done
(
  cd "$runtime"
  "$resources/bin/node" --input-type=module -e '
    import "next"
    import { spawn } from "node-pty"
    import { query } from "@anthropic-ai/claude-agent-sdk"
    if (typeof query !== "function" || typeof spawn !== "function") process.exit(1)
  '
)
if [[ -d "$runtime/build" || -n "$(find "$resources" \( -name .git -o -name '.env*' -o -name '.claude*' \) -print -quit)" ]]; then
  echo "Unexpected development or configuration files in application resources" >&2
  exit 1
fi
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
if [[ "$zip_only" == 1 || "$verify_stage" == 1 ]]; then
  zip="Douby-Desk-macos-$arch.zip"
  ditto -c -k --norsrc --keepParent "$app" "$iconRoot/$zip"
  if [[ "$verify_stage" == 1 ]]; then
    ditto -x -k "$iconRoot/$zip" "$iconRoot/unpacked"
    app="$iconRoot/unpacked/Douby Desk.app"
    node packaging/macos/smoke.mjs "$app"
    codesign --verify --deep --strict "$app"
    echo "macOS desktop ZIP staging and runtime verification passed"
  else
    node packaging/macos/verify-package.mjs "$iconRoot/$zip"
    mv "$iconRoot/$zip" "$out/$zip"
    (cd "$out" && shasum -a 256 "$zip" | tee "$zip.sha256")
  fi
  exit 0
fi
node packaging/macos/smoke.mjs "$app"
codesign --verify --deep --strict "$app"
pkg="$out/Douby-Desk-$version$candidate-$arch.pkg"
pkgbuild --analyze --root "$stage" "$out/components.plist"
plutil -replace 0.BundleIsRelocatable -bool false "$out/components.plist"
pkgbuild --root "$stage" --component-plist "$out/components.plist" --identifier "$id.pkg" \
  --version "$version" --install-location /Applications --ownership recommended "$pkg"
echo "App: $app"
shasum -a 256 "$pkg"
