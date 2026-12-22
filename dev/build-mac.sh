#!/bin/bash
# Builds Krajok for macOS on this Mac, into out/ at the top of the repo.
#   dev/build-mac.sh            both Apple silicon and Intel
#   dev/build-mac.sh arm64      only one of them (arm64 or x64)
#   dev/build-mac.sh --open     opens the app when done (with arm64 or x64, that one)
# Needs: Rust (rustup), Node.js, curl. The first run downloads adb from scrcpy's release and Electron.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD

open_app=0 arches=()
for a in "$@"; do
  case $a in
    arm64|x64) arches+=("$a") ;;
    --open) open_app=1 ;;
    *) echo "ไม่รู้จัก: $a (ใช้ arm64, x64 หรือ --open)" >&2; exit 2 ;;
  esac
done
[ ${#arches[@]} -eq 0 ] && arches=(arm64 x64)

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "ไม่พบ $1: $2" >&2; exit 1; }; }
need cargo 'ติดตั้ง Rust จาก https://rustup.rs'
need rustup 'ติดตั้ง Rust จาก https://rustup.rs'
need node 'ติดตั้ง Node.js จาก https://nodejs.org'
need curl 'ต้องใช้ดาวน์โหลด adb'

triple() { [ "$1" = arm64 ] && echo aarch64-apple-darwin || echo x86_64-apple-darwin; }
scrcpy=$(sed -n 's/^pub const VERSION: &str = "\([^"]*\)".*/\1/p' core/src/android.rs)
version=$(node -p "require('./app/package.json').version")

say "Krajok $version, scrcpy $scrcpy: ${arches[*]}"

say "core"
for a in "${arches[@]}"; do
  t=$(triple "$a")
  rustup target list --installed | grep -qx "$t" || rustup target add "$t"
  (cd core && cargo build --release --target "$t")
done

say "adb จาก scrcpy $scrcpy"
for a in "${arches[@]}"; do
  d=dev/mac-$a
  # a folder from another scrcpy is fetched again: its adb and server go together
  if [ ! -x "$d/adb" ] || ! cmp -s core/assets/scrcpy-server "$d/scrcpy-server"; then
    s=$([ "$a" = arm64 ] && echo aarch64 || echo x86_64)
    rm -rf "$d" && mkdir -p "$d"
    curl -fsSL "https://github.com/Genymobile/scrcpy/releases/download/v$scrcpy/scrcpy-macos-$s-v$scrcpy.tar.gz" | tar -xz -C "$d" --strip-components=1
  fi
  cmp core/assets/scrcpy-server "$d/scrcpy-server" || { echo "scrcpy-server ใน core ไม่ตรงกับ scrcpy $scrcpy" >&2; exit 1; }
done

say "แพ็กแอป"
[ -d dev/node_modules/@electron/packager ] || (cd dev && npm ci --ignore-scripts)
rm -rf "${arches[@]/#/out/Krajok-darwin-}"
(cd dev && node pack.mjs ../out "${arches[@]/#/darwin-}")
for a in "${arches[@]}"; do
  z=out/Krajok-$version-mac-$a.zip
  rm -f "$z"
  ditto -c -k --sequesterRsrc --keepParent "out/Krajok-darwin-$a/Krajok.app" "$z"
done

say "เสร็จแล้ว"
for a in "${arches[@]}"; do
  echo "  $root/out/Krajok-darwin-$a/Krajok.app"
  echo "  $root/out/Krajok-$version-mac-$a.zip ($(du -h "out/Krajok-$version-mac-$a.zip" | cut -f1))"
done
if [ $open_app = 1 ]; then
  here=$([ "$(uname -m)" = arm64 ] && echo arm64 || echo x64)
  [ -d "out/Krajok-darwin-$here" ] || here=${arches[0]}
  open -n "out/Krajok-darwin-$here/Krajok.app"
fi
