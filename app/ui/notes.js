import { host, toast, ctx } from './base.js';

// The phone's notifications on this computer (Android): read as the system lists them, no app on the phone.

let noteTimer = 0, seenNotes = null, appNames = null;
export function startNotes() {
  stopNotes(); ctx.press('notify', !!ctx.set.notify);
  if (!ctx.live || !ctx.isDroid() || !ctx.set.notify) return;
  appNames = {}; ctx.call('apps').then(a => { for (const x of a) appNames[x.id] = x.name; }).catch(() => {}); // names for the notifications
  noteTimer = setInterval(readNotes, 4000); readNotes();
}
export function stopNotes() { clearInterval(noteTimer); noteTimer = 0; seenNotes = null; appNames = null; }
export function notifyOn(on) { ctx.put('notify', on); startNotes(); toast(on ? 'จะแสดงการแจ้งเตือนใหม่ของมือถือบนคอมพิวเตอร์' : 'ปิดการแจ้งเตือนบนคอมพิวเตอร์แล้ว'); }
export async function readNotes() {
  if (!ctx.live || readNotes.busy) return;
  readNotes.busy = true;
  try {
    const list = await ctx.call('notifications'), ids = new Set(list.map(n => n.key + '\n' + n.title + '\n' + n.text));
    // what was there when it began is not new; a message that changes its notification is
    if (seenNotes) list.filter(n => !seenNotes.has(n.key + '\n' + n.title + '\n' + n.text)).slice(0, 3).forEach(showNote);
    if (noteTimer) seenNotes = ids;
  } catch { /* the next one */ } finally { readNotes.busy = false; }
}
async function showNote(n) {
  const app = appNames?.[n.pkg] || n.pkg.split('.').filter(p => !['com', 'org', 'net', 'jp', 'co', 'android', 'app', 'apps'].includes(p)).sort((a, b) => b.length - a.length)[0] || n.pkg, udid = ctx.live.udid;
  const x = new Notification(n.title ? `${n.title}` : app, { body: n.text, tag: n.key, subtitle: app });
  x.onclick = () => { host.showPhone(udid); if (ctx.live?.udid === udid) ctx.call('app', { name: 'launch', text: n.pkg }).catch(() => {}); };
}

