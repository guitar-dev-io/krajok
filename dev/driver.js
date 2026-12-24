// The e2e tests work the window through this. Electron by default, with Playwright; with KAJOK_APP=<Kajok on Tauri, built with
// the feature `driver`> that program instead, whose WebView Playwright cannot reach: the part of its API that the tests use.
//   KAJOK_APP=desktop/target/release/kajok node dev/e2e_android.js        KAJOK_NATIVE=1: with the picture shown by macOS itself
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net'), path = require('path');
process.env.KRAJOK_ADB_START = 'no'; // when the fake server ends first, the core must not start a real one in its place (core/src/adb.rs)
const exe = process.env.KAJOK_APP && path.resolve(process.env.KAJOK_APP);
if (!exe) { // ELECTRON_APP=<a packed Kajok, with app/ in its Resources>: where dev/node_modules has no Electron of its own
  const { _electron } = require('playwright-core'), own = process.env.ELECTRON_APP && path.resolve(process.env.ELECTRON_APP, 'Contents/MacOS/Krajok');
  module.exports = { _electron: own ? { launch: o => _electron.launch({ ...o, executablePath: own, args: (o.args || []).filter(a => a !== '--no-sandbox' && !/[\\/]app$/.test(a)) }) } : _electron, tauri: false };
}
else {
  const wait = ms => new Promise(r => setTimeout(r, ms)), code = f => (typeof f === 'function' ? `(${f})` : `(() => (${f}))`), js = v => (v === undefined ? 'undefined' : JSON.stringify(v));
  class Emitter { constructor() { this.l = {}; } on(e, f) { (this.l[e] ??= []).push(f); return this; } once(e, f) { const g = x => { this.off(e, g); f(x); }; return this.on(e, g); } off(e, f) { this.l[e] = (this.l[e] || []).filter(g => g !== f); } emit(e, x) { for (const f of [...this.l[e] || []]) f(x); }
    waitForEvent(e, o = {}) { const f = typeof o === 'function' ? o : o.predicate; return new Promise((ok, no) => { const t = setTimeout(() => no(new Error('Timeout waiting for the event ' + e)), o.timeout ?? 30000), g = x => { if (f && !f(x)) return; clearTimeout(t); this.off(e, g); ok(x); }; this.on(e, g); }); } }
  class Locator {
    constructor(p, s, nth) { Object.assign(this, { p, s, nth }); }
    get o() { return this.nth === undefined ? {} : { nth: this.nth }; }
    first() { return new Locator(this.p, this.s, 0); } last() { return new Locator(this.p, this.s, -1); } nth(n) { return new Locator(this.p, this.s, n); }
    locator(s) { return new Locator(this.p, this.s + ' ' + s); }
    count() { return this.p.do('count', this.s); } allTextContents() { return this.p.do('texts', this.s); } boundingBox() { return this.p.do('box', this.s, this.o); } scrollIntoViewIfNeeded() { return this.p.do('into', this.s, this.o); }
    click(o) { return this.p.do('click', this.s, { ...o, ...this.o }); } textContent(o) { return this.p.do('text', this.s, { ...o, ...this.o }); } innerText(o) { return this.p.do('inner', this.s, { ...o, ...this.o }); }
    fill(v) { return this.p.do('fill', this.s, v, this.o); } blur() { return this.p.do('blur', this.s); } focus() { return this.p.do('focus', this.s); } isVisible() { return this.p.do('visible', this.s); } inputValue() { return this.p.do('value', this.s, this.o); }
    getAttribute(n) { return this.p.do('attr', this.s, n, this.o); } evaluate(f, a) { return this.p.$eval(this.s, f, a); } evaluateAll(f, a) { return this.p.$$eval(this.s, f, a); } waitFor(o) { return this.p.do('find', this.s, { ...o, ...this.o }); }
  }
  class Page extends Emitter {
    constructor(app, id) {
      super(); Object.assign(this, { app, id, shut: false }); this.loaded = new Promise(r => { this.isLoaded = r; });
      this.mouse = { move: async (x, y, o = {}) => { const n = o.steps || 1, [a, b] = this.at || [0, 0]; for (let i = 1; i <= n; i++) await this.do('move', a + (x - a) * i / n, b + (y - b) * i / n); this.at = [x, y]; },
        down: (o = {}) => this.do('down', o.button), up: (o = {}) => this.do('up', o.button), wheel: (x, y) => this.do('wheel', x, y),
        click: async (x, y, o = {}) => { await this.mouse.move(x, y); await this.do('down', o.button); if (o.delay) await wait(o.delay); await this.do('up', o.button); }, dblclick: async (x, y) => { await this.mouse.click(x, y); await this.do('down', 'left', 2); await this.do('up', 'left', 2); } };
      this.keyboard = { down: k => this.do('key', 'keydown', k), up: k => this.do('key', 'keyup', k), insertText: t => this.do('insert', t), type: async t => { for (const c of t) await this.keyboard.press(c); },
        press: async k => { const l = k === '+' ? ['+'] : k.split('+'), last = l.pop(); for (const m of l) await this.keyboard.down(m); await this.keyboard.down(last); await this.keyboard.up(last); for (const m of l.reverse()) await this.keyboard.up(m); } };
    }
    async js(body) { await this.loaded; return this.app.ask({ win: this.id, eval: `__drive(@ID@, () => ${body})` }); }
    do(what, ...a) { return this.js(`__do(${[what, ...a].map(js).join(', ')})`); }
    evaluate(f, a) { return this.js(`${code(f)}(${js(a)})`); } $eval(s, f, a) { return this.js(`__do('on', ${js(s)}, ${code(f)}, ${js(a)})`); } $$eval(s, f, a) { return this.js(`__do('onAll', ${js(s)}, ${code(f)}, ${js(a)})`); }
    async waitForFunction(f, a, o = {}) { const end = Date.now() + (o.timeout ?? 30000); for (;;) { const r = await this.evaluate(f, a); if (r) return r; if (Date.now() > end) throw new Error('Timeout waiting for ' + f); await wait(50); } }
    waitForSelector(s, o) { return this.do('find', s, o || {}); } waitForTimeout(ms) { return wait(ms); } waitForLoadState() { return this.loaded; } click(s, o) { return this.do('click', s, o || {}); } dblclick(s, o) { return this.do('click', s, { ...o, count: 2 }); }
    textContent(s, o) { return this.do('text', s, o); } innerText(s, o) { return this.do('inner', s, o); } getAttribute(s, n, o) { return this.do('attr', s, n, o); } inputValue(s) { return this.do('value', s); }
    isVisible(s) { return this.do('visible', s); } async isHidden(s) { return !await this.do('visible', s); } isDisabled(s) { return this.do('disabled', s); } async isEnabled(s) { return !await this.do('disabled', s); } isChecked(s) { return this.do('checked', s); } isFocused(s) { return this.do('focused', s); }
    fill(s, v, o) { return this.do('fill', s, v, o); } focus(s) { return this.do('focus', s); } selectOption(s, v) { return this.do('select', s, v); } check(s) { return this.do('check', s, true); } uncheck(s) { return this.do('check', s, false); } setChecked(s, on) { return this.do('check', s, on); }
    async press(s, k) { await this.do('focus', s); return this.keyboard.press(k); } dispatchEvent(s, t, i) { return this.do('fire', s, t, i); } locator(s) { return new Locator(this, s); }
    async screenshot() { /* the WebView gives none; the tests keep theirs only to be looked at */ }
    async reload() { this.loaded = new Promise(r => { this.isLoaded = r; }); await this.app.ask({ win: this.id, eval: 'setTimeout(() => location.reload()); __TAURI_INTERNALS__.invoke("host", { name: "driver", args: [{ id: @ID@, value: true }] })' }); return this.loaded; }
    bringToFront() { return this.app.ask({ do: 'focus', win: this.id }); } isClosed() { return this.shut; } async close() { if (this.shut) return; const gone = this.waitForEvent('close'); this.app.ask({ do: 'close', win: this.id }).catch(() => {}); await gone; }
  }
  class App extends Emitter {
    constructor() { super(); this.pages = []; this.waits = new Map(); this.n = 0; }
    ask(q) { const id = ++this.n; return new Promise((ok, no) => { if (!this.s || this.over) return no(new Error('the program is not there')); this.waits.set(id, [ok, no]); this.s.write(JSON.stringify({ ...q, id, ...(q.eval && { eval: q.eval.replaceAll('@ID@', id) }) }) + '\n'); }); }
    page(id) { return this.pages.find(p => p.id === id); }
    heard(m) {
      if (m.window) { if (!this.page(m.window)) { const p = new Page(this, m.window); this.pages.push(p); this.emit('window', p); } } else if (m.closed) { const p = this.page(m.closed); if (p) { p.shut = true; this.pages = this.pages.filter(o => o !== p); p.emit('close', p); } } else if (m.event) {
        if (m.event === 'load' && !this.page(m.win)) this.heard({ window: m.win }); // its page can be quicker than the word of it
        const p = this.page(m.win); if (m.event === 'load') p?.isLoaded(); else if (m.event === 'pageerror') p?.emit('pageerror', new Error(m.text)); else p?.emit('console', { type: () => m.type, text: () => m.text });
      } else { const w = this.waits.get(m.id); this.waits.delete(m.id); if (w) m.error !== undefined ? w[1](new Error(m.error)) : w[0](m.value); }
    }
    windows() { return [...this.pages]; } async firstWindow() { const p = this.pages[0] || await this.waitForEvent('window'); await p.loaded; return p; } process() { return this.p; }
    /** Electron's windows as the tests know them: read once before `f` runs; what it asks of them is done in order, before this returns. */
    async evaluate(f, a) {
      const now = await this.ask({ do: 'windows' }); let line = Promise.resolve(); const ask = q => (line = line.then(() => this.ask(q)));
      const rect = b => ({ ...b }), one = w => ({ id: w.id, getTitle: () => w.title, getBounds: () => rect(w.bounds), getContentBounds: () => rect(w.content), getSize: () => [w.bounds.width, w.bounds.height], getPosition: () => [w.bounds.x, w.bounds.y], getContentSize: () => [w.content.width, w.content.height],
        isMinimized: () => w.minimized, isVisible: () => w.visible, isFullScreen: () => w.fullscreen, isAlwaysOnTop: () => w.top, isDestroyed: () => false, isFocused: () => ask({ do: 'focused', win: w.id }), emit: n => ask({ do: 'emit', win: w.id, what: n }), webContents: { send: n => ask({ do: 'send', win: w.id, what: n }) },
        setBounds: b => { Object.assign(w.bounds, b); ask({ do: 'bounds', win: w.id, to: w.bounds }); }, setSize: (x, y) => { Object.assign(w.bounds, { width: x, height: y }); ask({ do: 'bounds', win: w.id, to: w.bounds }); }, setPosition: (x, y) => { Object.assign(w.bounds, { x, y }); ask({ do: 'bounds', win: w.id, to: w.bounds }); },
        ...Object.fromEntries(['minimize', 'restore', 'hide', 'show', 'focus', 'close'].map(n => [n, () => ask({ do: n, win: w.id })])) });
      const all = now.map(one);
      const r = await f({ app: { focus: () => ask({ do: 'focus', win: all[0].id }) }, BrowserWindow: { getAllWindows: () => all }, clipboard: { readText: () => this.pages[0].evaluate(() => host.paste()), writeText: t => ask({ do: 'copy', text: t }) } }, a);
      await line;
      return r;
    }
    async browserWindow(p) { return { evaluate: (f, a) => this.evaluate(({ BrowserWindow }) => f(BrowserWindow.getAllWindows().find(w => w.id === p.id), a)) }; }
    async close() { if (this.over) return; const gone = new Promise(r => this.p.once('exit', r)); this.ask({ do: 'quit' }).catch(() => {}); await Promise.race([gone, wait(6000).then(() => this.p.kill('SIGKILL'))]); }
  }
  const launch = async ({ args = [], env = process.env, timeout = 30000 } = {}) => {
    const app = new App(), own = args.filter(a => a !== '--no-sandbox' && !/[\\/]app$/.test(a));
    if (process.env.KAJOK_NATIVE && env.KRAJOK_USERDATA) { const f = path.join(env.KRAJOK_USERDATA, 'settings.json'); let was = {}; try { was = JSON.parse(fs.readFileSync(f)); } catch { /* none yet */ } fs.writeFileSync(f, JSON.stringify({ ...was, native: true })); }
    const server = net.createServer(s => { app.s = s; let b = ''; s.setEncoding('utf8'); s.on('error', () => {}); s.on('data', d => { b += d; for (let i; (i = b.indexOf('\n')) >= 0;) { const l = b.slice(0, i); b = b.slice(i + 1); app.heard(JSON.parse(l)); } }); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    app.p = spawn(exe, own, { env: { ...env, KAJOK_DRIVER: '127.0.0.1:' + server.address().port }, stdio: ['ignore', process.env.V ? 'inherit' : 'ignore', 'inherit'] });
    const out = () => { try { app.p.kill('SIGKILL'); } catch { /* gone */ } }; process.on('exit', out);
    app.p.on('exit', () => { app.over = true; server.close(); app.s?.destroy(); for (const p of app.pages) { p.shut = true; p.emit('close', p); } app.pages = []; for (const [, no] of app.waits.values()) no(new Error('the program ended')); app.emit('close'); });
    const end = Date.now() + timeout; while (!app.pages.length) { if (app.over || Date.now() > end) throw new Error('Kajok did not start'); await wait(20); }
    return app;
  };
  module.exports = { _electron: { launch }, tauri: true };
}
