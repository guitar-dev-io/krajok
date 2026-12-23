import { $, el, host, toast, ctx } from './base.js';

// Commands for the open phone, as `adb shell` runs them. Only the person at this window types them: none of the tools of an AI
// reaches this (ai.js), and a saved one only fills the line.

const saved = () => (Array.isArray(ctx.set.cmds) ? ctx.set.cmds.filter(c => typeof c === 'string') : []);
function rows() {
  $('shSaved').replaceChildren(...saved().map(c => {
    const x = el('button', { type: 'button', className: 'quiet', textContent: '×', title: 'ลบคำสั่งที่บันทึกไว้', onclick: () => { ctx.put('cmds', saved().filter(o => o !== c)); rows(); } });
    x.setAttribute('aria-label', 'ลบคำสั่งที่บันทึกไว้');
    return el('span', {}, el('button', { type: 'button', textContent: c, onclick: () => { $('shCmd').value = c; $('shCmd').focus(); } }), x);
  }));
}
export function shellOpen() {
  $('shOn').textContent = ctx.name; $('shOut').value = ''; $('shEnd').textContent = ''; rows();
  $('shell').showModal(); $('shCmd').select();
}
async function run() {
  const text = $('shCmd').value.trim();
  if (!text || $('shRun').disabled) return;
  $('shRun').disabled = true; $('shEnd').textContent = 'กำลังรัน'; $('shOut').value = '';
  try {
    const r = await ctx.call('shell', { text });
    $('shOut').value = r.out;
    $('shEnd').textContent = r.cut === 'time' ? 'หยุดรอแล้ว คำสั่งไม่จบใน 30 วินาที' : r.cut ? 'แสดงเฉพาะ 256 KB แรก' : r.code ? `จบด้วยรหัส ${r.code}` : r.out ? 'เสร็จแล้ว' : 'เสร็จแล้ว ไม่มีข้อความตอบ';
  } catch (e) { $('shEnd').textContent = e.message; }
  $('shRun').disabled = false;
}
$('shRun').onclick = run;
$('shCmd').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } });
$('shSave').onclick = () => { const c = $('shCmd').value.trim(); if (!c || saved().includes(c)) return; ctx.put('cmds', [...saved(), c].slice(-20)); rows(); };
$('shCopy').onclick = () => { if ($('shOut').value) { host.copy($('shOut').value); toast('คัดลอกแล้ว'); } };
$('shell').addEventListener('close', () => { if (ctx.live) $('screen').focus(); });
