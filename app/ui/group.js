import { $, press, toast, ctx } from './base.js';

// One phone leads, those in the other windows do the same. Off until asked for, and never remembered: a tap that reaches
// several phones must not be a surprise. The windows are of one origin, so the browser's own channel carries it: places are
// shares of the shown picture, and each window makes of them what its own phone needs.

const line = new BroadcastChannel('kajok-group'), me = crypto.randomUUID();
const with_ = new Map(); // of a leader: window -> its phone's name
let leading = false, leader = null; // leader: { id, name } of the window that this one follows
const may = () => !!ctx.live && !ctx.live.app && !ctx.input.still; // view only stays out of it, and so does an app's own window
const say = m => line.postMessage({ ...m, from: me });

function show() {
  $('group').hidden = !leading && !leader;
  $('groupSays').textContent = leading ? (with_.size ? `ควบคุมพร้อมกันอีก ${with_.size} เครื่อง` : 'ยังไม่มีเครื่องอื่นที่เปิดอยู่') : leader ? `ทำตาม ${leader.name}` : '';
  $('groupSays').title = [...with_.values()].join(', ');
  press('group', leading);
}
function unfollow() { if (leader) { leader = null; ctx.input.release(true); } show(); }

/** What this window did to its phone, for the others. */
export function relay(m) { if (leading) say({ do: m }); }
export const leads = () => leading;
export function lead(on = !leading) {
  if (on === leading || on && (!ctx.live || ctx.live.app)) return;
  if (on) { unfollow(); leading = true; with_.clear(); say({ lead: ctx.name }); toast('แตะ เลื่อน พิมพ์ และปุ่มย้อนกลับ หน้าโฮม สลับแอป เสียง จะไปทุกเครื่องที่เปิดอยู่ เครื่องที่ตั้งดูอย่างเดียวไม่ทำตาม', null, 8000); }
  else { ctx.input.release(); leading = false; with_.clear(); say({ end: true }); }
  show();
}
/** This window has another phone now, or none, or is only to be watched: `here` says that it can take part. */
export function groupAgain(here = may()) {
  if (!ctx.live) lead(false);
  if (leader && !here) { say({ out: true, to: leader.id }); unfollow(); }
  if (here && !leading && !leader) say({ ask: true });
}
line.onmessage = ({ data: m }) => {
  if (m.to && m.to !== me) return;
  if (m.lead !== undefined) { // the last one to lead does
    if (leading) { leading = false; with_.clear(); ctx.input.release(); }
    if (may()) { leader = { id: m.from, name: m.lead }; say({ here: ctx.name, to: m.from }); }
    show();
  } else if (m.ask) { if (leading) say({ lead: ctx.name, to: m.from }); }
  else if (m.here !== undefined) { if (leading) { with_.set(m.from, m.here); show(); } }
  else if (m.out) { if (with_.delete(m.from)) show(); }
  else if (m.end) { if (leader?.id === m.from) unfollow(); }
  else if (m.do && leader?.id === m.from && may()) ctx.input.echo(m.do);
};
addEventListener('pagehide', () => { if (leading) say({ end: true }); else if (leader) say({ out: true, to: leader.id }); });
$('groupOff').onclick = () => { if (leading) lead(false); else { say({ out: true, to: leader.id }); unfollow(); } $('screen').focus(); };
