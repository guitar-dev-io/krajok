// Packs the app with its core. usage, from dev/: node pack.mjs [out dir] [darwin-arm64 darwin-x64 win32-x64 ...]
// Each core comes from core/target/<rust target>/release; KRAJOK_WIN_TARGET says which Windows one (gnullvm when cross-built here, msvc on GitHub).
// mac-arm64/adb and mac-x64/adb come from scrcpy's own release archives for macOS (see .github/workflows/build.yml)
import { packager } from '@electron/packager';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { execFileSync } from 'child_process';
const out = process.argv[2] || '/tmp/out2', only = process.argv.slice(3);
const all = [['darwin', 'arm64', 'aarch64-apple-darwin/release/krajok-core'], ['darwin', 'x64', 'x86_64-apple-darwin/release/krajok-core'],
  ['win32', 'x64', `${process.env.KRAJOK_WIN_TARGET || 'x86_64-pc-windows-gnullvm'}/release/krajok-core.exe`]];
for (const [platform, arch, g] of all.filter(([p, a]) => !only.length || only.includes(`${p}-${a}`))) {
  const made = await packager({ dir: '../app', out, name: 'Krajok', platform, arch, overwrite: true, electronVersion: '45.8.2', asar: true, prune: false,
    icon: 'icon', extraResource: ['../core/target/' + g, '../THIRD_PARTY.txt', ...(platform === 'darwin' ? [`mac-${arch}/adb`] : [])], appBundleId: 'com.krajok.app', appCategoryType: 'public.app-category.utilities', osxSign: false,
    extendInfo: { NSCameraUsageDescription: 'Kajok รับภาพหน้าจอ iPhone ผ่านสาย USB ซึ่ง macOS นับเป็นกล้อง', NSMicrophoneUsageDescription: 'Kajok เล่นเสียงของ iPhone ที่มาพร้อมภาพผ่านสาย', NSBluetoothAlwaysUsageDescription: 'Kajok ทำตัวเป็นเมาส์และคีย์บอร์ด Bluetooth เพื่อแตะและพิมพ์บน iPhone ของคุณ', NSLocalNetworkUsageDescription: 'ใช้เชื่อมต่อกับ iPhone ผ่าน WiFi', CFBundleDevelopmentRegion: 'th' }, win32metadata: { CompanyName: 'Kajok', FileDescription: 'Kajok', ProductName: 'Kajok' } });
  // Shown as Kajok. The packager writes the file's name over this key, and takes no other; CFBundleName stays, Electron finds its helpers by it.
  if (platform === 'darwin') for (const dir of made) {
    const plist = dir + '/Krajok.app/Contents/Info.plist', was = readFileSync(plist, 'utf8'), key = /(<key>CFBundleDisplayName<\/key>\s*<string>)Krajok(<\/string>)/;
    if (!key.test(was)) throw new Error('no CFBundleDisplayName in ' + plist);
    writeFileSync(plist, was.replace(key, '$1Kajok$2'));
    // Electron's own signature no longer matches once the packager and the line above change the bundle, and macOS then calls
    // a downloaded copy "damaged". Signed again here, ad hoc (no Apple Developer ID): the core and adb first, then the whole app.
    const app = dir + '/Krajok.app', sign = (...a) => execFileSync('codesign', ['--force', '--sign', '-', ...a], { stdio: 'inherit' });
    for (const exe of ['krajok-core', 'adb']) if (existsSync(`${app}/Contents/Resources/${exe}`)) sign(`${app}/Contents/Resources/${exe}`);
    sign('--deep', app);
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  }
  console.log(made);
}
