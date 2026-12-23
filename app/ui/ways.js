import { $, el, toast, ctx } from './base.js';

// The ways to the phone that is open: which one is in use, which others there are, and going over by itself where that is
// wanted. The change is made by the core (handoff.rs) and by goOver in app.js; here is when, and what the person sees of it.

export const wayName = w => ({ usb: 'USB', wifi: 'WiFi' }[w] ?? w);
export const otherWay = w => (w === 'usb' ? 'wifi' : 'usb');
export const autoSwitch = () => ctx.set.autoSwitch !== false;
export const preferred = () => (['usb', 'wifi'].includes(ctx.set.prefer) ? ctx.set.prefer : '');
export const canMove = () => !!ctx.live && ctx.isDroid() && !!ctx.live.way;

let ways = [], timer = 0, seen = 0, run = 0;
const until = {}, falls = []; // a way that failed is left alone for a while, longer each time

export function waysStart() { waysStop(); seen = 0; look(run); }
export function waysStop() { clearTimeout(timer); run++; ways = []; badge(); }
export const waysNow = () => ways;
export async function askWays() { ways = await ctx.call('ways').catch(() => []); badge(); return ways; }
export const ready = (l, to) => l.find(w => w.kind === to && (w.state === 'ready' || w.state === 'near'));

async function look(me) {
  if (me !== run || !canMove()) return;
  if (!ctx.switching()) {
    await askWays();
    if (me !== run || !canMove()) return;
    // the preferred way is there again: twice in a row, so that a cable that is being put in counts once it holds
    const to = preferred();
    seen = autoSwitch() && to && to !== ctx.live.way && ready(ways, to) && !(until[to]?.at > Date.now()) && !ctx.recording() && !ctx.input.game ? seen + 1 : 0;
    if (seen > 1) { seen = 0; await ctx.moveTo(to, { auto: true }); }
  }
  if (me === run) timer = setTimeout(() => look(me), 4000);
}

/** That way did not work, or broke: not again by itself for a while. */
export function rest(w) { const ms = Math.min((until[w]?.ms || 7500) * 2, 300000); until[w] = { ms, at: Date.now() + ms }; }
export const works = w => { if (until[w]) until[w].ms = 7500; };
/** Whether to go over again by itself: three times in a minute is a fault that going over does not mend. */
export function mayFall() {
  const now = Date.now(); while (falls.length && now - falls[0] > 60000) falls.shift();
  return falls.length < 3 && !!falls.push(now);
}

/** The way in use, on the bar; and in “More”, the other one. */
export function badge() {
  const l = ctx.live, b = $('b-way'); if (!b) return;
  const air = l?.mode === 'air', t = air ? (l.transport === 'p2p' ? 'P2P' : 'AirPlay') : l?.way ? wayName(l.way) : '';
  b.hidden = !t; b.textContent = t;
  b.title = air ? { p2p: 'ภาพมาทาง Peer-to-Peer (AWDL)', lan: 'ภาพมาทางเครือข่าย' }[l.transport] ?? 'ภาพมาทาง AirPlay ยังยืนยันเส้นทางไม่ได้' : `เชื่อมต่อผ่าน ${t}` + (canMove() && ready(ways, otherWay(l.way)) ? ` · ${wayName(otherWay(l.way))} พร้อมใช้` : '');
  const s = $('b-swap'); if (!s) return;
  s.hidden = !canMove(); if (l?.way) s.querySelector('span').textContent = `สลับไปใช้ ${wayName(otherWay(l.way))}`;
}

// ---- over the picture ----

const SAYS = { preparing: w => `กำลังเตรียม ${w}`, verifying: () => 'กำลังยืนยันว่าเป็นมือถือเครื่องเดียวกัน', reconnecting: w => `กำลังต่อภาพผ่าน ${w}`, restoring: () => 'กำลังคืนค่าการควบคุม', rollback: () => 'สลับไม่สำเร็จ กำลังกลับไปใช้ทางเดิม' };
export function moveSays(state, to) { const t = SAYS[state]?.(wayName(to)); if (t) card(t); }
/** Text, and what to press; without anything to press it is on its way. */
export function card(text, ...acts) {
  $('move').replaceChildren(...(acts.length ? [] : [el('div', { className: 'scan', ariaHidden: 'true' })]), el('p', { textContent: text }), ...acts.map(([t, f, c = '']) => el('button', { textContent: t, className: c, onclick: () => { cardGone(); f(); } })));
  $('move').hidden = false;
}
export const cardGone = () => { $('move').hidden = true; };

// ---- in “Check connection” ----

export async function waysRows() {
  $('dWays').hidden = !canMove();
  if (!canMove()) return;
  $('dAuto').checked = autoSwitch(); $('dPrefer').value = preferred();
  const l = await askWays(), way = ctx.live?.way;
  $('dRows').replaceChildren(...['usb', 'wifi'].map(k => {
    const w = l.find(x => x.kind === k && x.now) || ready(l, k) || l.find(x => x.kind === k), on = k === way;
    const says = on ? 'ใช้อยู่ตอนนี้' : !w ? (k === 'usb' ? 'ไม่ได้เสียบสาย' : 'ไม่พบใน WiFi') : w.state === 'unauthorized' ? 'รอแตะอนุญาตบนมือถือ' : ready([w], k) ? 'พร้อมใช้' : 'ไม่ตอบ';
    return el('div', { className: 'app' }, el('span', {}, el('b', { textContent: wayName(k) }), el('small', { textContent: says + (w?.plain ? ' · พอร์ต 5555 ไม่เข้ารหัส' : '') })),
      ...(on ? [] : !w && k === 'wifi' ? [el('button', { type: 'button', textContent: 'จับคู่', onclick: () => { $('diag').close(); ctx.pairOpen(); } })]
        : [el('button', { type: 'button', textContent: `เชื่อมต่อผ่าน ${wayName(k)}`, disabled: !w || !ready([w], k), onclick: () => { $('diag').close(); ctx.moveTo(k); } })]));
  }));
}
$('dAuto').onchange = e => ctx.put('autoSwitch', e.target.checked);
$('dPrefer').onchange = e => { ctx.put('prefer', e.target.value); for (const k in until) delete until[k]; };

/** Said once it is done. `cut`: how long the picture really stood still, in ms, where that could be seen. */
export function moved(to, { why, cut, rec }) {
  toast((why ? `${why} สลับไปใช้ ${wayName(to)} แล้ว` : `สลับไปใช้ ${wayName(to)} แล้ว`) + (cut ? ` ภาพหยุด ${(cut / 1000).toFixed(1)} วินาที` : '') + (rec === 'same' ? ' วิดีโออัดต่อในไฟล์เดิม' : rec === 'new' ? ' อัดวิดีโอต่อในไฟล์ใหม่' : ''), null, 6000);
}
