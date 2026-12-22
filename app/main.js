'use strict';
const { app, BrowserWindow, ipcMain, clipboard, shell, dialog, Menu, screen, powerSaveBlocker } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const mac = process.platform === 'darwin', win32 = process.platform === 'win32';
if (process.env.KRAJOK_USERDATA) app.setPath('userData', process.env.KRAJOK_USERDATA);
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
if (!app.requestSingleInstanceLock()) app.quit();

let win, core, endpoint, quitting = false;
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

function startCore() {
  endpoint = new Promise((resolve, reject) => {
    core = spawn(corePath(), [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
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
      if (!quitting) setTimeout(() => { startCore(); win?.webContents.send('core-restarted'); }, 1000);
    });
  });
  endpoint.catch(e => console.error(e.message));
}

function createWindow() {
  win = new BrowserWindow({
    width: 820, height: 640, minWidth: 300, minHeight: 320, show: false, title: 'Krajok',
    backgroundColor: '#151a1b', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(!!settings.pinned);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { win = null; });
}

// The phone gets the keyboard, so the menu keeps only what an app cannot do without.
function menu() {
  if (!mac) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Krajok', submenu: [{ role: 'about', label: 'เกี่ยวกับ Krajok' }, { type: 'separator' }, { role: 'hide', label: 'ซ่อน Krajok' }, { role: 'quit', label: 'ออกจาก Krajok' }] },
    { label: 'หน้าต่าง', submenu: [{ role: 'minimize', label: 'ย่อ' }, { role: 'togglefullscreen', label: 'เต็มจอ' }] },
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
const h = (name, f) => ipcMain.handle(name, (_e, ...a) => f(...a));
h('endpoint', () => endpoint);
h('settings', () => settings);
h('set', (k, v) => { settings[k] = v; save(); if (k === 'pinned') win?.setAlwaysOnTop(!!v); });
h('paste', () => clipboard.readText());
h('png', data => { const f = fresh(outDir('pictures'), 'iPhone ' + stamp(), 'png'); fs.writeFileSync(f, Buffer.from(data)); return f; });
h('rec-open', ext => {
  const f = fresh(outDir('videos'), 'iPhone ' + stamp(), ext === 'mp4' ? 'mp4' : 'webm');
  recs.set(++recId, { f, s: fs.createWriteStream(f) });
  return recId;
});
h('rec-data', (id, data) => new Promise((ok, no) => { const r = recs.get(id); r ? r.s.write(Buffer.from(data), e => e ? no(e) : ok()) : no(new Error('no recording')); }));
h('rec-close', id => new Promise(ok => { const r = recs.get(id); recs.delete(id); r ? r.s.end(() => ok(r.f)) : ok(null); }));
h('reveal', f => { if (typeof f === 'string' && fs.existsSync(f)) shell.showItemInFolder(f); });
h('pick', async (title, ext) => {
  const r = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: ext ? [{ name: title, extensions: ext }] : [] });
  return r.canceled ? null : r.filePaths[0];
});
const links = {
  itunes: 'https://apps.microsoft.com/detail/9np83lwlpz9k',
  uxplay: 'https://github.com/FDH2/UxPlay#building-uxplay-on-macos',
  uxplaywin: 'https://github.com/leapbtw/uxplay-windows',
};
h('link', k => { if (links[k]) shell.openExternal(links[k]); });
h('fullscreen', on => win?.setFullScreen(on ?? !win.isFullScreen()));
h('live', on => {
  if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
});
// Fits the window around a w×h picture plus `side` px of toolbar; without a picture, the home size.
h('fit', (w, h, side) => {
  if (!win || win.isFullScreen() || win.isMaximized()) return;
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

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  load(); menu(); startCore(); createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitting = true; core?.stdin.end(); });
