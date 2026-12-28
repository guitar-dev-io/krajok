#!/bin/bash
# Removes what the builds leave, so the next build starts from nothing. Nothing that git keeps is touched.
#   dev/clean.sh            the builds: desktop/out (the app and its .zip), core/target, desktop/target, the companion's build folders
#   dev/clean.sh --all      those, and what a build downloads again: adb in dev/mac-*, node_modules, Gradle's cache
#   dev/clean.sh --dry-run  only says what it would remove, and how much (with --all too)
set -euo pipefail
cd "$(dirname "$0")/.."

all=0 dry=0
for a in "$@"; do
  case $a in
    --all) all=1 ;;
    --dry-run|-n) dry=1 ;;
    *) echo "ไม่รู้จัก: $a (ใช้ --all หรือ --dry-run)" >&2; exit 2 ;;
  esac
done

paths=(out desktop/out desktop/gen core/target desktop/target android-companion/build android-companion/app/build)
[ $all = 1 ] && paths+=(dev/mac-arm64 dev/mac-x64 dev/node_modules android-companion/.gradle)
[ $all = 1 ] && while IFS= read -r p; do paths+=("$p"); done < <(find app core dev -name __pycache__ -type d -prune -not -path '*/node_modules/*' 2>/dev/null)

found=()
for p in "${paths[@]}"; do [ -e "$p" ] && found+=("$p"); done
if [ ${#found[@]} -eq 0 ]; then echo "ไม่มีอะไรให้ลบ"; exit 0; fi

du -sh "${found[@]}" 2>/dev/null
total=$(du -skc "${found[@]}" 2>/dev/null | tail -1 | cut -f1)
echo "รวม $((total / 1024)) MB"
if [ $dry = 1 ]; then echo "(--dry-run: ยังไม่ได้ลบ)"; exit 0; fi

# a running Kajok or core from the build folders keeps its files open: say so instead of half removing them
if pgrep -f "$PWD/(out|desktop/out|desktop/target|core/target)/" >/dev/null; then
  echo "มี Kajok หรือ core จากโฟลเดอร์ build ทำงานอยู่ ปิดก่อนแล้วลองใหม่" >&2; exit 1
fi

[ -e core/target ] && (cd core && cargo clean 2>/dev/null) || true
rm -rf "${found[@]}"
echo "ลบแล้ว $((total / 1024)) MB"
[ $all = 1 ] && echo "ก่อนรันเทสต์หรือ build ครั้งหน้า: (cd dev && npm install)" || true
echo "build ใหม่: dev/build-mac.sh  หรือเฉพาะ core: (cd core && cargo build --release)"
