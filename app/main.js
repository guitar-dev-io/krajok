'use strict';
const { app, BrowserWindow, ipcMain, clipboard, ClipboardItem, shell, systemPreferences, dialog, Menu, nativeImage, screen, powerSaveBlocker, net } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const ai = require('./ai.js'), args = require('./args.js');

const mac = process.platform === 'darwin', win32 = process.platform === 'win32';
// The app is shown as Kajok. productName, the bundle id, the file names and the folders keep the old name, Krajok:
// the settings (userData), the single instance and what other programs point to hang on them.
app.setAboutPanelOptions({ applicationName: 'Kajok - Mirror', credits: 'Mirror. Control. Connect.' });
// glass: the desktop shows through the window, blurred by the system (vibrancy on a Mac, acrylic on Windows 11)
const glassy = mac || (win32 && +require('os').release().split('.')[2] >= 22621), glassOn = () => glassy && settings.glass !== false;
const TOP = 28, SOLID = '#151a1b', glassOf = on => (!on ? {} : mac ? { vibrancy: 'under-window', visualEffectState: 'active' } : { backgroundMaterial: 'acrylic' });
function glass(win, on = glassOn()) {
  if (mac) win.setVibrancy(on ? 'under-window' : null, { animationDuration: 120 }); else if (glassy) win.setBackgroundMaterial(on ? 'acrylic' : 'none');
  win.setBackgroundColor(on ? '#00000000' : SOLID);
}
if (process.env.KRAJOK_USERDATA) app.setPath('userData', process.env.KRAJOK_USERDATA);
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
let launch = args.parse(process.argv.slice(1)); // ways of input for this run; the settings stay as they are
if (launch.bad.length) console.error(`krajok: ${launch.bad.join(' ')} is not supported, use sdk or uhid, and direct or relative for --pointer-mode; --start-app takes a package name`);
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
    const core = v.core = spawn(corePath(), [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...(settings.adb && { KRAJOK_ADB: settings.adb }) } });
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
  let n = given.term ? 1000 : 1; // the low numbers are for windows of phones
  while ([...views].some(v => v.n === n)) n++;
  const last = BrowserWindow.getFocusedWindow()?.getBounds();
  const bare = !!settings.borderless && !given.term, inset = mac && !bare && glassOn(); // glass reaches the top of the window, under the window's buttons
  const win = new BrowserWindow({
    width: 820, height: 640, minWidth: 300, minHeight: 320, show: false, title: 'Kajok - Mirror',
    ...(last ? { x: last.x + 40, y: last.y + 40 } : {}),
    backgroundColor: glassOn() ? '#00000000' : SOLID, ...glassOf(glassOn()), autoHideMenuBar: true, frame: !bare, ...(inset ? { titleBarStyle: 'hiddenInset' } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const v = { win, n, phone: null, live: false, launch: given, mouse: false, shape: '', side: [0, 0], byUs: 0, mini: null, bare, inset };
  v.ready = new Promise(r => { v.isReady = r; });
  views.add(v);
  startCore(v);
  win.setAlwaysOnTop(!!settings.pinned);
  win.loadFile(path.join(__dirname, 'ui', given.term ? 'term.html' : 'index.html'));
  win.once('ready-to-show', () => win.show());
  // out of sight or not: the page is not told itself, as it is not throttled in the background (backgroundThrottling)
  // what it is, not what the event says: macOS tells of a hide also when a window only changes its level (the floating window)
  let seen = true;
  const look = () => { if (win.isDestroyed()) return; const now = win.isVisible() && !win.isMinimized(); if (now !== seen) win.webContents.send('seen', seen = now); };
  for (const e of ['minimize', 'hide', 'restore', 'show', 'focus', 'resize', 'move']) win.on(e, () => setTimeout(look, 50));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('page-title-updated', e => e.preventDefault()); // the title is the phone's name
  for (const e of ['blur', 'minimize', 'hide']) win.on(e, () => free(v));
  for (const e of ['resize', 'move']) win.on(e, () => remember(v));
  win.on('closed', () => {
    clearTimeout(v.t); views.delete(v); v.core?.stdin.end(); awake(); phones();
    for (const [id, r] of recs) if (r.v === v) { recs.delete(id); r.s.end(); } // what was recorded so far is kept
  });
  return v;
}

// ---- where a phone's window was, for each phone and each way that it is held ----

// `place` is the phone itself, by whichever way it is connected; `phone` the way it is open now
const place = (v, id = v.place) => id + (v.shape ? '|' + v.shape : '');
const put = (v, b) => { v.byUs = Date.now(); v.ours = b; v.win.setBounds(b); };
/** The window is as the program just made it: a change right after that, to another size, is the person's. */
const ours = v => { const b = v.win.getBounds(), o = v.ours; return Date.now() - v.byUs < 500 && !!o && ['x', 'y', 'width', 'height'].every(k => o[k] === undefined || Math.abs(b[k] - o[k]) <= 2); };
/** Only what the person did counts, not the fitting of the program itself. */
function remember(v) {
  if (!v.live || !v.phone || !v.shape || v.mini || ours(v)) return;
  clearTimeout(v.t);
  v.t = setTimeout(() => {
    const { win } = v;
    if (win.isDestroyed() || !v.live || v.mini || win.isFullScreen() || win.isMaximized() || win.isMinimized()) return;
    const b = win.getBounds(), was = settings.places?.[place(v)];
    if (v.low) { if (!was) return; b.width = was.width + v.side[0]; b.height = was.height + v.side[1]; } // the terminal's room is not the phone's
    settings.places = { ...settings.places, [place(v)]: { ...b, width: b.width - v.side[0], height: b.height - v.side[1] } }; // the toolbar's size and side can change
    save();
  }, 400);
}
/** The remembered place, unless its display is gone. */
function placed(v) {
  const b = settings.places?.[place(v)] ?? settings.places?.[place(v, v.phone)]; // the second: as it was kept before
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
  const a = screen.getDisplayMatching(b).workArea;
  const seen = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) > 80 && b.y >= a.y - 20 && b.y < a.y + a.height - 60;
  if (!seen) return null;
  const n = { ...b, width: Math.max(v.low || 0, b.width + v.side[0]), height: b.height + v.side[1] }, low = a.y + a.height;
  // a terminal under the phone: what was in sight stays in sight
  if (v.side[1] && b.y + b.height <= low && n.y + n.height > low) { n.height = Math.min(n.height, a.height); n.y = low - n.height; }
  return n;
}
const tell = (name, data, but) => { for (const v of views) if (v !== but) v.win.webContents.send(name, data); };
// A window that lent the computer's mouse to its phone takes it back.
const free = v => { if (v.mouse) { v.mouse = false; v.win.webContents.send('capture-lost'); } };
/** Every window greys out the phones that another one has. */
const phones = () => { for (const v of views) { const l = [...views].filter(o => o !== v && o.phone); v.win.webContents.send('phones', l.map(o => o.phone), l.map(o => o.place)); } };

// The phone gets the keyboard, so the menu keeps only what an app cannot do without.
const langNow = () => settings.lang || (app.getPreferredSystemLanguages().some(l => /^th(-|$)/i.test(l)) ? 'th' : 'en');
const T = (th, en) => (langNow() === 'en' ? en : th);
function menu() {
  if (!mac) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Kajok', submenu: [{ role: 'about', label: T('เกี่ยวกับ Kajok', 'About Kajok') }, { type: 'separator' }, { label: T('ตั้งค่า…', 'Settings…'), accelerator: 'Cmd+,', click: () => { const l = [...views].filter(o => !o.launch.term), v = l.find(o => o.win.isFocused()) || l[0] || createWindow(); v.ready.then(() => v.win.webContents.send('open-settings')); } }, { type: 'separator' }, { role: 'hide', label: T('ซ่อน Kajok', 'Hide Kajok') }, { role: 'quit', label: T('ออกจาก Kajok', 'Quit Kajok') }] },
    { label: T('หน้าต่าง', 'Window'), submenu: [{ label: T('เปิดอีกเครื่อง', 'Open another phone'), accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() }, { label: T('จัดเรียงทุกเครื่อง', 'Arrange all phones'), click: () => tile() }, { type: 'separator' }, { role: 'minimize', label: T('ย่อ', 'Minimize') }, { role: 'togglefullscreen', label: T('เต็มจอ', 'Full screen') }] },
  ]));
}

// Where captures go: the folder chosen in the settings, or Krajok in the system's own Pictures and Movies.
const OWN = { pictures: 'shotDir', videos: 'recDir' };
// KRAJOK_HOME, in the tests: their own Pictures and Movies, not the ones of the person at the computer
const plainDir = kind => path.join(process.env.KRAJOK_HOME ? path.join(process.env.KRAJOK_HOME, kind === 'pictures' ? 'Pictures' : 'Movies') : app.getPath(kind), 'Krajok');
const outDir = kind => {
  for (const d of [settings[OWN[kind]], plainDir(kind)].filter(Boolean)) {
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch { /* a drive that is gone: the usual one */ }
  }
  throw new Error('เขียนไฟล์ในโฟลเดอร์ที่เลือกไม่ได้');
};
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };
const fresh = (dir, name, ext) => { let f = path.join(dir, `${name}.${ext}`); for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${name} ${i}.${ext}`); return f; };

// Only files made here can be dragged, opened or thrown away by the window.
const made = new Set();
// What was taken from the phone to be dragged out waits here until Kajok ends; it is ours too.
let outbox = null;
const waits = f => { try { return !!outbox && fs.realpathSync(f).startsWith(fs.realpathSync(outbox) + path.sep) && fs.statSync(f).isFile(); } catch { return false; } };
const own = f => typeof f === 'string' && (made.has(f) && fs.existsSync(f) || waits(f));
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
// a terminal of the computer, whose adb goes to this phone
h('open-term', (serial, name) => { createWindow({ term: { serial: String(serial || ''), name: String(name || '') } }); });
hv('phone', (v, id, name, key) => { clearTimeout(v.t); if (!(v.live && id && v.place === (key || id))) v.shape = ''; v.phone = id || null; v.place = key || id || null; v.name = name; v.win.setTitle(name ? name + ' · Kajok' : 'Kajok - Mirror'); phones(); });
const showPhone = id => { const v = [...views].find(o => o.phone === id); if (!v) return false; if (v.win.isMinimized()) v.win.restore(); v.win.focus(); return true; };
h('show-phone', showPhone);
// App Mode: one app of an Android phone in a window of its own, on a display of its own; the same app again comes to the front
h('open-app', (udid, pkg, name, key) => {
  // the latest first, one for each app of each phone: the launcher shows them
  settings.appRecent = [{ key: key || udid, udid, pkg, name: name || pkg, at: Date.now() }, ...(settings.appRecent || []).filter(r => !(r.pkg === pkg && r.key === (key || udid)))].slice(0, 12);
  save(); tell('settings', settings);
  if (showPhone(`${udid}#${pkg}`)) return 'shown';
  createWindow({ ...launch, app: { udid, pkg, name } }); return 'opened';
});
/** From the command line: --start-app=<package> -s <serial>. Without a serial, the phone it was last opened on; and where it was on none, the page looks for the one that is here. */
const appFromArgs = l => {
  if (!l?.app) return null;
  const was = (settings.appRecent || []).find(r => r.pkg === l.app.pkg && (!l.app.serial || r.udid === 'adb:' + l.app.serial || r.key === l.app.serial));
  const udid = l.app.serial ? 'adb:' + l.app.serial : was?.udid;
  return { udid: udid || '', pkg: l.app.pkg, name: was?.name || l.app.pkg };
};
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
/** What was chosen in the settings goes before what the command line said about the same thing. */
const chosen = (k, { mouse, keyboard, pointer }) => ({ ...(k === 'input' ? { pointer } : { mouse, keyboard }), bad: [] });
h('settings', () => settings);
h('air-dir', () => path.join(app.getPath('userData'), 'airplay'));
h('dirs', () => ({ shot: settings.shotDir || plainDir('pictures'), rec: settings.recDir || plainDir('videos'), shotOwn: !!settings.shotDir, recOwn: !!settings.recDir }));
hv('pick-dir', async (v, title, at) => {
  const r = await dialog.showOpenDialog(v.win, { title, defaultPath: at, properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
h('lang', () => langNow());
hv('set', (w, k, v) => { if (k === 'places') return; settings[k] = v; save(); tell('settings', settings, w); if (k === 'lang') menu(); if (k === 'input' || k === 'pointer') w.launch = launch = chosen(k, w.launch); if (k === 'ai') setAi(!!v); if (k === 'pinned') for (const o of views) if (!o.mini) o.win.setAlwaysOnTop(!!v); if (k === 'glass') for (const o of views) glass(o.win); });
h('copy', t => { if (typeof t === 'string') clipboard.writeText(t); });
h('paste', () => clipboard.readText());
hv('png', (v, data) => { const f = fresh(outDir('pictures'), called(v) + ' ' + stamp(), 'png'); fs.writeFileSync(f, Buffer.from(data)); made.add(f); return f; });
h('copy-image', async f => { if (own(f)) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([fs.readFileSync(f)], { type: 'image/png' }) })]); });
h('open-file', f => (own(f) ? shell.openPath(f) : null));
h('trash', async f => { if (own(f)) { await shell.trashItem(f); made.delete(f); } });
// A real file drag: it can be dropped in any program.
h('outbox', () => (outbox ??= fs.mkdtempSync(path.join(app.getPath('temp'), 'Krajok-files-'))));
ipcMain.on('drag', (e, f, picture) => {
  const files = [f].flat();
  if (!files.length || !files.every(own)) return;
  const icon = nativeImage.createFromDataURL(String(picture));
  if (!icon.isEmpty()) e.sender.startDrag({ file: files[0], ...(files.length > 1 ? { files } : {}), icon });
});
hv('rec-open', (v, ext) => {
  const f = fresh(outDir('videos'), called(v) + ' ' + stamp(), ext === 'mp4' ? 'mp4' : 'webm');
  recs.set(++recId, { v, f, s: fs.createWriteStream(f) });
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
  airplay: 'x-apple.systempreferences:com.apple.AirDrop-Handoff-Settings.extension',
  apk: 'https://github.com/guitar-dev-io/krajok/releases/latest/download/Kajok-Companion.apk',
  itunes: 'https://apps.microsoft.com/detail/9np83lwlpz9k',
  uxplay: 'https://github.com/FDH2/UxPlay#building-uxplay-on-macos',
  camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  uxplaywin: 'https://github.com/leapbtw/uxplay-windows',
};
h('link', k => { if (links[k]) shell.openExternal(links[k]); });
hv('fullscreen', ({ win }, on) => win.setFullScreen(on ?? !win.isFullScreen()));
hv('live', (v, on) => { v.live = !!on; awake(); });
// Fits the window around a w×h picture plus the toolbar, `side`: [width, height] it takes (a number: its width); without a picture, the home size.
// The place that this phone's window had before goes first, unless `anew` asks for the picture's own size.
hv('fit', (v, w, h, side, anew, room) => { // room: what a frame around the picture takes, see frame.js
  const { win } = v;
  v.low = room?.low || 0; // a terminal under the phone: the window is not narrower than this
  v.side = Array.isArray(side) ? side : [side || 0, 0]; const [sw, sh] = v.side; v.shape = w && h ? (w > h ? 'wide' : 'tall') : '';
  if (v.mini) return w && h && small(v, w, h);
  if (win.isFullScreen() || win.isMaximized()) return;
  if (v.shape) {
    if (anew && settings.places?.[place(v)]) { delete settings.places[place(v)]; delete settings.places[place(v, v.phone)]; save(); }
    const b = placed(v);
    if (b) return put(v, b);
  }
  const b = win.getBounds(), area = screen.getDisplayMatching(b).workArea;
  let cw = 820, ch = 640;
  if (w && h) {
    const f = win.getContentBounds(), dw = b.width - f.width, dh = b.height - f.height + (v.inset ? TOP : 0);
    const maxW = area.width * .92 - dw - sw, maxH = area.height * (v.low ? .98 : .9) - dh - sh;
    const r = room || { ax: 0, ay: 0, m: 0 }, k = Math.min((maxW - 2 * r.m) / (w * (1 + r.ax)), (maxH - 2 * r.m) / (h + r.ay * w), 1);
    cw = Math.max(v.low, Math.round(w * k * (1 + r.ax) + 2 * r.m) + sw) + dw; ch = Math.round((h + r.ay * w) * k + 2 * r.m) + sh + dh;
  }
  const x = Math.round(b.x + (b.width - cw) / 2), y = Math.round(b.y + (b.height - ch) / 2);
  put(v, {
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
  const all = [...views].filter(v => !v.launch.term), id = typeof a.phone === 'string' ? a.phone : '';
  if (!all.length) return { error: 'Kajok has no open window' };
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
// KRAJOK_HOME: the tests' own home, so they never touch the real files of Claude and Codex (on a Mac, app.getPath('home') does not follow HOME)
const aiList = () => ai.clients(process.env.KRAJOK_HOME || app.getPath('home'), process.env, process.platform);
const aiArgs = () => [corePath(), ['mcp', aiFile()]];
h('ai-status', () => ai.status(aiList(), ...aiArgs()));
h('ai-install', gone => {
  // macOS runs a program that was not moved out of Downloads from a place that changes each time
  if (corePath().includes('/AppTranslocation/')) return ['ย้าย Kajok (ไฟล์ Krajok.app) ไปไว้ในโฟลเดอร์ Applications แล้วเปิดใหม่ก่อน'];
  return ai.install(gone ? aiList().filter(ai.gone) : aiList(), ...aiArgs()); // or only mend those that lost their Kajok
});
h('ai-remove', () => ai.remove(aiList()));
h('about', () => ({ version: app.getVersion(), camera: mac ? systemPreferences.getMediaAccessStatus('camera') : null, dev: OWNER, devName: settings.devName || OWNER }));

// ---- a newer Kajok on GitHub: told about, never put in by itself ----

const OWNER = 'guitar-dev-io', REPO = OWNER + '/krajok';
/** 1.6.4 is later than 1.6.4-rc.1, and that later than 1.6.3. Only what GitHub calls the latest is asked about, which no rc is. */
const later = (a, b) => { const n = s => s.split('-')[0].split('.').map(p => +p || 0), x = n(a), y = n(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return !a.includes('-') && b.includes('-'); };
let latest = null, told = false;
async function github(p) {
  const r = await net.fetch('https://api.github.com/' + p, { headers: { 'User-Agent': 'Krajok', Accept: 'application/vnd.github+json' } });
  if (r.status === 404) return null; // no release yet
  if (!r.ok) throw new Error(r.status === 403 ? 'GitHub ให้ถามได้จำกัดต่อชั่วโมง ลองใหม่ภายหลัง' : 'GitHub ตอบ ' + r.status);
  return r.json();
}
h('update', async force => {
  if (!force && (!app.isPackaged || settings.updates === false)) return null; // asked for, from the source it is not
  if (force || !latest || Date.now() - latest.at > 6 * 3600e3) {
    const [rel, who] = await Promise.all([github(`repos/${REPO}/releases/latest`), github('users/' + OWNER).catch(() => null)]);
    if (who?.name && who.name !== settings.devName) { settings.devName = who.name; save(); }
    const version = rel?.tag_name?.replace(/^v/, '') || null, want = mac ? `-mac-${process.arch}.zip` : win32 ? '-windows-x64.zip' : null;
    const file = want && rel?.assets?.find(a => a.name.startsWith('Krajok-') && a.name.endsWith(want))?.browser_download_url;
    latest = { at: Date.now(), current: app.getVersion(), version, newer: !!version && later(version, app.getVersion()), page: rel?.html_url || `https://github.com/${REPO}/releases`, file: file || null };
  }
  const tell = latest.newer && !told; if (!force) told ||= latest.newer; // one window says it, once
  return { ...latest, tell, devName: settings.devName || OWNER };
});
h('get-update', () => { if (latest) shell.openExternal(latest.file || latest.page); });
h('developer', () => shell.openExternal('https://github.com/' + OWNER));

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
    if (v.inset) win.setWindowButtonVisibility(false);
    win.setMinimumSize(120, 120);
    win.setAlwaysOnTop(true, 'floating');
    if (mac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (w && h) small(v, w, h);
  } else {
    const { back } = v.mini;
    v.mini = null;
    win.setMinimumSize(300, 320);
    if (v.inset) win.setWindowButtonVisibility(true);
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
hv('glassy', () => glassy);
hv('inset', v => v.inset);

app.on('second-instance', (_e, _argv, _dir, d) => {
  const l = d?.launch, a = appFromArgs(l);
  if (a) return (a.udid && showPhone(`${a.udid}#${a.pkg}`)) || createWindow({ ...launch, app: a });
  createWindow(l && (l.mouse || l.keyboard || l.pointer || l.bad.length) ? l : launch);
});
app.whenReady().then(() => {
  load(); menu(); if (settings.ai) setAi(true);
  const a = appFromArgs(launch); createWindow(a ? { ...launch, app: a } : launch);
  app.on('activate', () => { if (!views.size) createWindow(); });
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { if (outbox) fs.rmSync(outbox, { recursive: true, force: true }); });
app.on('before-quit', () => { quitting = true; gate?.close(); for (const v of views) v.core?.stdin.end(); });
