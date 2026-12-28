#!/bin/bash
# Puts out a release of Kajok on GitHub. It pushes a tag v<version>; .github/workflows/build.yml then builds
# Mac (arm64, x64) and Windows x64, on Electron and on Tauri, and the Android Companion, and makes the release with their files.
#   dev/release.sh            releases the version that app/package.json has now
#   dev/release.sh 1.6.0      sets 1.6.0 first (app/package.json, core/Cargo.toml, desktop/, README), commits it, then releases
#   dev/release.sh 1.6.4-rc.1 a trial of 1.6.4: a prerelease on GitHub, which no Kajok offers as an update, and without the .msi
#   dev/release.sh -n [x.y.z] only checks and says what it would do; changes and pushes nothing
set -euo pipefail
cd "$(dirname "$0")/.."

dry=0 want=
for a in "$@"; do
  case $a in
    -n|--dry-run) dry=1 ;;
    [0-9]*.[0-9]*.[0-9]*) want=$a ;;
    *) echo "ไม่รู้จัก: $a (ใช้ เลขเวอร์ชันเช่น 1.6.0 หรือ -n)" >&2; exit 2 ;;
  esac
done

fail() { echo "$*" >&2; exit 1; }
command -v gh >/dev/null || fail "ไม่พบ gh: ติดตั้งจาก https://cli.github.com แล้ว gh auth login"

[ "$(git branch --show-current)" = main ] || fail "ต้องอยู่บน main"
[ -z "$(git status --porcelain)" ] || fail "มีไฟล์ที่ยังไม่ได้ commit: commit หรือ stash ก่อน"
git fetch -q origin main --tags
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "main ในเครื่องไม่ตรงกับ origin/main: pull หรือ push ก่อน"

current=$(node -p "require('./app/package.json').version")
version=${want:-$current}
tag=v$version
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && fail "มี tag $tag อยู่แล้ว: ใส่เวอร์ชันใหม่ เช่น dev/release.sh ${version%.*}.$((${version##*.} + 1))"

# a release is only as good as the build of what it tags: the last run on this commit has to have passed
if [ "$version" = "$current" ]; then
  state=$(gh run list --workflow build.yml --commit "$(git rev-parse HEAD)" -L 1 --json conclusion,status -q '.[0] | (.conclusion // .status)' 2>/dev/null || true)
  case $state in
    success) ;;
    '') fail "ยังไม่มี build ของ commit นี้บน GitHub Actions: รอให้ build หลัง push ผ่านก่อน" ;;
    queued|in_progress|waiting|pending) fail "build ของ commit นี้ยังไม่เสร็จ ($state): รอแล้วลองใหม่" ;;
    *) fail "build ล่าสุดของ commit นี้ไม่ผ่าน ($state): แก้ก่อน ดูได้ที่ gh run list" ;;
  esac
fi

echo "จะออก Kajok $version (tag $tag) จาก $(git log -1 --format='%h %s')"
[ "$version" != "$current" ] && echo "เปลี่ยนเวอร์ชัน $current -> $version ใน app/package.json, core/Cargo.toml, core/Cargo.lock, desktop/, README.md แล้ว commit"
if [ $dry = 1 ]; then echo "(-n: ยังไม่ได้ทำอะไร)"; exit 0; fi

if [ "$version" != "$current" ]; then
  node -e '
    const fs = require("fs"), [from, to] = process.argv.slice(1)
    // every edit is checked before any file is written, so a miss leaves nothing half changed
    const files = {}, edit = (f, re, s) => { const t = files[f] ?? fs.readFileSync(f, "utf8"), n = t.replace(re, s); if (n === t) throw Error("ไม่พบเวอร์ชันใน " + f); files[f] = n }
    edit("app/package.json", /("version": ")[^"]+"/, `$1${to}"`)
    edit("core/Cargo.toml", /^(version = ")[^"]+"/m, `$1${to}"`)
    edit("desktop/Cargo.toml", /^(version = ")[^"]+"/m, `$1${to}"`)
    edit("desktop/tauri.conf.json", /("version": ")[^"]+"/, `$1${to}"`)
    edit("desktop/Info.plist", /(<key>CFBundleShortVersionString<\/key><string>)[^<]+/, `$1${to}`)
    edit("desktop/Info.plist", /(<key>CFBundleVersion<\/key><string>)[^<]+/, `$1${to}`)
    edit("README.md", /^# Kajok .+$/m, `# Kajok ${to}`)
    for (const f in files) fs.writeFileSync(f, files[f])
  ' "$current" "$version"
  for d in core desktop; do (cd $d && cargo update -q -w --offline 2>/dev/null || cargo update -q -w); done
  git add app/package.json core/Cargo.toml core/Cargo.lock desktop/Cargo.toml desktop/Cargo.lock desktop/tauri.conf.json desktop/Info.plist README.md
  git commit -q -m "Kajok $version"
  git push -q origin main
fi

git tag -a "$tag" -m "Kajok $version"
git push -q origin "$tag"
echo "push $tag แล้ว: GitHub Actions กำลัง build และจะสร้าง Release ให้เมื่อเสร็จ (ราว 15 นาที)"
echo "ดูได้ที่ https://github.com/$(gh repo view --json nameWithOwner -q .nameWithOwner)/actions"
echo "หรือ: gh run watch \$(gh run list --workflow build.yml --branch $tag -L 1 --json databaseId -q '.[0].databaseId')"
