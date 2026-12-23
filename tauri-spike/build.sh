#!/bin/bash
# Builds the spike into tauri-spike/out/Kajok Tauri Spike.app, for the processor of this Mac.
# CORE and ADB take a krajok-core and an adb that are there already; otherwise the core is built, and adb is dev/mac-<arch>/adb.
set -euo pipefail
cd "$(dirname "$0")"
arch=$(uname -m); short=$([ "$arch" = arm64 ] && echo arm64 || echo x64)
adb=${ADB:-../dev/mac-$short/adb}
[ -f "$adb" ] || { echo "ไม่พบ $adb: รัน dev/build-mac.sh ก่อน หรือใส่ ADB=<ไฟล์>" >&2; exit 1; }
if [ -z "${CORE:-}" ]; then (cd ../core && cargo build --release); CORE=../core/target/release/krajok-core; fi
cargo build --release
app="out/Kajok Tauri Spike.app"
rm -rf "$app"; mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/release/kajok-tauri-spike "$app/Contents/MacOS/"
cp "$CORE" "$app/Contents/Resources/krajok-core"
cp ../dev/icon.icns ../THIRD_PARTY.txt "$app/Contents/Resources/"
if [ "$(lipo -archs "$adb" | wc -w)" -gt 1 ]; then lipo "$adb" -thin "$arch" -output "$app/Contents/Resources/adb"; else cp "$adb" "$app/Contents/Resources/adb"; fi
cp Info.plist "$app/Contents/Info.plist"
for f in krajok-core adb; do codesign --force --sign - "$app/Contents/Resources/$f"; done
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
du -sh "$app"
