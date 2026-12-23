import { host, root, toast, ctx } from './base.js';

// Files dropped on the window: an app is installed, anything else goes to the phone's chosen folder.

let now = null; // [what is done, with what] while a file goes
/** The core tells how much of it went. */
export function sentSays({ name, sent, all }) {
  if (now?.[1] === name && all) toast(`${now[0]} ${name} ${Math.floor(sent / all * 100)}%`, null, 120000);
}
export async function sendFile(path, name) {
  if (!ctx.live || !path) return;
  if (/\.(apk|ipa)$/i.test(name) && name.toLowerCase().endsWith(ctx.isDroid() ? '.apk' : '.ipa')) {
    toast(`กำลังติดตั้ง ${name}`, null, 120000); now = ['กำลังติดตั้ง', name];
    try { await ctx.call('app', { name: 'install', text: path }); toast(`ติดตั้ง ${name} แล้ว`); } catch (e) { toast(`ติดตั้ง ${name} ไม่สำเร็จ: ${e.message}`, null, 9000); }
    now = null; return;
  }
  if (!ctx.isDroid()) return toast('iPhone รับได้เฉพาะไฟล์แอป .ipa ที่เซ็นแล้ว', null, 7000);
  toast(`กำลังส่ง ${name}`, null, 120000); now = ['กำลังส่ง', name];
  try { const dir = await ctx.call('push', { text: path, to: ctx.set.droidDir || '' }); toast(`ส่ง ${name} ไปที่ ${dir} ในมือถือแล้ว`); } catch (e) { toast(`ส่ง ${name} ไม่สำเร็จ: ${e.message}`, null, 9000); }
  now = null;
}
let ownDrag = 0;
/** A capture of ours is being dragged out: if it comes back, it is not sent. */
export const draggedOut = () => { ownDrag = Date.now(); };
const withFiles = e => e.dataTransfer?.types.includes('Files');
document.addEventListener('dragover', e => { if (!withFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = ctx.live ? 'copy' : 'none'; root.toggle('dropping', !!ctx.live); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) root.remove('dropping'); });
document.addEventListener('drop', async e => {
  if (!withFiles(e)) return;
  e.preventDefault(); root.remove('dropping');
  if (!ctx.live || Date.now() - ownDrag < 60000 && !e.dataTransfer.files.length) return;
  if (Date.now() - ownDrag < 60000 && [...e.dataTransfer.files].every(f => host.pathOf(f).includes('Krajok'))) { ownDrag = 0; return; } // a capture of ours, taken out and dropped back
  for (const f of e.dataTransfer.files) await sendFile(host.pathOf(f), f.name);
});

