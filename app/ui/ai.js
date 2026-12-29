import { $, el, host, toast, ctx } from './base.js';

// AI control: what `krajok-core mcp` asks of this window, and the settings that allow it.

export async function aiSays(bad = [], more = '') {
  const l = await host.aiStatus(), of = s => l.filter(c => c.state === s).map(c => c.name).join(', '), on = of('on'), old = of('old'), off = of('off'), broken = of('bad');
  $('aiIn').textContent = on || old ? 'ติดตั้งใหม่' : 'ติดตั้ง'; $('aiIn').disabled = !l.length; $('aiOut').hidden = !on && !old;
  $('aiSays').textContent = bad.length ? 'ทำไม่สำเร็จ: ' + bad.join(' · ') : !l.length ? 'ไม่พบ Claude Desktop, Claude Code, Codex หรือ Kiro ในเครื่องนี้'
    : [on && 'ติดตั้งแล้วใน ' + on, old && 'ต้องติดตั้งใหม่ใน ' + old, off && 'ยังไม่ได้ติดตั้งใน ' + off, broken && 'อ่านไฟล์ตั้งค่าไม่ได้: ' + broken, on && !ctx.set.ai && 'แต่ยังไม่ได้อนุญาตให้ AI ควบคุม'].filter(Boolean).join(' · ') + more;
}
$('aiIn').onclick = async () => {
  const bad = await host.aiInstall();
  if (!bad.length) { ctx.put('ai', true); $('sAi').checked = true; }
  aiSays(bad, bad.length ? '' : ' ปิดและเปิดโปรแกรม AI ใหม่หนึ่งครั้งจึงจะใช้ได้');
};
$('aiOut').onclick = async () => { const bad = await host.aiRemove(); if (!bad.length) { ctx.put('ai', false); $('sAi').checked = false; } aiSays(bad); };

/** Told once, at the start: an AI program that starts a Kajok which was moved or deleted only says that it cannot connect. */
export async function aiLost() {
  if (!ctx.set.ai || !(await host.aiStatus()).some(c => c.gone)) return;
  toast('AI ยังเชื่อมกับ Kajok ที่ถูกย้ายหรือลบไปแล้ว จึงสั่งมือถือไม่ได้', ['แก้ให้', async () => {
    const bad = await host.aiInstall(true);
    toast(bad.length ? 'ทำไม่สำเร็จ: ' + bad.join(' · ') : 'แก้แล้ว ปิดและเปิดโปรแกรม AI ใหม่หนึ่งครั้งจึงจะใช้ได้', null, 9000);
  }], 20000);
}

/** The line for a terminal, with the place of the program that this Kajok came with. */
$('ctlCopy').onclick = () => { host.copy($('ctlCmd').textContent); toast('คัดลอกแล้ว'); };
export async function ctlSays() { $('ctlCmd').textContent = await host.ctl().catch(() => '') || 'krajok-core ctl help'; }

let aiT;
const nap = ms => new Promise(r => setTimeout(r, ms)), AI_SIDE = 1100;
// Pictures go out no larger than this, and every coordinate is in pixels of such a picture.
const aiSize = () => { const s = $('screen'), k = Math.min(1, AI_SIDE / Math.max(s.width, s.height)); return [Math.round(s.width * k), Math.round(s.height * k)]; };
const aiPlace = (x, y) => { const [w, h] = aiSize(); if (!(x >= 0 && x <= w && y >= 0 && y <= h)) throw new Error(`The point is outside the picture, which is ${w}x${h}`); return [x / w, y / h]; };
function aiTouch() {
  if (ctx.can('touch')) return;
  if (ctx.uhid().mouse) throw new Error('This phone is controlled with a UHID mouse now, which cannot tap at a given place. Ask the user to choose Native Touch or Direct Pointer in the settings of Kajok, if the phone allows it');
  throw new Error(ctx.isDroid() ? 'This phone cannot be tapped now' : `iOS ${ctx.live.ios} can be seen but not tapped yet. Ask the user to press the Bluetooth button in Kajok and pair the iPhone`);
}
const aiTools = {
  async list_phones({ open: shown }) {
    const l = await ctx.call('devices');
    return { text: JSON.stringify(l.map(d => ({ id: d.udid, name: d.name, system: `${d.os === 'android' ? 'Android' : 'iOS'} ${d.version || ''}`.trim(), allowed: d.paired, open: shown.includes(d.udid), ...(ctx.live && [ctx.phoneKey(), ctx.live.udid].includes(d.udid) ? { tappable: ctx.can('touch') } : {}) }))) };
  },
  async connect_phone({ phone }) {
    if (ctx.live && !ctx.connecting && [ctx.phoneKey(), ctx.live.udid].includes(phone)) return { text: 'It is already open' };
    if (ctx.live || ctx.connecting) throw new Error('Another phone is being opened in this window. Try again in a moment');
    const d = (await ctx.call('devices')).find(x => x.udid === phone);
    if (!d) throw new Error('There is no such phone. Use list_phones');
    await ctx.connect({ udid: d.udid }, d.name);
    if (!ctx.live) throw new Error('It could not be opened: ' + $('help').innerText.trim());
    for (let i = 0; i < 50 && !ctx.screen.first; i++) await nap(100);
    return { text: `Open. ${ctx.can('touch') ? 'It can be tapped.' : 'It can be seen but not tapped yet.'}` };
  },
  async screenshot() {
    if (!ctx.screen.first) throw new Error('There is no picture yet');
    const [width, height] = aiSize(), c = el('canvas', { width, height }), g = c.getContext('2d');
    await ctx.native.take();
    try { g.imageSmoothingQuality = 'high'; g.drawImage($('screen'), 0, 0, width, height); } finally { ctx.native.give(); }
    return { text: `${width}x${height}`, image: c.toDataURL('image/jpeg', .82).split(',')[1] };
  },
  async read_screen() {
    if (!ctx.isDroid()) throw new Error('Unsupported Feature: only Android tells what is on its screen. Use screenshot');
    const u = await ctx.call('ui'), d = new DOMParser().parseFromString(u.xml.slice(0, u.xml.lastIndexOf('>') + 1), 'text/xml'), [w, h] = aiSize();
    if (d.querySelector('parsererror')) throw new Error('The list could not be read. Use screenshot');
    const [a, b] = u.size, [pw, ph] = (w > h) === (a > b) ? [a, b] : [b, a], out = [];
    for (const n of d.querySelectorAll('node')) {
      const t = k => n.getAttribute(k) || '', q = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(t('bounds')), say = t('text') || t('content-desc'), press = t('clickable') === 'true';
      if (!q || (!say && !(press && t('resource-id')))) continue;
      const x = Math.round((+q[1] + +q[3]) / 2 / pw * w), y = Math.round((+q[2] + +q[4]) / 2 / ph * h);
      if (x < 0 || y < 0 || x > w || y > h) continue;
      out.push(`${x},${y} ${t('class').split('.').pop()}${press ? ' [tap]' : ''}${t('focused') === 'true' ? ' [focus]' : ''} ${say ? JSON.stringify(say.slice(0, 200)) : '#' + t('resource-id').split('/').pop()}`);
      if (out.length === 250) break;
    }
    return { text: out.join('\n') || 'Nothing on the screen has a text. Use screenshot' };
  },
  async tap({ x, y, hold_ms: ms }) {
    aiTouch(); const [a, b] = aiPlace(x, y);
    ctx.input.release(); ctx.input.touch([[0, a, b, true]]);
    try { await nap(Math.min(5000, Math.max(30, +ms || 60))); } finally { ctx.input.touch([[0, a, b, false]]); }
    return { text: 'Tapped' };
  },
  async swipe({ x1, y1, x2, y2, ms }) {
    aiTouch(); const [a, b] = aiPlace(x1, y1), [c, d] = aiPlace(x2, y2), t = Math.min(5000, Math.max(80, +ms || 300)), start = performance.now();
    ctx.input.release(); ctx.input.touch([[0, a, b, true]]);
    try { for (let k = 0; k < 1;) { await nap(12); k = Math.min(1, (performance.now() - start) / t); ctx.input.touch([[0, a + (c - a) * k, b + (d - b) * k, true]]); } } finally { ctx.input.touch([[0, c, d, false]]); }
    return { text: 'Swiped' };
  },
  async type_text({ text }) {
    if (typeof text !== 'string' || !text) throw new Error('There is no text');
    if (!ctx.can('clipboard')) aiTouch();
    return { text: (await ctx.call('text', { text })).pasted ? 'Typed' : 'It is on the clipboard of the phone, but was not pasted' };
  },
  async press_button({ button }) {
    const u = { enter: 0x28, backspace: 0x2a }[button];
    if (u) {
      if (!ctx.can('keys')) aiTouch();
      ctx.send({ op: 'key', u, d: true }); await nap(40); ctx.send({ op: 'key', u, d: false });
    } else if (button === 'back' && !ctx.isDroid()) throw new Error('An iPhone has no Back button: swipe from the left edge');
    else { if (!ctx.can('buttons')) aiTouch(); await ctx.call('button', { name: button }); }
    return { text: 'Pressed' };
  },
  async list_apps({ find = '' }) {
    const q = String(find).toLowerCase(), l = (await ctx.call('apps')).filter(a => (a.name + ' ' + a.id).toLowerCase().includes(q));
    return { text: l.slice(0, 200).map(a => `${a.id} ${a.name}${a.running ? ' (running)' : ''}`).join('\n') || 'No app matches' };
  },
  async open_app({ id }) {
    if (!ctx.can('launch')) throw new Error('This phone does not let Kajok start apps now');
    await ctx.call('app', { name: 'launch', text: String(id) }); return { text: 'Started' };
  },
};
host.onAi(async (id, tool, args) => {
  let r;
  try {
    if (!Object.hasOwn(aiTools, tool)) throw new Error('unknown tool');
    if (!['list_phones', 'connect_phone'].includes(tool) && (!ctx.live || ctx.connecting)) throw new Error('No phone is open here');
    if (['tap', 'swipe', 'type_text', 'press_button', 'open_app', 'connect_phone'].includes(tool)) ctx.lead(false); // AI acts on one phone, never on a group
    if (tool !== 'list_phones') { $('ai').hidden = false; clearTimeout(aiT); }
    r = await aiTools[tool](args);
  } catch (e) { r = { error: e.message }; }
  clearTimeout(aiT); aiT = setTimeout(() => { $('ai').hidden = true; }, 6000);
  host.aiReply(id, r);
});
$('aiStop').onclick = () => { ctx.input.release(); $('ai').hidden = true; ctx.put('ai', false); toast('หยุดแล้ว AI และสคริปต์ควบคุมต่อไม่ได้จนกว่าจะอนุญาตใหม่', ['ตั้งค่า', () => ctx.openSettings('ai')], 9000); };
