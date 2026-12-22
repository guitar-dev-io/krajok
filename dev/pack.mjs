// mac-arm64/adb and mac-x64/adb come from scrcpy's own release archives for macOS
import { packager } from '@electron/packager';
for (const [platform, arch, g] of [['darwin', 'arm64', 'aarch64-apple-darwin/release/krajok-core'], ['darwin', 'x64', 'x86_64-apple-darwin/release/krajok-core'], ['win32', 'x64', 'x86_64-pc-windows-gnullvm/release/krajok-core.exe']])
  console.log(await packager({ dir: '../app', out: '/tmp/out2', name: 'Krajok', platform, arch, overwrite: true, electronVersion: '45.8.2', asar: true, prune: false,
    icon: 'icon', extraResource: ['../core/target/' + g, '../THIRD_PARTY.txt', ...(platform === 'darwin' ? [`mac-${arch}/adb`] : [])], appBundleId: 'com.krajok.app', appCategoryType: 'public.app-category.utilities', osxSign: false,
    extendInfo: { NSBluetoothAlwaysUsageDescription: 'Krajok ทำตัวเป็นเมาส์และคีย์บอร์ด Bluetooth เพื่อแตะและพิมพ์บน iPhone ของคุณ', NSLocalNetworkUsageDescription: 'ใช้เชื่อมต่อกับ iPhone ผ่าน WiFi', CFBundleDevelopmentRegion: 'th' }, win32metadata: { CompanyName: 'Krajok', FileDescription: 'Krajok' } }));
