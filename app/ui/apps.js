import { $, el, toast, ctx } from './base.js';
import { ask, sendFile } from './drop.js';
import { favs, isFav, toggleFav, open, keyOf } from './launcher.js';

// The phone's apps, as icons like on its home screen: a click chooses one, and what can be done with it is under them.
// A double click or Enter opens it.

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
    for (const i of $('apps').querySelectorAll('.ico')) i.replaceWith(icon(i.dataset.id, i.dataset.name));
  } catch { /* the letters stay */ }
}
function icon(id, name) {
  const src = icons.get(id), i = src ? el('img', { className: 'ico', src, alt: '' }) : el('i', { className: 'ico', textContent: [...name.trim()][0] || '', ariaHidden: 'true' });
  Object.assign(i.dataset, { id, name }); return i;
}
export async function appList() {
  $('appsTitle').textContent = ctx.isDroid() ? 'แอปใน Android' : 'แอปใน iPhone'; $('appInstall').title = ctx.isDroid() ? 'ติดตั้งไฟล์ .apk' : 'ติดตั้งไฟล์ .ipa';
  $('appFind').value = ''; $('appOne').hidden = true; $('appRows').replaceChildren(el('p', { textContent: 'กำลังอ่านรายการแอป' }));
  if (!$('apps').open) { ctx.input.uncapture(); $('apps').onclose = () => $('screen').focus(); chosen = ''; $('apps').showModal(); }
  await read();
}
async function read() {
  try { appsAll = order(await ctx.call('apps')); drawApps(); readIcons(); } catch (e) { $('appRows').replaceChildren(el('p', { textContent: e.message })); }
}
const mine = () => keyOf(ctx.live.udid, ctx.live.serial);
const windows = () => !!ctx.live?.caps.window; // App Mode: an app on a display of its own, in a window of its own; the phone's screen stays as it is
const opens = () => !!ctx.live?.caps.launch;
/** The favourites first. */
function order(list) {
  if (!windows()) return list;
  const first = favs(mine()).map(f => list.find(a => a.id === f.pkg)).filter(Boolean);
  return [...first, ...list.filter(a => !first.includes(a))];
}
const SHAPES = {
  open: '<circle cx="12" cy="12" r="9"/><path d="M10 8.500 15.500 12 10 15.500z"/>', window: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.800v.1"/>', stop: '<rect x="5" y="5" width="14" height="14" rx="3"/>',
  bin: '<path d="M4.500 7h15M9.500 7V4.500h5V7M6.500 7l1 12.500h9l1-12.500M10 11v5M14 11v5"/>', star: '<path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1.100 5.900-5.300-2.900-5.300 2.900 1.100-5.900L3.500 9.700l5.900-.8z"/>',
};
const shape = k => { const s = el('i', { className: 'shape', ariaHidden: 'true' }); s.innerHTML = `<svg viewBox="0 0 24 24">${SHAPES[k]}</svg>`; return s; };

async function act(name, a) {
  $('appOne').querySelectorAll('button').forEach(b => { b.disabled = true; });
  if (name === 'launch') $('apps').close();
  try { await ctx.call('app', { name, text: a.id }); if (name === 'info') $('apps').close(); else if (name !== 'launch') setTimeout(() => { if ($('apps').open) read(); }, 600); } catch (e) { toast(e.message); drawOne(); }
}
function inWindow(a) { $('apps').close(); open(ctx.live.udid, { pkg: a.id, name: a.name }, mine()); }

let found = [], chosen = '';
const tileOf = id => [...$('appRows').children].find(t => t.dataset.id === id);
function choose(id) {
  chosen = id;
  for (const t of $('appRows').querySelectorAll('.tile')) t.setAttribute('aria-pressed', t.dataset.id === id);
  drawOne();
}
/** The chosen app, and what can be done with it. */
function drawOne() {
  const a = found.find(a => a.id === chosen), box = $('appOne'); box.hidden = !a;
  if (!a) return;
  const button = (k, label, onclick, cls = '') => el('button', { type: 'button', className: cls, onclick }, shape(k), el('span', { textContent: label }));
  const fav = isFav(mine(), a.id), bin = button('bin', 'ลบแอป', () => { if (bin.dataset.sure) return act('uninstall', a); bin.dataset.sure = 1; bin.lastChild.textContent = 'ลบแอปและข้อมูล?'; }, 'quiet risk');
  const star = el('button', { type: 'button', className: 'quiet star', title: 'แอปโปรด: เปิดได้จากหน้าแรกและรายการนี้', ariaLabel: 'แอปโปรด', ariaPressed: fav, onclick: () => { toggleFav(mine(), ctx.live.udid, a.id, a.name); drawApps(); } }, shape('star'));
  box.replaceChildren(el('div', { className: 'about' }, icon(a.id, a.name), el('div', {}, el('b', { textContent: a.name }), el('small', { textContent: a.id }), ...(a.version ? [el('small', { textContent: `เวอร์ชัน ${a.version}` })] : [])), ...(windows() ? [star] : [])),
    el('div', { className: 'ways' }, ...(opens() ? [button('open', 'เปิดแอป', () => act('launch', a), 'main open')] : []), ...(windows() ? [button('window', 'หน้าต่างใหม่', () => inWindow(a), 'window')] : [])),
    el('div', { className: 'does' }, ...(ctx.isDroid() && opens() ? [button('info', 'ข้อมูลแอป', () => act('info', a), 'quiet info')] : []), ...(opens() && a.running ? [button('stop', 'ปิดแอป', () => act('stop', a), 'quiet stop')] : []), ...(a.system ? [] : [bin])));
}
const go = a => (opens() ? act('launch', a) : windows() ? inWindow(a) : null);
function tile(a) {
  const t = el('button', { type: 'button', className: 'tile', title: a.name, onclick: () => choose(a.id), ondblclick: () => go(a), onkeydown: e => { if (e.key === 'Enter' && chosen === a.id) { e.preventDefault(); go(a); } } }, icon(a.id, a.name), el('span', { textContent: a.name }));
  t.dataset.id = a.id;
  if (a.running) t.append(el('em', { title: 'กำลังทำงาน' }));
  if (windows() && isFav(mine(), a.id)) t.append(el('i', { className: 'fav', textContent: '★', ariaHidden: 'true' }));
  return t;
}
function drawApps() {
  if (!ctx.live) return;
  const q = $('appFind').value.trim().toLowerCase(); found = appsAll.filter(a => (a.name + ' ' + a.id).toLowerCase().includes(q));
  $('appRows').replaceChildren(...(found.length ? found.map(tile) : [el('p', { textContent: 'ไม่พบแอป' })]));
  choose(found.some(a => a.id === chosen) ? chosen : found[0]?.id || '');
}
$('appFind').onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === 'Enter') { e.preventDefault(); const a = found.find(a => a.id === chosen); if (a && $('appFind').value.trim()) go(a); }
  if (e.key === 'ArrowDown') { e.preventDefault(); tileOf(chosen)?.focus(); }
};
// the arrows go from icon to icon
$('appRows').onkeydown = e => {
  const all = [...$('appRows').querySelectorAll('.tile')], i = all.indexOf(e.target); if (i < 0) return;
  const wide = all.filter(t => t.offsetTop === all[0].offsetTop).length, to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + wide, ArrowUp: i - wide }[e.key];
  if (to === undefined) return;
  e.preventDefault(); if (all[to]) { all[to].focus(); choose(all[to].dataset.id); } else if (to < 0) $('appFind').focus();
};
$('appFind').oninput = drawApps;
// an app that is a file here: an Android can have it installed or keep it as a file, as when it is dropped on the picture
$('appInstall').onclick = async () => {
  const f = await host.pick(ctx.isDroid() ? 'ไฟล์แอป Android' : 'ไฟล์แอปที่เซ็นแล้ว', [ctx.isDroid() ? 'apk' : 'ipa']);
  if (!f) return;
  const name = f.split(/[\\/]/).pop(), way = ctx.isDroid() ? await ask(name) : 'install'; if (!way) return;
  $('apps').close(); // what is told of it is over the picture
  sendFile(f, name, way === 'keep');
};
