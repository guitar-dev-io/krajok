import { $, host, toast } from './base.js';

// A newer Kajok on GitHub: told about, never put in by itself.
export async function checkUpdate(asked) {
  const b = $('sUpdate');
  try {
    const u = await host.update(asked);
    if (!u) return;
    $('sDev').textContent = u.devName;
    if (u.newer) { b.textContent = `ดาวน์โหลด ${u.version}`; b.classList.add('new'); } else if (asked) b.textContent = u.version ? `ล่าสุดแล้ว (${u.version})` : 'ยังไม่มีเวอร์ชันบน GitHub';
    if (u.tell || (asked && u.newer)) toast(`มี Kajok ${u.version} แล้ว (ที่ใช้อยู่ ${u.current})`, ['ดาวน์โหลด', () => host.getUpdate()], 15000);
  } catch (e) { if (asked) b.textContent = 'ตรวจไม่ได้: ' + e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
}
$('sUpdate').onclick = () => ($('sUpdate').classList.contains('new') ? host.getUpdate() : checkUpdate(true));
$('sDev').onclick = e => { e.preventDefault(); host.developer(); };
setTimeout(() => checkUpdate(false), 5000);
