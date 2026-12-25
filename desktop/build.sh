#!/bin/bash
# Builds Kajok on Tauri for a Mac into desktop/out/Kajok - Mirror.app, for the processor of this Mac.
#   desktop/build.sh [arm64|x64]        for that processor
#   desktop/build.sh --zip [arm64|x64]  also out/Kajok-Tauri-<version>-mac-<arch>.zip, as a release has it
# CORE and ADB take a krajok-core and an adb that are there already; otherwise the core is built, and adb is dev/mac-<arch>/adb.
set -euo pipefail
cd "$(dirname "$0")"
zip=0 short=$([ "$(uname -m)" = arm64 ] && echo arm64 || echo x64)
for a in "$@"; do case $a in arm64|x64) short=$a ;; --zip) zip=1 ;; *) echo "ไม่รู้จัก: $a (ใช้ arm64, x64 หรือ --zip)" >&2; exit 2 ;; esac; done
if [ $short = arm64 ]; then arch=arm64 target=aarch64-apple-darwin; else arch=x86_64 target=x86_64-apple-darwin; fi
adb=${ADB:-../dev/mac-$short/adb}
[ -f "$adb" ] || { echo "ไม่พบ $adb: รัน dev/build-mac.sh ก่อน หรือใส่ ADB=<ไฟล์>" >&2; exit 1; }
if [ -z "${CORE:-}" ]; then (cd ../core && cargo build --release --target $target); CORE=../core/target/$target/release/krajok-core; fi
cargo build --release --target $target
app="out/Kajok - Mirror.app"
rm -rf "$app"; mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/$target/release/kajok "$app/Contents/MacOS/"
cp "$CORE" "$app/Contents/Resources/krajok-core"
cp ../dev/icon.icns ../THIRD_PARTY.txt "$app/Contents/Resources/"
if [ "$(lipo -archs "$adb" | wc -w)" -gt 1 ]; then lipo "$adb" -thin "$arch" -output "$app/Contents/Resources/adb"; else cp "$adb" "$app/Contents/Resources/adb"; fi
cp Info.plist "$app/Contents/Info.plist"
for f in krajok-core adb; do codesign --force --sign - "$app/Contents/Resources/$f"; done
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
for f in MacOS/kajok Resources/krajok-core Resources/adb; do [ "$(lipo -archs "$app/Contents/$f")" = $arch ] || { echo "$f ไม่ใช่ของ $arch" >&2; exit 1; }; done
for f in MacOS/kajok Resources/krajok-core; do # a library by @rpath and nowhere to look for it: macOS would end the program as it starts
  if otool -L "$app/Contents/$f" | grep -q '@rpath/' && ! otool -l "$app/Contents/$f" | grep -q LC_RPATH; then echo "$f เปิดไม่ขึ้น: ไม่มี rpath" >&2; exit 1; fi
done
du -sh "$app"
if [ $zip = 1 ]; then
  z="out/Kajok-Tauri-$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)-mac-$short.zip" # the name that `own_file` in src/host.rs looks for
  rm -f "$z"; ditto -c -k --sequesterRsrc --keepParent "$app" "$z"; ls -l "$z"
fi
