import { $, el, host, root, toast, ctx } from './base.js';
import { filesDir, filesAgain } from './files.js';

// Files dropped on the window. An app (.apk) can be installed or kept on the phone as a file: while it is held over the picture
// there is a place for each. Anything else goes to the phone's chosen folder, or to the folder that is open in “files on the phone”.

let now = null; // [what is done, with what] while a file goes
/** The core tells how much of it went. */
export function sentSays({ name, sent, all }) {
  if (now?.[1] === name && all) toast(`${now[0]} ${name} ${Math.floor(sent / all * 100)}%`, null, 120000);
}
const isApp = name => name.toLowerCase().endsWith(ctx.isDroid() ? '.apk' : '.ipa');
/** `keep`: an app is not installed but goes as any file, to `dir` if there is one. */
export async function sendFile(path, name, keep = false, dir = '') {
  if (!ctx.live || !path) return;
  if (isApp(name) && !(keep && ctx.isDroid())) {
    toast(`กำลังติดตั้ง ${name}`, null, 120000); now = ['กำลังติดตั้ง', name];
    try { await ctx.call('app', { name: 'install', text: path }); toast(`ติดตั้ง ${name} แล้ว`); } catch (e) { toast(`ติดตั้ง ${name} ไม่สำเร็จ: ${e.message}`, null, 9000); }
    now = null; return;
  }
  if (!ctx.isDroid()) return toast('iPhone รับได้เฉพาะไฟล์แอป .ipa ที่เซ็นแล้ว', null, 7000);
  toast(`กำลังส่ง ${name}`, null, 120000); now = ['กำลังส่ง', name];
  try { const to = await ctx.call('push', { text: path, to: dir || ctx.set.droidDir || '' }); toast(`ส่ง ${name} ไปที่ ${to} ในมือถือแล้ว`); } catch (e) { toast(`ส่ง ${name} ไม่สำเร็จ: ${e.message}`, null, 9000); }
  now = null;
}

// ---- held over the window ----

const APK = 'application/vnd.android.package-archive';
/** The names of what is held, where the system tells them before it is dropped (Tauri), and whether an app is among it. */
function held(d) {
  const names = [...(d.files || [])].map(f => f.name), types = [...(d.items || [])].map(i => i.type);
  return { names, app: names.some(isApp) || types.includes(APK) };
}
const zone = (title, note) => el('div', { className: 'zone' }, el('b', { textContent: title }), el('small', { textContent: note }));
let shown = '';
function show(d) {
  const { names, app } = held(d), dir = ctx.set.droidDir || '/sdcard/Download', two = app && ctx.isDroid();
  const key = [two, dir, names.join('/'), ctx.isDroid()].join('|');
  if (shown === key) return; shown = key;
  const what = names.length === 1 ? names[0] : '', box = $('drops');
  box.classList.toggle('two', two);
  box.replaceChildren(...(!ctx.isDroid() ? [zone('วางเพื่อติดตั้งแอป', what || 'เฉพาะไฟล์ .ipa ที่เซ็นแล้ว')]
    : two ? [zone('วางตรงนี้เพื่อติดตั้ง', what || 'ไฟล์ .apk เป็นแอปในมือถือ'), zone('วางตรงนี้เพื่อเก็บเป็นไฟล์', dir)]
      : [zone('วางเพื่อเก็บไว้ในมือถือ', dir)]));
}
/** Which of the two places is under the mouse. */
function over(e) {
  const [a, b] = $('drops').children;
  if (!b) return '';
  const way = e.clientY < b.getBoundingClientRect().top ? 'install' : 'keep';
  a.classList.toggle('hot', way === 'install'); b.classList.toggle('hot', way === 'keep');
  return way;
}
function away() { root.remove('dropping'); $('phoneFiles').classList.remove('takes'); shown = ''; }
/** To be installed or kept: 'install', 'keep' or nothing. For an app that was picked, or of which the system told only as it was dropped. */
export const ask = name => new Promise(ok => {
  const d = $('dropAsk'); $('dropWhat').textContent = name; ctx.input.uncapture();
  d.returnValue = ''; d.onclose = () => { ok(d.returnValue); if (ctx.live) $('screen').focus(); }; d.showModal();
});

let ownDrag = 0;
/** A capture of ours, or a file of the phone, is being dragged out: if it comes back, it is not sent. */
export const draggedOut = () => { ownDrag = Date.now(); };
const withFiles = e => e.dataTransfer?.types.includes('Files');
document.addEventListener('dragover', e => {
  if (!withFiles(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = ctx.live ? 'copy' : 'none';
  if (!ctx.live) return away();
  if (filesDir()) return $('phoneFiles').classList.add('takes'); // into the folder that is open there
  root.add('dropping'); show(e.dataTransfer); over(e);
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) away(); });
document.addEventListener('drop', async e => {
  if (!withFiles(e)) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files].map(f => [host.pathOf(f), f.name]), dir = filesDir();
  let way = dir || !root.contains('dropping') ? '' : over(e); away();
  if (!ctx.live || Date.now() - ownDrag < 60000 && !files.length) return;
  if (Date.now() - ownDrag < 60000 && files.every(([p]) => p.includes('Krajok'))) { ownDrag = 0; return; } // ours, taken out and dropped back
  const app = files.find(([, n]) => isApp(n));
  if (!dir && !way && app && ctx.isDroid() && !(way = await ask(app[1]))) return;
  for (const [p, n] of files) await sendFile(p, n, !!dir || way === 'keep', dir);
  if (dir) filesAgain();
});
