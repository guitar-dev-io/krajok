import { $, el, toast, ctx } from './base.js';
import { strip, isFav, toggleFav, open, keyOf } from './launcher.js';

// The phone's apps: listed, opened, closed, removed, and installed from a file.

let appsAll = [];
export async function appList() {
  $('appsTitle').textContent = ctx.isDroid() ? 'แอปใน Android' : 'แอปใน iPhone'; $('appInstall').textContent = ctx.isDroid() ? 'ติดตั้งไฟล์ .apk' : 'ติดตั้งไฟล์ .ipa';
  $('appFind').value = ''; $('appRows').replaceChildren(el('p', { textContent: 'กำลังอ่านรายการแอป' }));
  if (!$('apps').open) { ctx.input.uncapture(); $('apps').onclose = () => $('screen').focus(); $('apps').showModal(); }
  try { appsAll = await ctx.call('apps'); drawApps(); } catch (e) { $('appRows').replaceChildren(el('p', { textContent: e.message })); }
}
const mine = () => keyOf(ctx.live.udid, ctx.live.serial);
function drawQuick() { const s = ctx.live?.caps.window && strip(ctx.live.udid, ctx.live.serial, 8, () => $('apps').close()); $('appQuick').replaceChildren(...(s ? [s] : [])); }
function drawApps() {
  drawQuick();
  const q = $('appFind').value.trim().toLowerCase(), rows = appsAll.filter(a => (a.name + ' ' + a.id).toLowerCase().includes(q));
  $('appRows').replaceChildren(...(rows.length ? rows.map(a => {
    const row = el('div', { className: 'app' }), act = (label, name, cls = '') => el('button', { type: 'button', textContent: label, className: cls, onclick: async e => {
      if (name === 'uninstall' && !e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = 'ลบแอปและข้อมูล?'; return; }
      row.querySelectorAll('button').forEach(b => { b.disabled = true; });
      try { await ctx.call('app', { name, text: a.id }); if (name === 'launch') $('apps').close(); else setTimeout(appList, 600); } catch (x) { toast(x.message); drawApps(); }
    } });
    row.append(el('span', {}, el('b', { textContent: a.name }), el('small', { textContent: `${a.version} ${a.id}` })));
    if (ctx.live?.caps.launch) row.append(act('เปิด', 'launch'), ...(a.running ? [act('ปิดแอป', 'stop', 'quiet')] : []));
    // App Mode: on a display of its own, in a window of its own; the phone's screen stays as it is
    if (ctx.live?.caps.window) {
      const star = el('button', { type: 'button', className: 'quiet star', textContent: isFav(mine(), a.id) ? '★' : '☆', title: 'แอปโปรด: เปิดได้จากหน้าแรกและรายการนี้', ariaLabel: 'แอปโปรด',
        onclick: () => { star.textContent = toggleFav(mine(), ctx.live.udid, a.id, a.name) ? '★' : '☆'; drawQuick(); } });
      row.prepend(star);
      row.append(el('button', { type: 'button', textContent: 'หน้าต่างใหม่', className: 'quiet', title: 'เปิดแอปนี้ในหน้าต่างแยก (ทดลอง)', onclick: () => { $('apps').close(); open(ctx.live.udid, { pkg: a.id, name: a.name }, mine()); } }));
    }
    if (!a.system) row.append(act('ลบ', 'uninstall', 'quiet'));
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
