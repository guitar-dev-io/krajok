import { $, el, toast, ctx, host, press } from './base.js';
import { powerGame } from './power.js';
import { appResized } from './appwin.js';
import { tr } from './lang.js';
import { PRESETS, PRESSES, forApp, give, make, named, parse, plain, read, write } from './keys.js';

// Game mode: the sets of keys (keys.js) over the picture, and the strip that places them. What a key then does is in input.js.

let sets = [], mine = '', sel = null, app = '', asking = false;
/** The set this window uses. Another window can use another one, for the game on its own phone. */
const now = () => sets.find(s => s.id === mine) ?? sets[0];
const keys = () => now()?.keys ?? [];
const nameOf = c => ({ Space: 'Space', Mouse0: 'คลิกซ้าย', Mouse1: 'คลิกกลาง', Mouse2: 'คลิกขวา', ShiftLeft: 'Shift', ControlLeft: 'Ctrl', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[c] ?? c?.replace(/^Key|^Digit/, '') ?? 'กดคีย์');

/** The sets as the settings have them: at the start, and when another window changed them. What is being edited here stays. */
export function gameSets(set) {
  if (ctx.input.editing) return;
  const l = read(set);
  if (!mine) mine = set.layoutNow || '';
  if (JSON.stringify(l) === JSON.stringify(plain(sets))) return;
  sets = l;
  if (!ctx.input.game) return;
  if (keys().length) { ctx.input.setGame(keys()); placeKeys(); } else setGame(false);
}

export function setGame(on) {
  const input = ctx.input;
  if (on && !keys().length) { edit(true); return; }
  const was = !!input.game; input.setGame(on ? keys() : null); press('game', on); placeKeys();
  if (was !== on && ctx.live) powerGame(on);
  if (!on) return;
  const look = keys().some(c => c.type === 'look') && 'กด ` เพื่อล็อกเมาส์และหันกล้อง', which = sets.length > 1 && `ชุดปุ่ม “${now().name}”`;
  if (which && look) toast(`${which} · ${look}`, null, 6000); else if (which || look) toast(which || look, null, look ? 6000 : 3000);
}
/** The app in front on an Android, as its package; nothing where it cannot be known, or not soon. */
async function front() {
  if (ctx.live?.app) return ctx.live.app;
  if (!ctx.isDroid()) return '';
  return Promise.race([ctx.call('front').catch(() => ''), new Promise(r => setTimeout(r, 1500, ''))]);
}
/** The button of the bar: on with the set of the app that is in front, where it has one. */
export async function gameToggle() {
  if (asking) return;
  if (ctx.input.game) return setGame(false);
  if (!ctx.input.editing && sets.some(s => s.apps.length)) {
    const l = ctx.live; asking = true;
    const s = forApp(sets, await front().finally(() => { asking = false; }));
    if (ctx.live !== l || ctx.input.game || ctx.input.editing) return;
    if (s) mine = s.id;
  }
  if (ctx.input.editing) edit(false); else setGame(true);
}
/** The phone is gone, or takes only one finger now: what was placed is kept. */
export function gameOver() { if (ctx.input.editing) { shut(); placeKeys(); } setGame(false); }

function shut() {
  ctx.input.editing = false; sel = null; app = '';
  $('editor').hidden = true; document.body.classList.remove('editing'); press('edit', false);
  appResized();
  ctx.put('layouts', plain(sets)); ctx.put('layoutNow', mine = now()?.id ?? '');
}
export function edit(on) {
  const input = ctx.input;
  if (!on) { if (input.editing) shut(); setGame(!!keys().length); return; }
  input.uncapture(); input.release();
  input.editing = true; sel = null; app = '';
  if (!sets.length) sets.push(make(sets, tr('ชุดปุ่ม')));
  mine = now().id;
  $('editor').hidden = false; document.body.classList.add('editing'); press('edit', true);
  strip(); placeKeys();
  const l = ctx.live;
  front().then(a => { if (input.editing && ctx.live === l) { app = a; strip(); } });
}

export function placeKeys() {
  const input = ctx.input, m = $('keymap'), show = input?.game || input?.editing;
  m.hidden = !show;
  if (!show) return;
  const c = $('screen'), w = c.clientWidth, h = c.clientHeight;
  Object.assign(m.style, { left: c.offsetLeft + 'px', top: c.offsetTop + 'px', width: w + 'px', height: h + 'px' });
  m.replaceChildren(...keys().map(k => {
    const d = k.type === 'tap' ? 40 : k.r * 2 * w;
    const e = el('div', { className: `ctl ${k.type} ${k.press || ''}${k === sel ? ' sel' : ''}${k.press === 'toggle' && input.held.has(k) ? ' down' : ''}`, textContent: k.type === 'stick' ? k.keys.map(nameOf).join(' ') : k.type === 'look' ? 'เมาส์' : nameOf(k.key) });
    Object.assign(e.style, { left: k.x * w + 'px', top: k.y * h + 'px', width: d + 'px', height: d + 'px' });
    e.onpointerdown = p => {
      if (!input.editing) return;
      p.preventDefault(); document.activeElement?.blur(); sel = k; if (k.type === 'stick') k.next = 0;
      hint(); placeKeys();
      const mv = q => { const r = c.getBoundingClientRect(); k.x = Math.min(1, Math.max(0, (q.clientX - r.left) / r.width)); k.y = Math.min(1, Math.max(0, (q.clientY - r.top) / r.height)); placeKeys(); };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    };
    e.onwheel = q => { if (k.type !== 'tap') { k.r = Math.min(.45, Math.max(.05, k.r - Math.sign(q.deltaY) * .01)); placeKeys(); } };
    return e;
  }));
}

// ---- the strip ----

function hint() {
  $('editHint').textContent = !sel ? 'ลากเพื่อย้าย หมุนล้อเมาส์เพื่อปรับขนาด คลิกแล้วกดคีย์ที่ต้องการ'
    : sel.type === 'look' ? 'ลากไปวางตรงพื้นที่หันกล้องของเกม กด Delete เพื่อลบ'
      : sel.type === 'stick' ? `กดคีย์สำหรับ${['ขึ้น', 'ซ้าย', 'ลง', 'ขวา'][sel.next ?? 0]} หรือกด Delete เพื่อลบ` : 'กดคีย์หรือคลิกขวาเพื่อผูก กด Delete เพื่อลบ';
  $('kPressRow').hidden = sel?.type !== 'tap'; $('kPress').value = sel?.press || PRESSES[0];
}
/** The set that is edited: its name, and whether it is the one of the app in front. */
function strip() {
  const s = now();
  $('kSet').replaceChildren(...sets.map(o => el('option', { value: o.id, textContent: o.name }))); $('kSet').value = s.id;
  $('kName').value = s.name; $('kAppRow').hidden = !app; $('kAppName').textContent = app; $('kApp').checked = s.apps.includes(app);
  sure(false); hint();
}
function use(s) { mine = s.id; sel = null; strip(); placeKeys(); }
let sureT;
const sure = on => { clearTimeout(sureT); if (on) sureT = setTimeout(sure, 4000, false); $('kDrop').dataset.sure = on ? '1' : ''; $('kDrop').textContent = on ? 'ยืนยันลบ' : 'ลบชุด'; };

const NEW = {
  empty: () => make(sets, tr('ชุดปุ่ม')),
  copy: () => make(sets, now().name, now().keys),
  paste: async () => { const p = parse(await host.paste()); if (!p) toast('คลิปบอร์ดไม่มีชุดปุ่มของ Kajok'); return p && make(sets, p.name || tr('ชุดปุ่ม'), p.keys); },
};
for (const [k, p] of Object.entries(PRESETS)) NEW[k] = () => make(sets, tr(p.name), p.keys());
$('kSet').onchange = e => { e.target.blur(); use(sets.find(s => s.id === e.target.value)); };
$('kNew').onchange = async e => {
  const f = NEW[e.target.value]; e.target.value = ''; e.target.blur();
  const s = await f?.();
  if (s && ctx.input.editing) { sets.push(s); use(s); }
};
$('kName').onchange = e => { const s = now(); s.name = named(sets.filter(o => o !== s), e.target.value.trim() || s.name); strip(); };
$('kCopy').onclick = async e => { e.target.blur(); await host.copy(write(now())); toast('คัดลอกชุดปุ่มแล้ว วางในแชตหรือในไฟล์เพื่อส่งต่อได้'); };
$('kDrop').onclick = e => {
  e.target.blur();
  if (!e.target.dataset.sure) return sure(true);
  sets.splice(sets.indexOf(now()), 1);
  if (!sets.length) sets.push(NEW.empty());
  use(sets[0]);
};
$('kApp').onchange = e => { give(sets, now(), app, e.target.checked); e.target.blur(); };
$('kPress').onchange = e => { if (sel?.type === 'tap') { if (e.target.value === PRESSES[0]) delete sel.press; else sel.press = e.target.value; } e.target.blur(); placeKeys(); };
$('editor').addEventListener('click', e => {
  const t = e.target.dataset.add;
  if (!t) return;
  sel = { tap: { type: 'tap', x: .8, y: .7, key: null }, stick: { type: 'stick', x: .2, y: .72, r: .12, keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'], next: 0 }, look: { type: 'look', x: .65, y: .45, r: .2, speed: 1 } }[t];
  keys().push(sel); e.target.blur(); hint(); placeKeys();
});
new ResizeObserver(() => { const h = $('editor').offsetHeight; if (h) $('live').style.setProperty('--strip', h + 20 + 'px'); }).observe($('editor'));
$('editDone').onclick = () => edit(false);
window.addEventListener('keydown', e => {
  if (!ctx.input?.editing) return;
  if (e.target.closest?.('#editor input, #editor select')) { if (e.code === 'Escape' || e.code === 'Enter') { e.preventDefault(); e.target.blur(); } return; } // a name is typed, or something chosen
  if (e.code === 'Escape') return edit(false);
  if (!sel || e.repeat || e.code === 'Backquote') return;
  e.preventDefault(); e.stopPropagation();
  if (e.code === 'Delete' || e.code === 'Backspace') { const l = keys(); l.splice(l.indexOf(sel), 1); sel = null; } else if (sel.type === 'tap') sel.key = e.code;
  else if (sel.type === 'stick') { sel.next ??= 0; sel.keys[sel.next] = e.code; sel.next = (sel.next + 1) % 4; }
  hint(); placeKeys();
}, true);
window.addEventListener('pointerdown', e => { if (ctx.input?.editing && sel?.type === 'tap' && e.button && !e.target.closest?.('#editor')) { sel.key = 'Mouse' + e.button; placeKeys(); } }, true);
