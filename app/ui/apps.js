import { $, el, toast, ctx } from './base.js';
import { strip, isFav, toggleFav, open, keyOf } from './launcher.js';

// The phone's apps: listed, opened, closed, removed, and installed from a file.

let appsAll = [];
const icons = new Map(); // of an Android: package to its icon, or to nothing where the phone has none; this window shows one phone
let iconsOf = '';
/** The apps' own icons, read from the phone once the list is there: it takes a moment, and the list is of use without them. */
async function readIcons() {
  if (!ctx.isDroid()) return;
  const me = mine(); if (iconsOf !== me) { icons.clear(); iconsOf = me; }
  if (appsAll.every(a => icons.has(a.id))) return;
  try {
    const r = await ctx.call('icons'); if (!ctx.live || mine() !== me) return;
    for (const a of appsAll) icons.set(a.id, r[a.id] ? 'data:image/png;base64,' + r[a.id] : '');
    for (const i of $('appRows').querySelectorAll('.ico')) i.replaceWith(icon(i.dataset.id, i.dataset.name));
  } catch { /* the letters stay */ }
}
function icon(id, name) {
  const src = icons.get(id), i = src ? el('img', { className: 'ico', src, alt: '' }) : el('i', { className: 'ico', textContent: [...name.trim()][0] || '', ariaHidden: 'true' });
  Object.assign(i.dataset, { id, name }); return i;
}
export async function appList() {
  $('appsTitle').textContent = ctx.isDroid() ? 'แอปใน Android' : 'แอปใน iPhone'; $('appInstall').textContent = ctx.isDroid() ? 'ติดตั้งไฟล์ .apk' : 'ติดตั้งไฟล์ .ipa';
  $('appFind').value = ''; $('appRows').replaceChildren(el('p', { textContent: 'กำลังอ่านรายการแอป' }));
  if (!$('apps').open) { ctx.input.uncapture(); $('apps').onclose = () => $('screen').focus(); $('apps').showModal(); }
  try { appsAll = await ctx.call('apps'); drawApps(); readIcons(); } catch (e) { $('appRows').replaceChildren(el('p', { textContent: e.message })); }
}
const mine = () => keyOf(ctx.live.udid, ctx.live.serial);
function drawQuick() { const s = ctx.live?.caps.window && strip(ctx.live.udid, ctx.live.serial, 8, () => $('apps').close()); $('appQuick').replaceChildren(...(s ? [s] : [])); }
function drawApps() {
  drawQuick();
  const q = $('appFind').value.trim().toLowerCase(), rows = appsAll.filter(a => (a.name + ' ' + a.id).toLowerCase().includes(q));
  $('appRows').replaceChildren(...(rows.length ? rows.map(a => {
    const row = el('div', { className: 'app' }), does = el('div', { className: 'does' }), act = (label, name, cls = '') => el('button', { type: 'button', textContent: label, className: cls, onclick: async e => {
      if (name === 'uninstall' && !e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = 'ลบแอปและข้อมูล?'; return; }
      row.querySelectorAll('button').forEach(b => { b.disabled = true; });
      try { await ctx.call('app', { name, text: a.id }); if (name === 'launch') $('apps').close(); else setTimeout(appList, 600); } catch (x) { toast(x.message); drawApps(); }
    } });
    if (ctx.isDroid()) row.append(icon(a.id, a.name));
    row.append(el('span', {}, el('b', { textContent: a.name }), el('small', { textContent: `${a.version} ${a.id}` })));
    if (ctx.live?.caps.launch) does.append(act('เปิด', 'launch'), ...(a.running ? [act('ปิดแอป', 'stop', 'quiet')] : []));
    // App Mode: on a display of its own, in a window of its own; the phone's screen stays as it is
    if (ctx.live?.caps.window) {
      const star = el('button', { type: 'button', className: 'quiet star', textContent: isFav(mine(), a.id) ? '★' : '☆', title: 'แอปโปรด: เปิดได้จากหน้าแรกและรายการนี้', ariaLabel: 'แอปโปรด',
        onclick: () => { star.textContent = toggleFav(mine(), ctx.live.udid, a.id, a.name) ? '★' : '☆'; drawQuick(); } });
      row.prepend(star);
      does.append(el('button', { type: 'button', textContent: 'หน้าต่างใหม่', className: 'quiet', title: 'เปิดแอปนี้ในหน้าต่างแยก (ทดลอง)', onclick: () => { $('apps').close(); open(ctx.live.udid, { pkg: a.id, name: a.name }, mine()); } }));
    }
    if (!a.system) does.append(act('ลบ', 'uninstall', 'quiet'));
    row.append(does);
    return row;
  }) : [el('p', { textContent: 'ไม่พบแอป' })]));
}
$('appFind').oninput = drawApps;
$('appInstall').onclick = async () => {
  const f = await host.pick(ctx.isDroid() ? 'ไฟล์แอป Android' : 'ไฟล์แอปที่เซ็นแล้ว', [ctx.isDroid() ? 'apk' : 'ipa']);
  if (!f) return;
  toast('กำลังติดตั้ง', null, 120000);
  try { await ctx.call('app', { name: 'install', text: f }); toast('ติดตั้งแล้ว'); appList(); } catch (e) { toast('ติดตั้งไม่สำเร็จ: ' + e.message, null, 9000); }
};
