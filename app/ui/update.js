import { $, el, host, toast } from './base.js';
import { tr } from './lang.js';
import { blocks, spans } from './notices.js';

// A newer Kajok on GitHub: told about, with what is new in it, never put in by itself.

let found = null, asking = 0;
const clean = e => e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function say(title, sub, u) {
  $('upTitle').textContent = title; $('upSub').textContent = sub;
  const words = t => spans(t).map(([k, s]) => (k ? el(k, { textContent: s }) : s));
  const l = blocks(u?.notes).map(b => {
    if (b.type === 'table') return el('table', {}, ...b.rows.map((r, i) => el('tr', {}, ...r.map(c => el(i ? 'td' : 'th', {}, ...words(c))))));
    if (b.type === 'code') return el('pre', { textContent: b.text });
    const e = el({ head: 'h4', item: 'p', text: 'p' }[b.type], { className: b.type }, ...words(b.text));
    if (b.deep) e.style.marginLeft = b.deep * 18 + 'px';
    return e;
  });
  $('upNotes').replaceChildren(...(l.length ? l : u?.version ? [el('p', { textContent: tr('รุ่นนี้ไม่มีรายละเอียด') })] : [])); $('upNotes').hidden = !u?.version; $('upNotes').scrollTop = 0;
  $('upWhat').hidden = !u?.version; $('upWhat').textContent = u?.version ? `มีอะไรใหม่ใน ${u.version}` : '';
}
function show(u) {
  found = u;
  $('upGo').textContent = u?.newer ? 'ดาวน์โหลด' : 'ตรวจอีกครั้ง'; $('upGo').disabled = false;
  if (!u) return;
  $('sDev').textContent = $('abDev').textContent = u.devName;
  if (u.newer) { $('sUpdate').textContent = `ดาวน์โหลด ${u.version}`; $('sUpdate').classList.add('new'); }
  say(u.newer ? `มี Kajok ${u.version} แล้ว` : u.version ? 'ใช้รุ่นล่าสุดอยู่แล้ว' : 'ยังไม่มีเวอร์ชันบน GitHub', u.newer ? `ที่ใช้อยู่ ${u.current}` : `Kajok ${u.current}`, u);
}
/** The dialog. `u`: what is known already; else GitHub is asked. */
export async function openUpdate(u) {
  if (!$('update').open) $('update').showModal();
  if (u) return show(u);
  const mine = ++asking;
  say('กำลังตรวจหาอัปเดต', 'กำลังถาม GitHub'); $('upGo').disabled = true; $('update').classList.add('busy');
  try { const r = await host.update(true); if (mine === asking) show(r); } catch (e) { if (mine === asking) { show(null); say('ตรวจหาอัปเดตไม่ได้', clean(e)); } }
  if (mine === asking) $('update').classList.remove('busy');
}
/** At the start: only a word about it, once. */
async function atStart() {
  try {
    const u = await host.update(false);
    if (!u || $('update').open) return;
    show(u);
    if (u.tell) toast(`มี Kajok ${u.version} แล้ว (ที่ใช้อยู่ ${u.current})`, ['ดูรายละเอียด', () => openUpdate(u)], 15000);
  } catch { /* asked again the next time */ }
}
$('sUpdate').onclick = $('abUpdate').onclick = () => openUpdate(found?.newer ? found : null);
$('upGo').onclick = () => { if (found?.newer) { host.getUpdate(); $('update').close(); } else openUpdate(); };
$('upAll').onclick = () => host.link('releases');
$('sDev').onclick = $('abDev').onclick = e => { e.preventDefault(); host.developer(); };
setTimeout(atStart, 5000);
