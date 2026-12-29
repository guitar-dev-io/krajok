import { $, el, toast, ctx } from './base.js';

// Ports that adb passes on between this computer and the open phone. Those that were added here are kept for this phone, and made
// again when it connects. Only the person at this window does this: no tool of an AI or a script reaches it.

const same = (a, b) => a.reverse === b.reverse && a.pc === b.pc && a.phone === b.phone;
const good = p => p && typeof p.reverse === 'boolean' && [p.pc, p.phone].every(n => Number.isInteger(n) && n > 0 && n < 65536);
/** Of this phone, whichever way it is connected. */
const saved = () => { const l = ctx.set.ports?.[ctx.phoneKey()]; return Array.isArray(l) ? l.filter(good) : []; };
function keep(l) {
  const all = { ...ctx.set.ports }, k = ctx.phoneKey();
  if (l.length) all[k] = l; else delete all[k];
  ctx.put('ports', all);
}
const ask = (p, on) => ctx.call('port', { name: p.reverse ? 'reverse' : 'forward', x: p.pc, y: p.phone, on });
const says = p => (p.reverse ? `มือถือ ${p.phone} → คอมพิวเตอร์ ${p.pc}` : `คอมพิวเตอร์ ${p.pc} → มือถือ ${p.phone}`);

/** The phone has connected, or goes on by its other way: what was kept for it is made again. */
export async function portsStart() {
  if (!ctx.can('shell') || !saved().length) return;
  const l = ctx.live, bad = [];
  for (const p of saved()) { if (ctx.live !== l) return; try { await ask(p, true); } catch (e) { bad.push(e.message); } }
  if (bad.length && ctx.live === l) toast(`ส่งต่อพอร์ตไม่ได้: ${bad[0]}`, ['ดู', portsOpen], 9000);
}

let run = 0;
async function rows() {
  const me = ++run, mine = saved();
  let now;
  try { now = await ctx.call('ports'); } catch (e) { if (me === run) $('ptRows').replaceChildren(el('p', { textContent: e.message })); return; }
  if (me !== run) return;
  const all = [...mine, ...now.filter(n => !mine.some(m => same(m, n)))];
  $('ptRows').replaceChildren(...(all.length ? all.map(p => {
    const kept = mine.some(m => same(m, p)), on = now.some(n => same(n, p));
    const x = el('button', { type: 'button', className: 'quiet', textContent: 'ลบ', onclick: () => change(x, async () => { if (kept) keep(saved().filter(m => !same(m, p))); await ask(p, false); }) });
    x.setAttribute('aria-label', `ลบ ${says(p)}`);
    return el('div', { className: 'app' }, el('span', {}, el('b', { textContent: says(p) }), el('small', { textContent: !on ? 'ยังไม่ทำงาน' : kept ? 'ทำงานอยู่ และจำไว้สำหรับเครื่องนี้' : 'ทำงานอยู่ ตั้งจากโปรแกรมอื่น' })),
      ...(on ? [] : [el('button', { type: 'button', textContent: 'ลองอีกครั้ง', onclick: e => change(e.target, () => ask(p, true)) })]), x);
  }) : [el('p', { textContent: 'ยังไม่มีพอร์ตที่ส่งต่อ' })]));
}
async function change(button, f) {
  button.disabled = true; $('ptSays').textContent = '';
  try { await f(); } catch (e) { $('ptSays').textContent = e.message; }
  button.disabled = false; await rows();
}
function kind() { // the side that listens comes first
  const back = $('ptKind').value === 'reverse';
  $('ptForm').classList.toggle('reverse', back);
  $('ptNote').textContent = back ? 'แอปบนมือถือเปิด localhost แล้วไปถึงเซิร์ฟเวอร์ในคอมพิวเตอร์ (adb reverse)' : 'โปรแกรมในคอมพิวเตอร์เปิด localhost แล้วไปถึงเซิร์ฟเวอร์บนมือถือ (adb forward)';
}
export function portsOpen() {
  $('ptOn').textContent = ctx.name; $('ptSays').textContent = ''; kind(); $('ptRows').replaceChildren(); rows();
  if (!$('ports').open) $('ports').showModal();
}
$('ptKind').onchange = kind;
const add = () => change($('ptAdd'), async () => {
  const p = { reverse: $('ptKind').value === 'reverse', pc: +$('ptPc').value, phone: +$('ptPhone').value || ($('ptPhone').value ? 0 : +$('ptPc').value) };
  if (!good(p)) throw new Error('พอร์ตต้องเป็นตัวเลข 1 ถึง 65535');
  await ask(p, true);
  if (!saved().some(m => same(m, p))) keep([...saved(), p]);
  $('ptPc').value = $('ptPhone').value = '';
});
$('ptAdd').onclick = add;
for (const id of ['ptPc', 'ptPhone']) $(id).onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!$('ptAdd').disabled) add(); } };
$('ports').addEventListener('close', () => { run++; if (ctx.live) $('screen').focus(); });
