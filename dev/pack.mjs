// Packs the app with its core. usage, from dev/: node pack.mjs [out dir] [darwin-arm64 darwin-x64 win32-x64 ...]
// Each core comes from core/target/<rust target>/release; KRAJOK_WIN_TARGET says which Windows one (gnullvm when cross-built here, msvc on GitHub).
// mac-arm64/adb and mac-x64/adb come from scrcpy's own release archives for macOS (see .github/workflows/build.yml)
import { packager } from '@electron/packager';
const out = process.argv[2] || '/tmp/out2', only = process.argv.slice(3);
const all = [['darwin', 'arm64', 'aarch64-apple-darwin/release/krajok-core'], ['darwin', 'x64', 'x86_64-apple-darwin/release/krajok-core'],
  ['win32', 'x64', `${process.env.KRAJOK_WIN_TARGET || 'x86_64-pc-windows-gnullvm'}/release/krajok-core.exe`]];
for (const [platform, arch, g] of all.filter(([p, a]) => !only.length || only.includes(`${p}-${a}`)))
  console.log(await packager({ dir: '../app', out, name: 'Krajok', platform, arch, overwrite: true, electronVersion: '45.8.2', asar: true, prune: false,
    icon: 'icon', extraResource: ['../core/target/' + g, '../THIRD_PARTY.txt', ...(platform === 'darwin' ? [`mac-${arch}/adb`] : [])], appBundleId: 'com.krajok.app', appCategoryType: 'public.app-category.utilities', osxSign: false,
    extendInfo: { NSCameraUsageDescription: 'Krajok รับภาพหน้าจอ iPhone ผ่านสาย USB ซึ่ง macOS นับเป็นกล้อง', NSMicrophoneUsageDescription: 'Krajok เล่นเสียงของ iPhone ที่มาพร้อมภาพผ่านสาย', NSBluetoothAlwaysUsageDescription: 'Krajok ทำตัวเป็นเมาส์และคีย์บอร์ด Bluetooth เพื่อแตะและพิมพ์บน iPhone ของคุณ', NSLocalNetworkUsageDescription: 'ใช้เชื่อมต่อกับ iPhone ผ่าน WiFi', CFBundleDevelopmentRegion: 'th' }, win32metadata: { CompanyName: 'Krajok', FileDescription: 'Krajok' } }));
