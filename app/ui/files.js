import { $, el, host, ctx } from './base.js';
import { draggedOut } from './drop.js';
import { langOf } from './lang.js';

// The phone's files: a folder at a time, and what is chosen goes to this computer, dragged out to any program or saved in a folder.
// A drag of the system wants the file on this computer first. So a drag takes it from the phone, and goes on from there if the
// button is still held; if not, the file waits, and the next drag starts at once.

const PLACES = { droid: [['/sdcard/Download', 'ดาวน์โหลด'], ['/sdcard/DCIM/Camera', 'กล้อง'], ['/sdcard/Pictures', 'รูปภาพ'], ['/sdcard/Movies', 'วิดีโอ'], ['/sdcard', 'ทั้งหมด']], ios: [['/DCIM', 'รูปและวิดีโอ'], ['/', 'ทั้งหมด']] };
const MOST = 500; // rows: a camera's folder can hold thousands
const d = $('phoneFiles'), rows = $('fRows');
let dir = '', all = [], chosen = new Set(), last = '', turn = 0, busy = null;

const join = (a, b) => (a === '/' ? '' : a) + '/' + b;
const size = n => (n < 1000 ? n + ' B' : n < 1e6 ? (n / 1e3).toFixed(0) + ' KB' : n < 1e9 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e9).toFixed(2) + ' GB');
const when = t => (t ? new Date(t * 1000).toLocaleString(langOf() === 'en' ? 'en-GB' : 'th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const FOLDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.500 7A2 2 0 0 1 5.500 5h4l2 2.500h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>';
const PAPER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.500 3.500h7l4.500 4.500v10.500a2 2 0 0 1-2 2h-9.500a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM13.500 3.500V8H18"/></svg>';

/** The folder that is shown, or nothing: what is dropped on the window goes into it. */
export const filesDir = () => (d.open ? dir : '');
export const filesAgain = () => { if (d.open) go(dir); };
export function filesOpen() {
  ctx.input.uncapture();
  $('fPlaces').replaceChildren(...PLACES[ctx.isDroid() ? 'droid' : 'ios'].map(([to, name]) => { const b = el('button', { type: 'button', textContent: name, onclick: () => go(to) }); b.dataset.dir = to; return b; }));
  $('fHint').textContent = ctx.isDroid() ? 'ลากไฟล์ออกไปวางในคอมได้เลย หรือลากไฟล์จากคอมมาวางที่นี่' : 'ลากไฟล์ออกไปวางในคอมได้เลย';
  say(''); d.showModal(); go(PLACES[ctx.isDroid() ? 'droid' : 'ios'][0][0]);
}
async function go(to) {
  const me = ++turn; dir = to; all = []; chosen.clear(); $('fFind').value = '';
  $('fPath').textContent = to; $('fUp').disabled = to === '/';
  for (const b of $('fPlaces').children) b.setAttribute('aria-pressed', b.dataset.dir === to);
  rows.replaceChildren(el('p', { textContent: 'กำลังอ่านโฟลเดอร์' })); picked();
  try { const l = await ctx.call('files', { text: to }); if (me === turn) { all = l; draw(); } } catch (e) { if (me === turn) rows.replaceChildren(el('p', { textContent: e.message })); }
}
const seen = () => { const q = $('fFind').value.trim().toLowerCase(); return all.filter(f => !q || f.name.toLowerCase().includes(q)); };
function draw() {
  const l = seen();
  rows.replaceChildren(...l.slice(0, MOST).map(f => {
    const r = el('div', { className: 'file', tabIndex: 0, draggable: !f.dir }); r.setAttribute('role', 'option'); r.dataset.name = f.name; r.innerHTML = f.dir ? FOLDER : PAPER;
    r.append(el('span', { textContent: f.name, title: f.name }), el('small', { textContent: f.dir ? '' : size(f.size) }), el('small', { className: 'when', textContent: when(f.time) }));
    r.setAttribute('aria-selected', chosen.has(f.name)); return r;
  }), ...(l.length > MOST ? [el('p', { textContent: `แสดง ${MOST} จาก ${l.length} รายการ พิมพ์ชื่อเพื่อค้นหา` })] : l.length ? [] : [el('p', { textContent: all.length ? 'ไม่พบไฟล์' : 'ไม่มีไฟล์ในโฟลเดอร์นี้' })]));
}
function picked() {
  for (const r of rows.querySelectorAll('.file')) r.setAttribute('aria-selected', chosen.has(r.dataset.name));
  $('fSave').disabled = !chosen.size || !!busy; $('fSave').textContent = chosen.size > 1 ? `บันทึก ${chosen.size} ไฟล์ลงคอม` : 'บันทึกลงคอม';
}
const of = e => { const r = e.target.closest?.('.file'); return r && all.find(f => f.name === r.dataset.name); };
function choose(f, e) {
  const names = seen().filter(x => !x.dir).map(x => x.name), a = names.indexOf(last), b = names.indexOf(f.name);
  if (e.shiftKey && a >= 0) chosen = new Set(names.slice(Math.min(a, b), Math.max(a, b) + 1));
  else if (e.metaKey || e.ctrlKey) { chosen.has(f.name) ? chosen.delete(f.name) : chosen.add(f.name); last = f.name; }
  else { chosen = new Set([f.name]); last = f.name; }
  picked();
}
rows.onclick = e => { const f = of(e); if (f) f.dir ? go(join(dir, f.name)) : choose(f, e); };
rows.onkeydown = e => {
  const f = of(e), r = e.target.closest('.file'); if (!f) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); f.dir ? go(join(dir, f.name)) : choose(f, e); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const to = e.key === 'ArrowDown' ? r.nextElementSibling : r.previousElementSibling; if (to?.matches('.file')) to.focus(); }
};
$('fFind').oninput = () => { chosen.clear(); draw(); picked(); };
$('fFind').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); rows.querySelector('.file')?.focus(); } };
$('fUp').onclick = () => go(dir.replace(/\/[^/]*$/, '') || '/');
$('fAgain').onclick = () => go(dir);

// ---- from the phone to this computer ----

function say(t, act) { $('fSay').replaceChildren(el('span', { textContent: t }), ...(act ? [el('button', { type: 'button', textContent: act[0], onclick: act[1] })] : [])); }
/** The core tells how much of a file came. */
export function gotSays({ name, got, all }) {
  if (busy?.name === name) say(`กำลังนำ ${name} มาที่คอม ${all ? Math.min(100, Math.floor(got / all * 100)) : 0}%`, STOP);
}
const STOP = ['ยกเลิก', () => ctx.call('unpull').catch(() => {})];
/** Takes files one after the other; `to` gives the folder here for each. Their paths here, or nothing if one did not come. */
async function take(list, to) {
  if (busy) return null;
  const here = [];
  try {
    for (const f of list) {
      busy = f; picked(); say(`กำลังนำ ${f.name} มาที่คอม`, STOP);
      here.push(await to(f, folder => ctx.call('pull', { text: f.path, to: folder, u: f.size, x: f.time })));
    }
    say(''); return here;
  } catch (e) { say(e.code === 'canceled' ? 'ยกเลิกแล้ว' : `นำ ${busy.name} มาไม่สำเร็จ: ${e.message}`); return null; } finally { busy = null; picked(); }
}
const list = () => all.filter(f => !f.dir && chosen.has(f.name)).map(f => ({ ...f, path: join(dir, f.name) }));

/** Saves what is chosen in a folder of this computer. */
export async function save(folder) {
  const l = list(); if (!l.length || busy) return;
  folder ||= await host.pickDir('เก็บไฟล์จากมือถือไว้ที่ไหน', ctx.set.getDir || undefined); if (!folder) return;
  ctx.put('getDir', folder);
  const here = await take(l, (f, pull) => pull(folder));
  if (here) say(here.length > 1 ? `บันทึก ${here.length} ไฟล์แล้ว` : `บันทึก ${l[0].name} แล้ว`, ['เปิดโฟลเดอร์', () => host.reveal(here[0])]);
}
$('fSave').onclick = () => save();

const waits = new Map(); // what was taken for a drag: the file as it was on the phone, to its path here
let number = 0;
async function wait(f, pull) {
  const key = [ctx.phoneKey(), f.path, f.size, f.time].join('|');
  if (!waits.has(key)) waits.set(key, await pull([await host.outbox(), ++number].join(host.platform === 'win32' ? '\\' : '/'))); // a folder each: every file keeps its name
  return waits.get(key);
}
/** What is seen under the mouse as it goes: a sheet with the kind of file, or how many they are. */
function sheet(l) {
  const c = el('canvas', { width: 64, height: 72 }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.strokeStyle = '#0f766e'; g.lineWidth = 2; g.beginPath(); g.roundRect(6, 2, 52, 68, 8); g.fill(); g.stroke();
  g.fillStyle = '#0f766e'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const t = l.length > 1 ? String(l.length) : (/\.([^.]{1,5})$/.exec(l[0].name)?.[1] || '···').toUpperCase();
  g.font = `600 ${l.length > 1 ? 26 : 15}px system-ui, sans-serif`; g.fillText(t, 32, 37, 46);
  return c.toDataURL('image/png');
}
let holds = false; // the button that began the drag is still down
for (const t of ['pointerup', 'mouseup']) addEventListener(t, () => { holds = false; }, true);
addEventListener('pointermove', e => { if (!e.buttons) holds = false; }, true);
rows.ondragstart = async e => {
  e.preventDefault(); const f = of(e); if (!f || f.dir || busy) return;
  if (!chosen.has(f.name)) { chosen = new Set([f.name]); last = f.name; picked(); }
  const l = list(); holds = true;
  const here = await take(l, wait); if (!here) return;
  if (!holds) return say('พร้อมแล้ว ลากออกไปวางได้เลย');
  holds = false; draggedOut(); host.drag(here.length > 1 ? here : here[0], sheet(l));
};
d.onclose = () => { turn++; if (busy) STOP[1](); if (ctx.live) $('screen').focus(); };
