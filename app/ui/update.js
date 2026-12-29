import { $, el, host, toast, ctx } from './base.js';
import { tr } from './lang.js';
import { picker } from './picker.js';
import { blocks, spans } from './notices.js';

// A newer Kajok on GitHub: told about, with what is new in it, never put in by itself.

let found = null, asking = 0;
const WHAT = { stable: '', beta: 'มีรุ่นทดลองก่อนออกตัวเต็มด้วย อาจมีปัญหาบ้าง', dev: 'สร้างใหม่ทุกครั้งที่แก้โค้ด ยังไม่ผ่านการลองกับมือถือจริง อาจใช้งานไม่ได้' };
const channel = () => (['beta', 'dev'].includes(ctx.set.channel) ? ctx.set.channel : 'stable');
export function channelSays() { const c = channel(); for (const id of ['sChannel', 'upChannel']) if ($(id).value !== c) $(id).value = c; $('upWhich').textContent = WHAT[c]; $('upWhich').hidden = !WHAT[c]; }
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
  $('sUpdate').textContent = u.newer ? `ดาวน์โหลด ${u.version}` : 'ตรวจหาอัปเดต'; $('sUpdate').classList.toggle('new', u.newer);
  say(u.newer ? `มี Kajok ${u.version} แล้ว` : u.ahead ? 'รุ่นที่ใช้อยู่ใหม่กว่าในช่องทางนี้' : u.version ? 'ใช้รุ่นล่าสุดอยู่แล้ว' : 'ช่องทางนี้ยังไม่มีรุ่นให้ดาวน์โหลด', u.newer ? `ที่ใช้อยู่ ${u.current}` : `Kajok ${u.current}`, u);
}
/** The dialog. `u`: what is known already; else GitHub is asked. */
export async function openUpdate(u) {
  channelSays();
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
    if (!u || $('update').open || u.channel !== channel()) return; // or it was changed while GitHub was asked
    show(u);
    if (u.tell) toast(`มี Kajok ${u.version} แล้ว (ที่ใช้อยู่ ${u.current})`, ['ดูรายละเอียด', () => openUpdate(u)], 15000);
  } catch { /* asked again the next time */ }
}
$('sUpdate').onclick = $('abUpdate').onclick = () => openUpdate(found?.newer ? found : null);
$('upGo').onclick = () => { if (found?.newer) { host.getUpdate(); $('update').close(); } else openUpdate(); };
for (const id of ['sChannel', 'upChannel']) {
  picker($(id));
  $(id).onchange = async e => { // written first: the program reads it there when it asks GitHub
    await host.set('channel', ctx.set.channel = e.target.value); found = null; channelSays();
    if ($('update').open) openUpdate(); else { $('sUpdate').textContent = 'ตรวจหาอัปเดต'; $('sUpdate').classList.remove('new'); }
  };
}
$('upAll').onclick = () => host.link('releases');
$('sDev').onclick = $('abDev').onclick = e => { e.preventDefault(); host.developer(); };
setTimeout(atStart, 5000);
