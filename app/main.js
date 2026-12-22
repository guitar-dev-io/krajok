'use strict';
const { app, BrowserWindow, ipcMain, clipboard, ClipboardItem, shell, systemPreferences, dialog, Menu, nativeImage, screen, powerSaveBlocker } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const ai = require('./ai.js'), args = require('./args.js');

const mac = process.platform === 'darwin', win32 = process.platform === 'win32';
if (process.env.KRAJOK_USERDATA) app.setPath('userData', process.env.KRAJOK_USERDATA);
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
let launch = args.parse(process.argv.slice(1)); // ways of input for this run; the settings stay as they are
if (launch.bad.length) console.error(`krajok: ${launch.bad.join(' ')} is not supported, use sdk or uhid`);
if (!app.requestSingleInstanceLock({ launch })) app.quit();

// One window per phone, each with a core of its own: what goes wrong with one phone leaves the others alone.
// view: { win, core, endpoint, n, phone, live, launch, mouse }
const views = new Set();
let quitting = false;
const file = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {};
const load = () => { try { settings = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { settings = {}; } };
const save = () => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify(settings, null, 1));
  fs.renameSync(file() + '.tmp', file());
};

function corePath() {
  if (process.env.KRAJOK_CORE) return process.env.KRAJOK_CORE;
  return path.join(process.resourcesPath, 'krajok-core' + (win32 ? '.exe' : ''));
}

function startCore(v) {
  v.endpoint = new Promise((resolve, reject) => {
    const core = v.core = spawn(corePath(), [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let buf = '';
    core.stdout.on('data', d => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i > 0) { try { resolve(JSON.parse(buf.slice(0, i))); } catch (e) { reject(e); } buf = ''; }
    });
    core.stderr.on('data', d => console.error(String(d).trim()));
    core.on('error', reject);
    core.on('exit', code => {
      reject(new Error('krajok-core หยุดทำงาน (' + code + ')'));
      if (!quitting && views.has(v)) setTimeout(() => { if (!views.has(v)) return; startCore(v); v.win.webContents.send('core-restarted'); }, 1000);
    });
  });
  v.endpoint.catch(e => console.error(e.message));
}

function createWindow(given = launch) {
  let n = 1;
  while ([...views].some(v => v.n === n)) n++;
  const last = BrowserWindow.getFocusedWindow()?.getBounds();
  const win = new BrowserWindow({
    width: 820, height: 640, minWidth: 300, minHeight: 320, show: false, title: 'Krajok',
    ...(last ? { x: last.x + 40, y: last.y + 40 } : {}),
    backgroundColor: '#151a1b', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const v = { win, n, phone: null, live: false, launch: given, mouse: false };
  v.ready = new Promise(r => { v.isReady = r; });
  views.add(v);
  startCore(v);
  win.setAlwaysOnTop(!!settings.pinned);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('page-title-updated', e => e.preventDefault()); // the title is the phone's name
  for (const e of ['blur', 'minimize', 'hide']) win.on(e, () => free(v));
  win.on('closed', () => { views.delete(v); v.core?.stdin.end(); awake(); phones(); });
  return v;
}
const tell = (name, data, but) => { for (const v of views) if (v !== but) v.win.webContents.send(name, data); };
// A window that lent the computer's mouse to its phone takes it back.
const free = v => { if (v.mouse) { v.mouse = false; v.win.webContents.send('capture-lost'); } };
/** Every window greys out the phones that another one has. */
const phones = () => { for (const v of views) v.win.webContents.send('phones', [...views].filter(o => o !== v && o.phone).map(o => o.phone)); };

// The phone gets the keyboard, so the menu keeps only what an app cannot do without.
function menu() {
  if (!mac) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Krajok', submenu: [{ role: 'about', label: 'เกี่ยวกับ Krajok' }, { type: 'separator' }, { label: 'ตั้งค่า…', accelerator: 'Cmd+,', click: () => { const v = [...views].find(o => o.win.isFocused()) || [...views][0]; v?.win.webContents.send('open-settings'); } }, { type: 'separator' }, { role: 'hide', label: 'ซ่อน Krajok' }, { role: 'quit', label: 'ออกจาก Krajok' }] },
    { label: 'หน้าต่าง', submenu: [{ label: 'เปิดอีกเครื่อง', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() }, { type: 'separator' }, { role: 'minimize', label: 'ย่อ' }, { role: 'togglefullscreen', label: 'เต็มจอ' }] },
  ]));
}

const outDir = kind => {
  const d = path.join(app.getPath(kind), 'Krajok');
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };
const fresh = (dir, name, ext) => { let f = path.join(dir, `${name}.${ext}`); for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${name} ${i}.${ext}`); return f; };

// Only files made here can be dragged, opened or thrown away by the window.
const made = new Set();
const own = f => typeof f === 'string' && made.has(f) && fs.existsSync(f);
const called = v => (v.name || 'iPhone').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').trim().slice(0, 60) || 'iPhone';
const recs = new Map();
let recId = 0, blocker = null;
function awake() {
  const on = [...views].some(v => v.live);
  if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
}
const h = (name, f) => ipcMain.handle(name, (_e, ...a) => f(...a));
const hv = (name, f) => ipcMain.handle(name, (e, ...a) => { const v = [...views].find(o => o.win.webContents === e.sender); return v && f(v, ...a); });
hv('endpoint', v => v.endpoint);
hv('number', v => v.n);
h('new-window', () => { createWindow(); });
hv('phone', (v, id, name) => { v.phone = id || null; v.name = name; v.win.setTitle(name ? name + ' · Krajok' : 'Krajok'); phones(); });
h('show-phone', id => { const v = [...views].find(o => o.phone === id); if (!v) return false; if (v.win.isMinimized()) v.win.restore(); v.win.focus(); return true; });
hv('phones', v => [...views].filter(o => o !== v && o.phone).map(o => o.phone));
// The computer is one mouse: one window at a time has it. A polite one does not take it from another.
hv('bluetooth', async (v, on, polite) => {
  if (!on) { v.bt = false; return true; }
  const others = [...views].filter(o => o !== v && o.bt);
  if (others.length && polite) return false;
  for (const o of others) { o.bt = false; o.win.webContents.send('bluetooth-taken'); }
  v.bt = true;
  if (others.length) await new Promise(r => setTimeout(r, 600)); // until the other one is off the air
  return true;
});
hv('capture', async (v, on) => {
  if (!on) { v.mouse = false; return true; }
  if (v.win.isMinimized() || !v.win.isVisible()) return false;
  for (const o of views) if (o !== v) free(o);
  v.mouse = true;
  await v.win.webContents.executeJavaScript('0', true); // Alt alone is no user gesture for the browser, which wants one
  return v.mouse;
});
hv('launch', v => v.launch);
h('settings', () => settings);
hv('set', (w, k, v) => { settings[k] = v; save(); tell('settings', settings, w); if (k === 'input') w.launch = launch = { bad: [] }; if (k === 'ai') setAi(!!v); if (k === 'pinned') for (const o of views) o.win.setAlwaysOnTop(!!v); });
h('paste', () => clipboard.readText());
hv('png', (v, data) => { const f = fresh(outDir('pictures'), called(v) + ' ' + stamp(), 'png'); fs.writeFileSync(f, Buffer.from(data)); made.add(f); return f; });
h('copy-image', async f => { if (own(f)) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([fs.readFileSync(f)], { type: 'image/png' }) })]); });
h('open-file', f => (own(f) ? shell.openPath(f) : null));
h('trash', async f => { if (own(f)) { await shell.trashItem(f); made.delete(f); } });
// A real file drag: it can be dropped in any program.
ipcMain.on('drag', (e, f, picture) => {
  if (!own(f)) return;
  const icon = nativeImage.createFromDataURL(String(picture));
  if (!icon.isEmpty()) e.sender.startDrag({ file: f, icon });
});
hv('rec-open', (v, ext) => {
  const f = fresh(outDir('videos'), called(v) + ' ' + stamp(), ext === 'mp4' ? 'mp4' : 'webm');
  recs.set(++recId, { f, s: fs.createWriteStream(f) });
  return recId;
});
h('rec-data', (id, data) => new Promise((ok, no) => { const r = recs.get(id); r ? r.s.write(Buffer.from(data), e => e ? no(e) : ok()) : no(new Error('no recording')); }));
h('rec-close', id => new Promise(ok => { const r = recs.get(id); recs.delete(id); r ? r.s.end(() => { made.add(r.f); ok(r.f); }) : ok(null); }));
h('reveal', f => { if (typeof f === 'string' && fs.existsSync(f)) shell.showItemInFolder(f); });
hv('pick', async (v, title, ext) => {
  const r = await dialog.showOpenDialog(v.win, { title, properties: ['openFile'], filters: ext ? [{ name: title, extensions: ext }] : [] });
  return r.canceled ? null : r.filePaths[0];
});
const links = {
  itunes: 'https://apps.microsoft.com/detail/9np83lwlpz9k',
  uxplay: 'https://github.com/FDH2/UxPlay#building-uxplay-on-macos',
  camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  uxplaywin: 'https://github.com/leapbtw/uxplay-windows',
};
h('link', k => { if (links[k]) shell.openExternal(links[k]); });
hv('fullscreen', ({ win }, on) => win.setFullScreen(on ?? !win.isFullScreen()));
hv('live', (v, on) => { v.live = !!on; awake(); });
// Fits the window around a w×h picture plus `side` px of toolbar; without a picture, the home size.
hv('fit', ({ win }, w, h, side) => {
  if (win.isFullScreen() || win.isMaximized()) return;
  const b = win.getBounds(), area = screen.getDisplayMatching(b).workArea;
  let cw = 820, ch = 640;
  if (w && h) {
    const f = win.getContentBounds(), dw = b.width - f.width, dh = b.height - f.height;
    const maxW = area.width * .92 - dw - side, maxH = area.height * .9 - dh;
    const k = Math.min(maxW / w, maxH / h, 1);
    cw = Math.round(w * k) + side + dw; ch = Math.round(h * k) + dh;
  }
  const x = Math.round(b.x + (b.width - cw) / 2), y = Math.round(b.y + (b.height - ch) / 2);
  win.setBounds({
    x: Math.max(area.x, Math.min(x, area.x + area.width - cw)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - ch)), width: cw, height: ch,
  });
});

// ---- AI control ----

const aiFile = () => path.join(app.getPath('userData'), 'mcp.json');
let gate = null, aiId = 0;
const waiting = new Map();
const setAi = on => { gate ??= ai.door(aiFile(), aiRun); return on ? gate.open().catch(e => console.error('ai: ' + e.message)) : gate.close(); };
const inWindow = async (v, tool, args) => {
  await v.ready;
  return new Promise((ok, no) => {
    const id = ++aiId, t = setTimeout(() => { waiting.delete(id); no(new Error('The phone did not answer in time')); }, 140000);
    waiting.set(id, r => { clearTimeout(t); waiting.delete(id); ok(r); });
    v.win.webContents.send('ai', id, tool, args);
  });
};
hv('ai-reply', (_v, id, r) => waiting.get(id)?.(r));
hv('ready', v => v.isReady());
async function aiRun(tool, a) {
  const all = [...views], id = typeof a.phone === 'string' ? a.phone : '';
  if (!all.length) return { error: 'Krajok has no open window' };
  if (tool === 'list_phones') return inWindow(all[0], tool, { open: all.filter(v => v.phone).map(v => v.phone) });
  let v = id && all.find(o => o.phone === id);
  if (tool === 'connect_phone') {
    if (!id) return { error: 'Say which phone: take its id from list_phones' };
    return inWindow(v || all.find(o => !o.phone) || createWindow(), tool, { phone: id });
  }
  if (id && !v) return { error: `The phone ${id} is not open. Use connect_phone first` };
  const open = all.filter(o => o.live);
  if (!v && open.length !== 1) return { error: open.length ? 'Several phones are open. Say which one with `phone`: ' + open.map(o => o.phone).join(', ') : 'No phone is open. Use list_phones, then connect_phone' };
  return inWindow(v || open[0], tool, a);
}
const aiList = () => ai.clients(app.getPath('home'), process.env, process.platform);
const aiArgs = () => [corePath(), ['mcp', aiFile()]];
h('ai-status', () => ai.status(aiList(), ...aiArgs()));
h('ai-install', () => {
  // macOS runs a program that was not moved out of Downloads from a place that changes each time
  if (corePath().includes('/AppTranslocation/')) return ['ย้าย Krajok ไปไว้ในโฟลเดอร์ Applications แล้วเปิดใหม่ก่อน'];
  return ai.install(aiList(), ...aiArgs());
});
h('ai-remove', () => ai.remove(aiList()));
h('about', () => ({ version: app.getVersion(), camera: mac ? systemPreferences.getMediaAccessStatus('camera') : null }));

app.on('second-instance', (_e, _argv, _dir, d) => { const l = d?.launch; createWindow(l && (l.mouse || l.keyboard || l.bad.length) ? l : launch); });
app.whenReady().then(() => {
  load(); menu(); if (settings.ai) setAi(true); createWindow();
  app.on('activate', () => { if (!views.size) createWindow(); });
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitting = true; gate?.close(); for (const v of views) v.core?.stdin.end(); });
