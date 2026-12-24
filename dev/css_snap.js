// The computed style of every element in many states of the window, written to a file: run before and after a change to
// the CSS, and compare the two with `node css_snap.js --diff a.json b.json`. Nothing here is a test of its own.
const { _electron } = require('playwright-core');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path');
if (process.argv[2] === '--diff') {
  const [a, b] = process.argv.slice(3).map(f => JSON.parse(fs.readFileSync(f, 'utf8'))); let n = 0;
  for (const s of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[s] || {}, y = b[s] || {};
    for (const e of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (!x[e] || !y[e]) { if (n++ < 60) console.log(`${s} | ${e}: only in ${x[e] ? 'before' : 'after'}`); continue; }
      for (const p of Object.keys(x[e])) if (x[e][p] !== y[e][p] && n++ < 60) console.log(`${s} | ${e} | ${p}: ${x[e][p]} → ${y[e][p]}`);
    }
  }
  console.log(n ? n + ' differences' : 'same'); process.exit(n ? 1 : 0);
}
const out = process.argv[2], show = process.argv[3], tmp = fs.mkdtempSync('/tmp/krajokcss-'), wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const fake = spawn('python3', [__dirname + '/fake_adb.py', tmp + '/adb.log'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(Buffer.byteLength(q).toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_ADB_START: 'no', KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), all = {};
  if (show) await w.evaluate(q => { window.SHOW = q; }, show); // a selector whose every property is kept, to see what differs
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 40, width: 820, height: 700 }));
  const snap = async name => {
    await wait(450);
    all[name] = await w.evaluate(() => {
      const f = document.getElementById('fps'); if (f) f.innerHTML = '<b>60</b>FPS'; // the same at every snapshot
      const r = {}, skip = /^(transition|animation|will-change|caret|cursor$)/;
      const key = e => { let k = ''; for (let x = e; x && x !== document.documentElement; x = x.parentElement) k = '/' + x.tagName.toLowerCase() + (x.id ? '#' + x.id : '') + ':' + [...x.parentElement.children].indexOf(x) + k; return k; };
      for (const e of [document.documentElement, ...document.querySelectorAll('body *')]) {
        if (e.closest('svg') && e.tagName !== 'svg') continue;
        const c = getComputedStyle(e), b = e.getBoundingClientRect(), s = {};
        let all = '', h = 2166136261; // every property, as one hash: what differs is then looked at with --show
        all = [...c].filter(p => !skip.test(p)).sort().map(p => p + ':' + (p.startsWith('--') ? c.getPropertyValue(p).replace(/\s+/g, '') : c.getPropertyValue(p)) + ';').join(''); // custom properties come in no set order, and keep the spaces they were written with
        for (let i = 0; i < all.length; i++) { h ^= all.charCodeAt(i); h = Math.imul(h, 16777619); }
        s['@style'] = (h >>> 0).toString(36);
        if (window.SHOW && e.matches(window.SHOW)) s['@all'] = all;
        s['@box'] = [b.x, b.y, b.width, b.height].map(v => Math.round(v)).join(',');
        const a = getComputedStyle(e, '::after'); if (a.content !== 'none') s['::after'] = [a.content, a.display, a.position, a.width, a.height, a.background, a.border].join(' ');
        r[key(e) || 'html'] = s;
      }
      return r;
    });
  };
  const both = async (name, act) => { // with the system's glass and without, light and dark
    for (const scheme of ['light', 'dark']) {
      await w.emulateMedia({ colorScheme: scheme });
      for (const glass of [true, false]) { await w.evaluate(g => document.documentElement.classList.toggle('glass', g), glass); if (act) await act(); await snap(`${name} ${scheme}${glass ? ' glass' : ''}`); }
    }
  };
  const root = (c, on) => w.evaluate(([c, on]) => document.documentElement.classList.toggle(c, on), [c, on]);
  await tell('test:authorize'); await w.waitForSelector('.dev .go:not([disabled])', { timeout: 9000 });
  await both('home'); if (process.env.SNAP_ONLY) { fs.writeFileSync(out, JSON.stringify(all)); await app.close(); fake.kill(); return; }
  await root('bare', true); await both('home bare'); await root('bare', false);
  await w.click('#openSettings'); await both('settings'); await w.keyboard.press('Escape');
  await w.setViewportSize({ width: 500, height: 640 }); await snap('home narrow'); await w.click('#openSettings'); await snap('settings narrow'); await w.keyboard.press('Escape');
  await w.setViewportSize({ width: 820, height: 672 });
  await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(2000);
  await both('live');
  for (const side of ['left', 'top', 'bottom']) { await root('bar-' + side, true); await both('live ' + side); await root('nobar', true); await snap('live nobar ' + side); await root('nobar', false); await root('bar-' + side, false); }
  await root('nobar', true); await both('live nobar'); await root('nobar', false);
  await root('bare', true); await both('live bare'); await root('bare', false);
  await root('mini', true); await snap('live mini'); await root('inset', true); await snap('live mini inset'); await root('mini', false); await snap('live inset'); await root('inset', false);
  await root('framed', true); await snap('live framed'); await root('framed', false);
  await root('dropping', true); await snap('live dropping'); await root('dropping', false);
  await w.click('#b-menu'); await both('more menu'); await w.keyboard.press('Escape');
  await w.click('#b-view'); await both('view'); await w.keyboard.press('Escape');
  await w.click('#openSettings').catch(() => {}); await w.evaluate(() => document.getElementById('openSettings')?.click()); await both('settings live'); await w.keyboard.press('Escape');
  await w.click('#b-shot'); await w.waitForSelector('.shot img'); await both('shot');
  await w.evaluate(() => { document.getElementById('ai').hidden = false; }); await both('ai'); await w.evaluate(() => { document.getElementById('ai').hidden = true; });
  await w.evaluate(() => { document.getElementById('bt').hidden = false; document.getElementById('bt').innerHTML = '<h2>t</h2><p>p</p><ol><li>a</li></ol><div class="acts"><button>b</button></div>'; }); await both('bt');
  await root('bar-top', true); await snap('bt top'); await root('bar-top', false); await w.evaluate(() => { document.getElementById('bt').hidden = true; });
  await w.evaluate(() => krajok.call && document.getElementById('toast').classList.add('on')); await both('toast');
  fs.writeFileSync(out, JSON.stringify(all)); console.log(Object.keys(all).length + ' states');
  await app.close(); fake.kill();
})().catch(e => { console.error(e); process.exit(1); });
