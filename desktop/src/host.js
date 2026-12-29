// window.host, which app/ui asks: src/host.rs answers. And what WebKit does not have.
(() => {
  const ask = (name, args) => window.__TAURI_INTERNALS__.invoke('host', { name, args }).catch(e => { throw new Error(typeof e === 'string' ? e : e?.message || String(e)); });
  const call = n => (...a) => ask(n, a);
  // Rust answers on several threads: what changes something goes one after the other, in the order it was asked
  let line = Promise.resolve();
  const turn = n => (...a) => { const r = line.then(() => ask(n, a)); line = r.catch(() => {}); return r; };
  const on = {}, listen = n => f => { (on[n] ??= []).push(f); };
  window.__hostEmit = (n, ...a) => { for (const f of on[n] || []) f(...a); };
  const b64 = buf => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(new Blob([buf])); });
  const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };
  window.host = {
    platform: /Windows/.test(navigator.userAgent) ? 'win32' : 'darwin', pathOf: f => f?.path || '',
    ...Object.fromEntries(['endpoint', 'settings', 'copy', 'paste', 'recClose', 'reveal', 'pick', 'link', 'copyImage', 'openFile', 'trash', 'outbox', 'aiStatus', 'aiInstall', 'aiRemove', 'aiReply', 'ctl', 'about', 'dirs', 'airDir', 'pickDir',
      'lang', 'update', 'getUpdate', 'developer', 'notices', 'licence', 'source', 'ready', 'number', 'newWindow', 'openTerm', 'phones', 'showPhone', 'openApp', 'bluetooth', 'tile', 'minimize', 'close', 'bare', 'glassy', 'inset', 'launch', 'capture'].map(n => [n, call(n)])),
    ...Object.fromEntries(['set', 'phone', 'live', 'fit', 'mini', 'fullscreen'].map(n => [n, turn(n)])),
    settings: turn('settings'), lang: turn('lang'), // after what was set before them
    png: async d => ask('png', [stamp(), await b64(d)]), recOpen: ext => ask('recOpen', [stamp(), ext]), recData: async (id, d) => ask('recData', [id, await b64(d)]),
    drag: (f, picture) => { ask('drag', [f, picture]).catch(() => {}); },
    onAi: listen('ai'), onOpenSettings: listen('open-settings'), onPhones: listen('phones'), onSettings: listen('settings'),
    onBluetoothTaken: listen('bluetooth-taken'), onCaptureLost: listen('capture-lost'), onCoreRestart: listen('core-restarted'), onSeen: listen('seen'),
  };

  // the system shows the picture under the page: src/picture.rs
  if (host.platform === 'darwin') { host.picture = turn('picture'); host.onPicture = listen('picture'); }

  // WebKit gives no animation frames to a window out of sight (covered, minimized, on another Space), also with the
  // background throttling off. A timer stands in: at full speed for a recording, which is made of what is drawn, and else a
  // few times a second. Drawn at full speed with nobody to see it, WebKit's GPU process was seen to grow past 800 MB.
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window), wants = new Map();
  let last = 0;
  const recs = new Set(), { recOpen, recClose } = window.host;
  window.host.recOpen = async ext => { const id = await recOpen(ext); recs.add(id); for (const w of wants.keys()) { clearTimeout(wants.get(w).timer); if (document.hidden) later(w); } return id; };
  window.host.recClose = id => { recs.delete(id); return recClose(id); };
  const run = id => { const w = wants.get(id); if (!w) return; wants.delete(id); caf(w.raf); clearTimeout(w.timer); w.f(performance.now()); };
  const later = id => { const w = wants.get(id); w.timer = setTimeout(run, recs.size || window.__drawAlways ? 0 : 250, id); };
  window.requestAnimationFrame = f => { const id = ++last, w = { f }; wants.set(id, w); w.raf = raf(() => run(id)); if (document.hidden) later(id); return id; };
  window.cancelAnimationFrame = id => { const w = wants.get(id); if (w) { wants.delete(id); caf(w.raf); clearTimeout(w.timer); } };
  document.addEventListener('visibilitychange', () => { if (document.hidden) for (const id of wants.keys()) later(id); });

  // Nor does it look at sizes there. Every observer of the page asks nothing of what it is told but that something changed.
  const watching = new Set(), Native = window.ResizeObserver;
  window.ResizeObserver = class extends Native { constructor(f) { super(f); this.f = f; watching.add(this); } disconnect() { super.disconnect(); watching.delete(this); } };
  addEventListener('resize', () => { if (document.hidden) setTimeout(() => { for (const o of watching) o.f([], o); }, 0); });

  // WKWebView lets no program but Safari lend the mouse to a page. On a Mac the same is made here: the cursor is hidden and held in
  // place, and WebKit still says in movementX how far the mouse went. Escape gives it back, as in a browser.
  if (host.platform === 'darwin') {
    let mine = null;
    const tell = e => (e ? mine = e : mine = null, document.dispatchEvent(new Event('pointerlockchange')));
    const leave = () => { if (!mine) return; ask('hold', [false]).catch(() => {}); tell(null); };
    Object.defineProperty(Document.prototype, 'pointerLockElement', { configurable: true, get: () => mine });
    Element.prototype.requestPointerLock = async function () {
      if (!document.hasFocus()) throw new DOMException('no focus', 'WrongDocumentError');
      const r = this.getBoundingClientRect();
      await ask('hold', [true, r.x + r.width / 2, r.y + r.height / 2]);
      if (!document.hasFocus()) { ask('hold', [false]).catch(() => {}); throw new DOMException('no focus', 'WrongDocumentError'); }
      tell(this);
    };
    Document.prototype.exitPointerLock = leave;
    addEventListener('blur', leave); addEventListener('pagehide', leave);
    addEventListener('keydown', e => { if (mine && e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); leave(); } }, true);
  }

  // -webkit-app-region is Chromium's: the same places move the window here
  document.addEventListener('mousedown', e => {
    if (e.button || !e.target.closest?.('.inset #drag, .inset #top, .bare #home header, .bare #bar') || e.target.closest('button, input, select, a')) return;
    e.preventDefault(); ask(e.detail === 2 ? 'zoomWindow' : 'dragWindow', []).catch(() => {});
  });

  // Files dragged over the window: the system tells Rust, which knows their paths; the page gets the events it knows
  let over = []; // their names come once, as they enter
  listen('file-drag')((type, x, y, paths) => {
    if (type === 'dragenter') { over = paths; type = 'dragover'; }
    if (type === 'dragover') paths = over; else if (type === 'dragleave') over = [];
    const e = new Event(type, { bubbles: true, cancelable: true });
    const files = paths.map(p => ({ path: p, name: p.split(/[\\/]/).pop() }));
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files, dropEffect: 'none' } });
    e.clientX = x; e.clientY = y;
    (document.elementFromPoint(x, y) || document.body).dispatchEvent(e);
  });

  // the browser's own menu (Reload, Back) has no place here; the page's own menus call preventDefault themselves
  document.addEventListener('contextmenu', e => { if (!e.target.closest?.('input, textarea')) e.preventDefault(); });
})();
