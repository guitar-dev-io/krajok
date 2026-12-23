// window.host of app/preload.js, on Tauri. app/ui runs unchanged on it.
// One window only. What the spike leaves out answers as "not there", or refuses with a message.
(() => {
  const call = (name, ...args) => window.__TAURI_INTERNALS__.invoke('host', { name, args }).catch(e => { throw new Error(e); });
  const on = {}, listen = n => f => { on[n] = f; };
  window.__hostEmit = (n, ...a) => on[n]?.(...a);
  const to = n => (...a) => call(n, ...a), is = v => async () => v;
  const not = async () => { throw new Error('ตัวทดลอง Tauri ยังไม่มีส่วนนี้'); };
  const b64 = async buf => { const r = new FileReader(); return new Promise((ok, no) => { r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = no; r.readAsDataURL(new Blob([buf])); }); };
  window.host = {
    platform: 'darwin', pathOf: () => '',
    endpoint: to('endpoint'), settings: to('settings'), set: to('set'), copy: to('copy'), paste: to('paste'), lang: to('lang'),
    png: async d => call('png', await b64(d)), recOpen: to('recOpen'), recData: async (id, d) => call('recData', id, await b64(d)), recClose: to('recClose'),
    reveal: to('reveal'), openFile: to('openFile'), dirs: to('dirs'), airDir: to('airDir'), about: to('about'),
    phone: (_id, name) => call('title', name ? name + ' · Kajok (Tauri)' : 'Kajok (Tauri)'),
    fullscreen: to('fullscreen'), minimize: to('minimize'), close: to('close'),
    // the sizes of 'fit' in app/main.js, without the remembered places
    fit: async (w, h, side, _anew, room) => {
      if (!w || !h) return call('size', 820, 640);
      const [sw, sh] = Array.isArray(side) ? side : [side || 0, 0], r = room || { ax: 0, ay: 0, m: 0 }, top = outerHeight - innerHeight;
      const k = Math.min((screen.availWidth * .92 - sw - 2 * r.m) / (w * (1 + r.ax)), (screen.availHeight * .9 - top - sh - 2 * r.m) / (h + r.ay * w), 1);
      return call('size', Math.round(w * k * (1 + r.ax) + 2 * r.m) + sw, Math.round((h + r.ay * w) * k + 2 * r.m) + sh);
    },
    number: is(1), phones: is([]), showPhone: is(false), launch: is({}), bluetooth: is(true), capture: is(false), live: is(null), ready: is(null),
    tile: is(1), bare: is(false), glassy: is(false), inset: is(false), update: is(null), aiStatus: is([]), aiReply: is(null),
    newWindow: not, openApp: not, mini: not, pick: not, pickDir: not, link: not, copyImage: not, trash: not, aiInstall: not, aiRemove: not, getUpdate: not, developer: not,
    drag: () => {},
    onAi: listen('ai'), onOpenSettings: listen('open-settings'), onPhones: listen('phones'), onSettings: listen('settings'),
    onBluetoothTaken: listen('bluetooth-taken'), onCaptureLost: listen('capture-lost'), onCoreRestart: listen('core-restarted'), onSeen: listen('seen'),
  };
  // WebKit gives no animation frames to a window out of sight (covered, minimized, on another Space), also with the
  // background throttling off. Kajok draws there too: a recording is made of what it draws. A timer stands in.
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window), wants = new Map();
  let last = 0;
  const run = id => { const w = wants.get(id); if (!w) return; wants.delete(id); caf(w.raf); clearTimeout(w.timer); w.f(performance.now()); };
  const later = id => { const w = wants.get(id); w.timer = setTimeout(run, 0, id); };
  window.requestAnimationFrame = f => { const id = ++last, w = { f }; wants.set(id, w); w.raf = raf(() => run(id)); if (document.hidden) later(id); return id; };
  window.cancelAnimationFrame = id => { const w = wants.get(id); if (w) { wants.delete(id); caf(w.raf); clearTimeout(w.timer); } };
  document.addEventListener('visibilitychange', () => { if (document.hidden) for (const id of wants.keys()) later(id); });
  window.__hostReport = r => call('report', r);
})();
