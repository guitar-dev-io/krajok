import { $, el, host, press, ctx } from './base.js';

// The terminal under the phone's screen: each phone's window has its own, whose adb goes to that phone. It stays, out of sight,
// while a phone that was lost is looked for, and ends when another phone is opened here.

let view = null, of = null, name = '', opening = false;
const usb = () => (ctx.live?.udid?.startsWith('adb:') ? ctx.live.udid.slice(4) : '');
const phone = () => ctx.live?.serial || ctx.live?.udid || '';
const pane = $('termPane');
const LOW = 120;
const tall = () => Math.max(LOW, Math.min(+ctx.set.termHeight || 230, 700));
/** What it takes of the window's height; nothing in the small floating window. */
export const paneHeight = () => (pane.hidden || document.documentElement.classList.contains('mini') ? 0 : tall());
const put = () => document.documentElement.style.setProperty('--term', tall() + 'px');

export async function paneToggle(on = pane.hidden) {
  if (opening || on === !pane.hidden) return;
  if (!on) { view?.end(); view = null; of = null; pane.hidden = true; document.documentElement.classList.remove('termed'); press('term', false); ctx.refit(); if (ctx.live) $('screen').focus(); return; }
  if (!ctx.live) return;
  opening = true;
  try {
    const { terminal } = await import('./termview.js'); // only read when it is wanted
    if (!ctx.live) return;
    put(); pane.hidden = false; document.documentElement.classList.add('termed'); press('term', true);
    await ctx.refit();
    begin(terminal);
  } finally { opening = false; }
}
function begin(terminal) {
  of = { phone: phone(), at: usb() }; name = ctx.live?.name || '';
  $('termTo').textContent = of.at ? `คำสั่ง adb ไปที่ ${name || of.at}` : 'เทอร์มินัลของคอมพิวเตอร์เครื่องนี้';
  $('termShell').hidden = !of.at; $('termMoved').hidden = true;
  view = terminal($('termBox'), { serial: of.at, size: 12, close: () => paneToggle(false) });
  window.kajokTerm = view.term; // for the tests
  setTimeout(() => view?.focus(), 0); // after the menu gave the keyboard back to the phone
}
/** A phone is open, or goes on by another way: adb knows it by another name then. */
export function paneSays() {
  if (!of || !ctx.live) return;
  if (of.phone !== phone() && of.at !== usb()) return paneToggle(false);
  press('term', true);
  $('termMoved').hidden = usb() === of.at;
}
$('termShell').onclick = () => view?.type('adb shell\r');
$('termOut').onclick = () => { host.openTerm(usb(), ctx.live?.name || ''); };
$('termClose').onclick = () => paneToggle(false);
$('termMoved').onclick = async () => { view?.end(); begin((await import('./termview.js')).terminal); };

// its upper edge is dragged; with the keyboard, the arrows
const edge = $('termEdge');
const to = h => { ctx.set.termHeight = Math.round(Math.max(LOW, Math.min(h, innerHeight - 200, 700))); put(); };
const keep = () => { host.set('termHeight', ctx.set.termHeight); ctx.refit(); }; // the picture keeps its size, the window gives the room
edge.addEventListener('pointerdown', e => {
  if (e.button) return;
  const y = e.clientY, h = pane.offsetHeight; e.preventDefault(); edge.setPointerCapture(e.pointerId);
  const move = m => to(h + y - m.clientY), up = () => { edge.removeEventListener('pointermove', move); keep(); };
  edge.addEventListener('pointermove', move); edge.addEventListener('lostpointercapture', up, { once: true });
});
edge.addEventListener('keydown', e => { const d = { ArrowUp: 20, ArrowDown: -20 }[e.code]; if (!d) return; e.preventDefault(); e.stopPropagation(); to(pane.offsetHeight + d); keep(); });
