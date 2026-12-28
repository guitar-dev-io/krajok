#!/bin/bash
# Builds Kajok for macOS on this Mac, into desktop/out/: a .zip for each processor, and the app of the last one.
#   dev/build-mac.sh            both Apple silicon and Intel
#   dev/build-mac.sh arm64      only one of them (arm64 or x64)
#   dev/build-mac.sh --open     opens the app when done
# Needs: Rust (rustup), curl. The first run downloads adb from scrcpy's release; desktop/build.sh does the rest.
set -euo pipefail
cd "$(dirname "$0")/.."

open_app=0 arches=()
for a in "$@"; do
  case $a in
    arm64|x64) arches+=("$a") ;;
    --open) open_app=1 ;;
    *) echo "ไม่รู้จัก: $a (ใช้ arm64, x64 หรือ --open)" >&2; exit 2 ;;
  esac
done
# this Mac's own processor last: its app is the one that stays in desktop/out
if [ ${#arches[@]} -eq 0 ]; then if [ "$(uname -m)" = arm64 ]; then arches=(x64 arm64); else arches=(arm64 x64); fi; fi

need() { command -v "$1" >/dev/null || { echo "ไม่พบ $1: $2" >&2; exit 1; }; }
need cargo 'ติดตั้ง Rust จาก https://rustup.rs'
need rustup 'ติดตั้ง Rust จาก https://rustup.rs'
need curl 'ต้องใช้ดาวน์โหลด adb'
scrcpy=$(sed -n 's/^pub const VERSION: &str = "\([^"]*\)".*/\1/p' core/src/android.rs)

for a in "${arches[@]}"; do
  t=$([ "$a" = arm64 ] && echo aarch64-apple-darwin || echo x86_64-apple-darwin)
  rustup target list --installed | grep -qx "$t" || rustup target add "$t"
  d=dev/mac-$a
  # a folder from another scrcpy is fetched again: its adb and server go together
  if [ ! -x "$d/adb" ] || ! cmp -s core/assets/scrcpy-server "$d/scrcpy-server"; then
    s=$([ "$a" = arm64 ] && echo aarch64 || echo x86_64)
    rm -rf "$d" && mkdir -p "$d"
    curl -fsSL "https://github.com/Genymobile/scrcpy/releases/download/v$scrcpy/scrcpy-macos-$s-v$scrcpy.tar.gz" | tar -xz -C "$d" --strip-components=1
  fi
  cmp core/assets/scrcpy-server "$d/scrcpy-server" || { echo "scrcpy-server ใน core ไม่ตรงกับ scrcpy $scrcpy" >&2; exit 1; }
  printf '\n\033[1m== %s\033[0m\n' "$a"
  desktop/build.sh --zip "$a"
done
echo "เสร็จแล้ว: $PWD/desktop/out"
if [ $open_app = 1 ]; then open -n "desktop/out/Kajok - Mirror.app"; fi
