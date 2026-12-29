import { $, el, host, toast, ctx } from './base.js';
import { Health } from './health.js';
import { wayName } from './ways.js';

// What the picture does, why it is not fluent, and the same as text for someone who helps.

export const health = new Health();
const way = () => (ctx.live?.way ? wayName(ctx.live.way) : '');
const short = () => ({ way: ctx.live?.way === 'usb' ? 'สายช้า' : 'เน็ตช้า', computer: 'คอมช้า' }[health.now] ?? '');

const SAYS = {
  ok: () => ['ภาพลื่นปกติ', ''],
  still: () => ['จอมือถือนิ่งอยู่', 'มือถือส่งภาพเมื่อมีอะไรขยับเท่านั้น FPS ต่ำตอนนี้จึงไม่ใช่ปัญหา'],
  way: () => (ctx.live?.way === 'usb' ? ['ภาพมาช้าที่สาย USB', 'เสียบเข้าคอมพิวเตอร์โดยตรง ลองสายหรือช่องอื่น หรือลดคุณภาพภาพ'] : ['ภาพมาช้าที่เครือข่าย', 'ใช้ WiFi 5 GHz ขยับเข้าใกล้เราเตอร์ ใช้สาย USB หรือลดคุณภาพภาพ']),
  computer: () => ['คอมพิวเตอร์แสดงภาพไม่ทัน', 'ปิดโปรแกรมที่ใช้เครื่องหนัก หรือลดขนาดภาพและ FPS'],
};

/** Once a second, while a phone is open. */
export function second(s) {
  health.add(s);
  const t = short();
  $('fps').classList.toggle('slow', !!t); $('fpsWhy').textContent = t; $('fpsWhy').hidden = !t;
  if ($('stats').open) draw();
}
function draw() {
  if (!ctx.live) return $('stats').close();
  const s = health.past.at(-1), [title, help] = SAYS[health.now](), v = ctx.screen;
  $('stTitle').textContent = title; $('stTitle').className = ['way', 'computer'].includes(health.now) ? 'warn' : ''; $('stHelp').textContent = help; $('stHelp').hidden = !help;
  if (!s) return;
  const row = (name, now, sum, unit = '') => (now == null ? [] : [el('tr', {}, el('th', { textContent: name }), ...[now, sum?.[0], sum?.[1]].map(x => el('td', { textContent: x == null ? '–' : x + unit })))]);
  const mbps = x => (x == null ? null : +(x / 1000).toFixed(1));
  $('stRows').replaceChildren(
    ...row('มือถือส่งมา (FPS)', s.sent, health.sum('sent', Math.min)), ...row('มาถึงหน้าต่าง (FPS)', s.came, health.sum('came', Math.min)), ...row('แสดงบนจอ (FPS)', s.shown, health.sum('shown', Math.min)),
    ...row('ช้ากว่าปกติ', s.lag, health.sum('lag'), ' ms'), ...row('ปริมาณข้อมูล', mbps(s.kbps), health.sum('kbps') && [mbps(health.sum('kbps')[0])], ' Mbps'), ...(s.sys ? [] : row('ภาพที่รอถอดรหัส', s.queue, health.sum('queue'))));
  $('stInfo').textContent = [`${v.w}×${v.h}`, codec(), way()].filter(Boolean).join(' · ');
  const time = at => new Date(at).toLocaleTimeString(undefined, { hour12: false });
  $('stEvents').replaceChildren(...(health.events.length ? health.events.slice(-8).reverse().map(e => el('li', {}, el('time', { textContent: time(e.at) }), el('span', { textContent: e.what }))) : [el('li', { textContent: 'ยังไม่มีอะไรเกิดขึ้น' })]));
}
const codec = () => ({ 1: 'H.264', 2: 'H.265', 3: 'ภาพนิ่ง' }[ctx.screen.codec] ?? '');

export function statsOpen() {
  if (!ctx.live) return;
  ctx.input.release(); ctx.input.uncapture();
  $('stats').onclose = () => { if (ctx.live) $('screen').focus(); };
  if (!$('stats').open) $('stats').showModal();
  draw();
}
$('stCopy').onclick = async () => {
  const l = ctx.live, q = ctx.set.quality || {}, v = ctx.screen;
  const about = await host.about().catch(() => null);
  await host.copy(health.log({
    Kajok: about?.version, computer: navigator.userAgent, phone: `${ctx.isDroid() ? 'Android' : 'iOS'} ${l?.android || l?.ios || ''} ${l?.model || ''}`.trim(), way: l?.way || l?.mode, picture: `${v.w}x${v.h} ${v.str || codecName()}`,
    renderer: v.sys ? 'system' : v.soft ? 'software' : 'browser', quality: JSON.stringify(q), cause: health.now,
  }));
  toast('คัดลอก log แล้ว ในนั้นไม่มีชื่อหรือหมายเลขเครื่อง');
};
const codecName = () => ({ 1: 'H.264', 2: 'H.265', 3: 'JPEG', 4: 'PNG' }[ctx.screen.codec] ?? '');
$('stCheck').onclick = () => { $('stats').close(); $('openDiag').onclick(); };
