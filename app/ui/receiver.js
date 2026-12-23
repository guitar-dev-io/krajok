import { $, el, host, mac, toast, ctx } from './base.js';

// Connect iPhone / iPad: by cable as always, or by AirPlay alone, over the network or over Apple's peer-to-peer link (AWDL).
// The core runs the receiver and says what is really so (receiver.rs); nothing here says more than that.

let on = false, state = '', can = null, dir = '', why = '', way;
const mode = () => { const m = ctx.set.airMode; return m === 'usb' || m === 'lan' || (mac && (m === 'p2p' || m === 'auto')) ? m : 'usb'; };
const STATES = {
  starting: 'กำลังเริ่มตัวรับ AirPlay', ready: 'ตัวรับพร้อมแล้ว', waiting: 'กำลังรอ iPhone หรือ iPad', pin: 'ใส่รหัสนี้บน iPhone', trusted: 'จับคู่แล้ว กำลังเชื่อมต่อ',
  connecting: 'กำลังเชื่อมต่อ', refused: 'รหัสไม่ถูกต้อง หรือเครื่องนี้ยังไม่ได้จับคู่ ลองใหม่บน iPhone', mirroring: 'กำลังสะท้อนหน้าจอ', disconnected: 'ตัดการเชื่อมต่อแล้ว กำลังรอเครื่องถัดไป', retry: 'ตัวรับหยุด กำลังลองใหม่', stopped: 'ตัวรับหยุดแล้ว', unsupported: 'คอมพิวเตอร์นี้ยังใช้ทางนี้ไม่ได้',
};
const args = async () => ({ mode: mode(), name: ctx.number > 1 ? `Kajok ${ctx.number}` : 'Kajok', path: ctx.set.uxplay || '', pin: mode() !== 'lan' || ctx.set.airPin !== false, mute: !!ctx.set.muted, dir: dir ||= await host.airDir(), n: ctx.number });

export async function iosOpen() {
  if (ctx.live) return;
  $('ios').onclose = () => { if (on && !ctx.live) stop(); };
  document.querySelector(`[name=iway][value=${mode()}]`).checked = true;
  if (!$('ios').open) $('ios').showModal();
  draw(); await look();
}
async function look() {
  if (mode() === 'usb') return draw();
  if (!ctx.ready()) { setTimeout(() => $('ios').open && look(), 300); return; } // the program has only just been opened
  can = await ctx.call('airstatus', { text: ctx.set.uxplay || '' }).catch(e => ({ here: false, why: e.message, rows: [] }));
  phones(await ctx.call('airtrusted', { air: await args() }).catch(() => [])); draw();
}
function draw(pin) {
  const m = mode(), air = m !== 'usb', not = air && can && (!can.here || (m === 'p2p' && !can.p2p) ? can.why : '');
  $('iUsb').hidden = air; $('iAir').hidden = !air;
  $('iPin').checked = m !== 'lan' || ctx.set.airPin !== false; $('iPin').disabled = m !== 'lan' || on;
  for (const x of document.querySelectorAll('[name=iway]')) x.disabled = on;
  $('iGo').hidden = !air; $('iGo').textContent = on ? 'หยุดรับ' : 'เริ่มรับ'; $('iGo').disabled = !on && (!can || !!not);
  $('iState').textContent = on || state === 'stopped' ? STATES[state] ?? '' : not ? STATES.unsupported : '';
  $('iState').className = ['refused', 'stopped', 'retry'].includes(state) || not ? 'warn' : '';
  $('iCode').hidden = !pin; $('iCode').textContent = pin || '';
  $('iWhyNot').textContent = why || not || (m === 'auto' && can && !can.p2p ? `ใช้ได้เฉพาะ AirPlay ผ่านเครือข่ายตอนนี้: ${can.why}` : '');
  $('iFix').hidden = !air || !/^receiver/.test(can?.code || ''); $('iFind').hidden = !air || !can || can.here;
  $('iHow').hidden = !on || !['ready', 'waiting', 'disconnected'].includes(state);
  $('iRows').replaceChildren(...(can?.rows || []).map(r => el('div', { className: 'app' }, el('span', {}, el('b', { textContent: r.name }), el('small', { textContent: r.text })), el('i', { className: r.ok ? 'good' : 'bad', textContent: r.ok ? 'ปกติ' : 'ตรวจ' }))));
}
function phones(l) {
  $('iKnown').hidden = !l.length;
  $('iPhones').replaceChildren(...l.map(p => el('div', { className: 'app' }, el('span', {}, el('b', { textContent: p.name }), el('small', { textContent: `จับคู่เมื่อ ${p.at}` })),
    el('button', { type: 'button', textContent: 'ลืมเครื่องนี้', onclick: async () => { phones(await ctx.call('airforget', { udid: p.id, air: await args() }).catch(e => { toast(e.message); return l; })); } }))));
}
async function start() {
  on = true; state = 'starting'; why = ''; draw();
  try { const r = await ctx.call('receiver', { on: true, air: await args() }); $('iName').textContent = r.name; draw(); } catch (e) { on = false; state = ''; why = e.message; draw(); }
}
export function stop() { on = false; state = ''; why = ''; ctx.call('receiver', { on: false }).catch(() => {}); draw(); }
/** What the core says of the receiver. A phone that shares its screen is opened in this window. */
export function heard(d) {
  if (d.transport !== undefined) { way = d.transport; if (ctx.live?.mode === 'air') ctx.live.transport = way; return 'way'; } // it can be known before the picture is there
  if (d.state === 'mirroring') d.phone.transport = way; else way = undefined;
  if (!on) return;
  state = d.state; why = d.why || '';
  if (d.state === 'waiting' && d.bonjour === false) why = 'ยังไม่เห็นตัวรับใน Bonjour ไฟร์วอลล์หรือสิทธิ์เครือข่ายภายในอาจบล็อกอยู่';
  if (d.state === 'connecting' && d.name) why = `${d.name} ${d.model || ''}`.trim();
  if (d.state === 'stopped') on = false;
  if (d.state === 'trusted') args().then(a => ctx.call('airtrusted', { air: a })).then(phones).catch(() => {});
  draw(d.pin);
}
for (const x of document.querySelectorAll('[name=iway]')) x.onchange = () => { ctx.put('airMode', x.value); state = why = ''; can = null; draw(); look(); };
if (!mac) for (const x of document.querySelectorAll('[name=iway]')) if (['p2p', 'auto'].includes(x.value)) x.closest('label').hidden = true;
$('iPin').onchange = e => ctx.put('airPin', e.target.checked);
$('iGo').onclick = () => (on ? stop() : start());
$('iAgain').onclick = look;
$('iFix').onclick = () => host.link('airplay');
$('iFind').onclick = async () => { const f = await host.pick('โปรแกรม uxplay'); if (f) { ctx.put('uxplay', f); look(); } };
$('openIos').onclick = iosOpen;
