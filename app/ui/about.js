import { $, el, host } from './base.js';
import { notices } from './notices.js';

// About Kajok: its own licence, the projects it stands on, and the licence of everything that comes with it.

const CREDITS = [
  ['idevice', 'MIT', 'https://github.com/jkcoxson/idevice', 'ช่องทางคุยกับบริการของ iPhone และ iPad'],
  ['scrcpy', 'Apache-2.0', 'https://github.com/Genymobile/scrcpy', 'ตัวส่งภาพ เสียง และการควบคุมของ Android'],
  ['Android Debug Bridge (adb)', 'Apache-2.0', 'https://android.googlesource.com/platform/packages/modules/adb', 'การเชื่อมต่อกับ Android ผ่านสายและ WiFi'],
  ['Tauri', 'MIT / Apache-2.0', 'https://github.com/tauri-apps/tauri', 'หน้าต่างของโปรแกรมบน Mac และ Windows'],
  ['xterm.js', 'MIT', 'https://github.com/xtermjs/xterm.js', 'เทอร์มินัล'],
  ['BezelCast', 'MIT', 'https://github.com/vgnshiyer/BezelCast', 'ต้นแบบของกรอบเครื่อง รุ่น และสีของ iPhone และ iPad'],
  ['iPhone Use', 'MIT', 'https://github.com/YueChen-C/iPhone-use', 'วิธีควบคุม iPhone ผ่าน Bluetooth'],
  ['iMirror', 'MIT', 'https://github.com/kwamerex101/phone_screen_mirror', 'แนวทางรับภาพสดของ iPhone ผ่านสาย'],
  ['ScreenMirror', 'MIT', 'https://github.com/balaji-premkumar/screenmirror', 'แนวทางของ USB Companion'],
  ['UxPlay', 'GPL-3.0', 'https://github.com/FDH2/UxPlay', 'ตัวรับ AirPlay ที่ติดตั้งแยกเอง ไม่ได้มากับ Kajok'],
];
const out = (name, url) => (url ? el('a', { href: '#', textContent: name, title: url, onclick: e => { e.preventDefault(); host.source(url).catch(() => {}); } }) : el('b', { textContent: name }));
$('abCredits').append(...CREDITS.map(([name, licence, url, what]) => el('div', { className: 'credit' }, out(name, url), el('em', { textContent: licence }), el('small', { textContent: what }))));

let all = null;
$('abOwn').ontoggle = async () => { if ($('abOwn').open && !$('abLicence').textContent) $('abLicence').textContent = await host.licence(); };
$('abLibs').ontoggle = async () => {
  if (!$('abLibs').open || all) return;
  $('abCount').textContent = 'กำลังอ่านรายการ';
  try { all = notices(await host.notices()).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })); draw(); } catch (e) { $('abCount').textContent = `อ่านรายการไม่ได้: ${e.message}`; }
};
$('abFind').oninput = () => { if (all) draw(); };
// Enter in a field of a form presses its button, which would close the settings
$('abFind').onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };
function draw() {
  const f = $('abFind').value.trim().toLowerCase(), l = all.filter(n => (n.name + ' ' + n.licence).toLowerCase().includes(f));
  $('abCount').textContent = `${l.length} รายการ`;
  $('abList').replaceChildren(...l.map(n => {
    const d = el('details', {}, el('summary', {}, el('span', { textContent: n.name }), el('em', { textContent: n.licence })));
    d.ontoggle = () => { if (d.open && d.children.length === 1) d.append(...(n.url ? [out(n.url, n.url)] : []), el('pre', { textContent: n.text })); }; // the texts are long: each when it is wanted
    return d;
  }));
}
