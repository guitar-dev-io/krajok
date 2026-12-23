import { $, toast, ctx } from './base.js';

// The screen and power of an Android over adb, through scrcpy's server: its options when it starts, and SET_DISPLAY_POWER while it runs.
// Nothing chosen is what Kajok always did: awake while charging, the screen turned on. The server puts the phone's settings back
// when it ends, also when Kajok does not end well. Every window of the phone asks for the same; the phone's screen is lit again
// by the server of the window that darkened it, so a window that wants it dark asks again when another one of the phone ends.

let darkWanted = false, gameDark = false, peers = [];
const P = () => ctx.set.power || {}, G = () => P().game || {};
const gaming = () => !!ctx.input.game;
const here = () => !!ctx.live?.caps?.power;
const base = id => (id || '').split('#')[0];

/** What to ask the core for, at the start of a stream. `sleep` is only for the last window of the phone. */
export function powerWanted() {
  const p = P(), g = gaming() ? G() : {};
  return { awake: p.awake !== false || !!g.awake, active: !!p.active || !!g.active, wake: !p.noWake, timeout: +p.timeout || 0, dark: darkWanted, sleep: !!p.sleep && !peers.length, touches: !!p.touches };
}
/** Whether a running stream has to start again for what is chosen now: the server reads these only at its start. */
export const powerChanged = was => { const { dark: _d, sleep: _s, ...a } = powerWanted(), { dark: _e, sleep: _t, ...b } = was || {}; return JSON.stringify(a) !== JSON.stringify(b); };

/** A new stream: dark if it is chosen so. */
export function powerStart() { darkWanted = !!P().dark; gameDark = false; }
/** A stream started again: what the window wants of the screen holds for it too. */
export function powerAgain() { if (here() && !!ctx.live.dark !== darkWanted) screen(!darkWanted); }

async function screen(on) {
  try { const r = await ctx.call('power', { name: 'screen', on }); if (ctx.live) ctx.live.dark = r.dark; } catch (e) { toast(e.message); }
  ctx.press('dark', darkWanted);
}
export function toggleDark() {
  darkWanted = !darkWanted; gameDark = false; screen(!darkWanted);
  toast(darkWanted ? 'ปิดหน้าจอมือถือแล้ว ยังเห็นภาพและควบคุมได้ หน้าจอจะกลับมาเมื่อปิดหน้าต่าง' : 'เปิดหน้าจอมือถือแล้ว');
}
export const wake = () => ctx.call('power', { name: 'wake' }).catch(e => toast(e.message));

/** Game mode on or off: what is chosen for games. The options that the server reads at its start take the stream again, once. */
export async function powerGame(on) {
  if (!here()) return;
  const g = G();
  if (on && g.dark && !darkWanted) { darkWanted = gameDark = true; screen(false); }
  if (!on && gameDark && g.restore !== false) { darkWanted = gameDark = false; screen(true); }
  if (on && powerChanged(ctx.live.power)) { toast('กำลังปรับหน้าจอและพลังงานสำหรับเกม'); await ctx.restream(); }
}

/** The other windows of this computer: those of the same phone share its screen and its settings. */
export async function powerPeers(all) { // by the phone itself: its windows can be connected in different ways
  const l = ctx.live, me = l ? ctx.phoneKey() + (l.app ? '#' + l.app : '') : '', now = all.filter(id => base(id) === base(me) && id !== me), fewer = now.length < peers.length;
  peers = now;
  if (!here()) return;
  ctx.call('power', { name: 'sleep', on: !!P().sleep && !peers.length }).catch(() => {});
  if (!fewer) return;
  // the other server puts back what it changed as it ends, which takes a moment after its window is gone
  const lead = [me, ...peers].sort((a, b) => a.includes('#') - b.includes('#') || a.localeCompare(b))[0]; // the phone's own window, else the first of its apps
  for (const ms of [1500, 2000, 3000]) {
    await new Promise(r => setTimeout(r, ms));
    if (!ctx.live || !here()) return;
    if (darkWanted) screen(false); // lit again by the one that ended
    if (lead === me && !(await ctx.call('power', { name: 'check' }).catch(() => ({ settled: true }))).settled) return ctx.restream(); // one window takes the settings up again
  }
}

// ---- settings ----

const IDS = { pAwake: 'awake', pActive: 'active', pDark: 'dark', pNoWake: 'noWake', pSleep: 'sleep', pTouches: 'touches' }, GIDS = { gActive: 'active', gAwake: 'awake', gDark: 'dark', gRestore: 'restore' };
export function powerSays() {
  const p = P(), g = G();
  for (const [id, k] of Object.entries(IDS)) $(id).checked = k === 'awake' ? p.awake !== false : !!p[k];
  for (const [id, k] of Object.entries(GIDS)) $(id).checked = k === 'restore' ? g.restore !== false : !!g[k];
  $('pTimeout').value = String(+p.timeout || 0);
  const l = ctx.live, wifi = l?.way === 'wifi';
  $('powerSays').textContent = !l ? 'ใช้กับ Android ที่ต่อผ่าน adb ทั้งสาย USB และ WiFi'
    : l.mode === 'aoa' ? 'USB Companion จัดการหน้าจอและพลังงานไม่ได้ ใช้ได้เมื่อต่อผ่าน adb'
    : !here() ? 'มือถือเครื่องนี้จัดการหน้าจอและพลังงานไม่ได้'
    : wifi ? 'ต่อผ่าน WiFi: "ไม่ให้จอดับขณะชาร์จ" ได้ผลเฉพาะตอนมือถือเสียบชาร์จอยู่'
    : l.app ? 'หน้าต่างแอปใช้ค่าเดียวกับมือถือเครื่องนี้ หน้าจอที่ปิดไว้จะกลับมาเมื่อหน้าต่างที่ปิดมันถูกปิด'
    : '';
}
function save(k, v, game) {
  const p = { ...P() };
  if (game) p.game = { ...G(), [k]: v }; else p[k] = v;
  ctx.put('power', p);
}
for (const [id, k] of Object.entries(IDS)) $(id).onchange = e => {
  save(k, e.target.checked);
  if (!here()) return;
  if (k === 'dark') { darkWanted = e.target.checked; gameDark = false; screen(!darkWanted); }
  else if (k === 'sleep') ctx.call('power', { name: 'sleep', on: e.target.checked && !peers.length }).catch(() => {});
  else if (powerChanged(ctx.live.power)) ctx.restream();
};
for (const [id, k] of Object.entries(GIDS)) $(id).onchange = e => { save(k, e.target.checked, true); if (here() && gaming() && powerChanged(ctx.live.power)) ctx.restream(); };
$('pTimeout').onchange = e => { save('timeout', +e.target.value); if (here() && powerChanged(ctx.live.power)) ctx.restream(); };
