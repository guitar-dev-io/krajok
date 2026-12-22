'use strict';
const { app, BrowserWindow, ipcMain, clipboard, shell, dialog, Menu, screen, powerSaveBlocker } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const mac = process.platform === 'darwin', win32 = process.platform === 'win32';
if (process.env.KRAJOK_USERDATA) app.setPath('userData', process.env.KRAJOK_USERDATA);
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
if (!app.requestSingleInstanceLock()) app.quit();

// One window per phone, each with a core of its own: what goes wrong with one phone leaves the others alone.
// view: { win, core, endpoint, n, phone, live }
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

function createWindow() {
  let n = 1;
  while ([...views].some(v => v.n === n)) n++;
  const last = BrowserWindow.getFocusedWindow()?.getBounds();
  const bare = !!settings.borderless;
  const win = new BrowserWindow({
    width: 820, height: 640, minWidth: 300, minHeight: 320, show: false, title: 'Krajok',
    ...(last ? { x: last.x + 40, y: last.y + 40 } : {}),
    backgroundColor: '#151a1b', autoHideMenuBar: true, frame: !bare,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const v = { win, n, phone: null, live: false, shape: '', side: 0, byUs: 0, mini: null, bare };
  views.add(v);
  startCore(v);
  win.setAlwaysOnTop(!!settings.pinned);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('page-title-updated', e => e.preventDefault()); // the title is the phone's name
  for (const e of ['resize', 'move']) win.on(e, () => remember(v));
  win.on('closed', () => {
    clearTimeout(v.t); views.delete(v); v.core?.stdin.end(); awake(); phones();
    for (const [id, r] of recs) if (r.v === v) { recs.delete(id); r.s.end(); } // what was recorded so far is kept
  });
}

// ---- where a phone's window was, for each phone and each way that it is held ----

const place = v => v.phone + (v.shape ? '|' + v.shape : '');
const put = (v, b) => { v.byUs = Date.now(); v.win.setBounds(b); };
/** Only what the person did counts, not the fitting of the program itself. */
function remember(v) {
  if (!v.live || !v.phone || !v.shape || v.mini || Date.now() - v.byUs < 500) return;
  clearTimeout(v.t);
  v.t = setTimeout(() => {
    const { win } = v;
    if (win.isDestroyed() || !v.live || v.mini || win.isFullScreen() || win.isMaximized() || win.isMinimized()) return;
    const b = win.getBounds();
    settings.places = { ...settings.places, [place(v)]: { ...b, width: b.width - v.side } }; // the toolbar's width can change
    save();
  }, 400);
}
/** The remembered place, unless its display is gone. */
function placed(v) {
  const b = settings.places?.[place(v)];
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
  const a = screen.getDisplayMatching(b).workArea;
  const seen = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) > 80 && b.y >= a.y - 20 && b.y < a.y + a.height - 60;
  return seen ? { ...b, width: b.width + v.side } : null;
}
const tell = (name, data, but) => { for (const v of views) if (v !== but) v.win.webContents.send(name, data); };
/** Every window greys out the phones that another one has. */
const phones = () => { for (const v of views) v.win.webContents.send('phones', [...views].filter(o => o !== v && o.phone).map(o => o.phone)); };

// The phone gets the keyboard, so the menu keeps only what an app cannot do without.
function menu() {
  if (!mac) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Krajok', submenu: [{ role: 'about', label: 'เกี่ยวกับ Krajok' }, { type: 'separator' }, { role: 'hide', label: 'ซ่อน Krajok' }, { role: 'quit', label: 'ออกจาก Krajok' }] },
    { label: 'หน้าต่าง', submenu: [{ label: 'เปิดอีกเครื่อง', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() }, { label: 'จัดเรียงทุกเครื่อง', click: () => tile() }, { type: 'separator' }, { role: 'minimize', label: 'ย่อ' }, { role: 'togglefullscreen', label: 'เต็มจอ' }] },
  ]));
}

const outDir = kind => {
  const d = path.join(app.getPath(kind), 'Krajok');
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };
const fresh = (dir, name, ext) => { let f = path.join(dir, `${name}.${ext}`); for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${name} ${i}.${ext}`); return f; };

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
h('new-window', () => createWindow());
hv('phone', (v, id, name) => { clearTimeout(v.t); v.shape = ''; v.phone = id || null; v.win.setTitle(name ? name + ' · Krajok' : 'Krajok'); phones(); });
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
h('settings', () => settings);
hv('set', (w, k, v) => { if (k === 'places') return; settings[k] = v; save(); tell('settings', settings, w); if (k === 'pinned') for (const o of views) if (!o.mini) o.win.setAlwaysOnTop(!!v); });
h('copy', t => { if (typeof t === 'string') clipboard.writeText(t); });
h('paste', () => clipboard.readText());
h('png', data => { const f = fresh(outDir('pictures'), 'iPhone ' + stamp(), 'png'); fs.writeFileSync(f, Buffer.from(data)); return f; });
hv('rec-open', (v, ext) => {
  const f = fresh(outDir('videos'), 'iPhone ' + stamp(), ext === 'mp4' ? 'mp4' : 'webm');
  recs.set(++recId, { v, f, s: fs.createWriteStream(f) });
  return recId;
});
h('rec-data', (id, data) => new Promise((ok, no) => { const r = recs.get(id); r ? r.s.write(Buffer.from(data), e => e ? no(e) : ok()) : no(new Error('no recording')); }));
h('rec-close', id => new Promise(ok => { const r = recs.get(id); recs.delete(id); r ? r.s.end(() => ok(r.f)) : ok(null); }));
h('reveal', f => { if (typeof f === 'string' && fs.existsSync(f)) shell.showItemInFolder(f); });
hv('pick', async (v, title, ext) => {
  const r = await dialog.showOpenDialog(v.win, { title, properties: ['openFile'], filters: ext ? [{ name: title, extensions: ext }] : [] });
  return r.canceled ? null : r.filePaths[0];
});
const links = {
  itunes: 'https://apps.microsoft.com/detail/9np83lwlpz9k',
  uxplay: 'https://github.com/FDH2/UxPlay#building-uxplay-on-macos',
  uxplaywin: 'https://github.com/leapbtw/uxplay-windows',
};
h('link', k => { if (links[k]) shell.openExternal(links[k]); });
hv('fullscreen', ({ win }, on) => win.setFullScreen(on ?? !win.isFullScreen()));
hv('live', (v, on) => { v.live = !!on; awake(); });
// Fits the window around a w×h picture plus `side` px of toolbar; without a picture, the home size.
// The place that this phone's window had before goes first, unless `anew` asks for the picture's own size.
hv('fit', (v, w, h, side, anew) => {
  const { win } = v;
  v.side = side || 0; v.shape = w && h ? (w > h ? 'wide' : 'tall') : '';
  if (v.mini) return w && h && small(v, w, h);
  if (win.isFullScreen() || win.isMaximized()) return;
  if (v.shape) {
    if (anew && settings.places?.[place(v)]) { delete settings.places[place(v)]; save(); }
    const b = placed(v);
    if (b) return put(v, b);
  }
  const b = win.getBounds(), area = screen.getDisplayMatching(b).workArea;
  let cw = 820, ch = 640;
  if (w && h) {
    const f = win.getContentBounds(), dw = b.width - f.width, dh = b.height - f.height;
    const maxW = area.width * .92 - dw - side, maxH = area.height * .9 - dh;
    const k = Math.min(maxW / w, maxH / h, 1);
    cw = Math.round(w * k) + side + dw; ch = Math.round(h * k) + dh;
  }
  const x = Math.round(b.x + (b.width - cw) / 2), y = Math.round(b.y + (b.height - ch) / 2);
  put(v, {
    x: Math.max(area.x, Math.min(x, area.x + area.width - cw)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - ch)), width: cw, height: ch,
  });
});

// ---- a small window over everything else, and all windows side by side ----

function small(v, w, h) {
  const f = v.win.getBounds(), c = v.win.getContentBounds(), a = screen.getDisplayMatching(f).workArea, k = 420 / Math.max(w, h);
  const width = Math.round(w * k) + f.width - c.width, height = Math.round(h * k) + f.height - c.height;
  put(v, v.mini.set ? { x: Math.min(f.x, a.x + a.width - width), y: Math.min(f.y, a.y + a.height - height), width, height }
    : { x: a.x + a.width - width - 24, y: a.y + a.height - height - 24, width, height });
  v.mini.set = true;
}
hv('mini', (v, on, w, h) => {
  const { win } = v;
  if (on === !!v.mini) return on;
  if (on) {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    v.mini = { back: win.getBounds() };
    win.setMinimumSize(120, 120);
    win.setAlwaysOnTop(true, 'floating');
    if (mac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (w && h) small(v, w, h);
  } else {
    const { back } = v.mini;
    v.mini = null;
    win.setMinimumSize(300, 320);
    win.setAlwaysOnTop(!!settings.pinned);
    if (mac) win.setVisibleOnAllWorkspaces(false);
    put(v, back);
  }
  return on;
});
/** Rows and columns with the most room for pictures of the shape w×h. */
function grid(n, area, w, h) {
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols), k = Math.min(area.width / cols / w, area.height / rows / h);
    if (!best || k > best.k) best = { cols, rows, k };
  }
  return best;
}
function tile() {
  const all = [...views].filter(v => v.live && !v.mini && !v.win.isFullScreen()).sort((a, b) => a.n - b.n);
  if (all.length < 2) return all.length;
  const area = screen.getDisplayMatching(all[0].win.getBounds()).workArea, wide = all.filter(v => v.shape === 'wide').length * 2 > all.length;
  const { cols, rows } = grid(all.length, area, wide ? 2 : 1, wide ? 1 : 2), w = Math.floor(area.width / cols), h = Math.floor(area.height / rows);
  all.forEach((v, i) => {
    if (v.win.isMinimized()) v.win.restore();
    if (v.win.isMaximized()) v.win.unmaximize();
    put(v, { x: area.x + (i % cols) * w, y: area.y + Math.floor(i / cols) * h, width: w, height: h });
    v.win.moveTop();
  });
  return all.length;
}
h('tile', tile);
hv('minimize', ({ win }) => win.minimize());
hv('close', ({ win }) => win.close());
hv('bare', v => v.bare);

app.on('second-instance', () => createWindow());
app.whenReady().then(() => {
  load(); menu(); createWindow();
  app.on('activate', () => { if (!views.size) createWindow(); });
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitting = true; for (const v of views) v.core?.stdin.end(); });
