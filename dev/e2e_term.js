// The terminal under the fake Android phone's screen and in windows of its own: a shell of this computer, whose adb goes to that phone.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokterm-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const until = async (f, what, ms = 12000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(60)) { const v = await f(); if (v) return v; } throw new Error('never: ' + what); };
const there = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
let app, fake; const quit = async code => { fake?.kill(); await Promise.race([app?.close().catch(() => {}), wait(5000)]); console.log(tmp); process.exit(code); };
setTimeout(() => { console.error('FAIL too slow'); quit(1); }, 120000);
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th","borderless":true}');
  fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const { LANG, LC_ALL, LC_CTYPE, ...env } = process.env; // as from the Dock
  app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...env, SHELL: '/bin/zsh', HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const errs = [], watch = w => { w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); return w; };
  const a = watch(await app.firstWindow());
  await until(() => a.evaluate(() => !!window.krajok), 'the page');
  // what is on the screen of a terminal, lines that were too long for it put together again
  const text = w => w.evaluate(() => { if (!window.kajokTerm) return ''; const b = kajokTerm.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); s += (l.isWrapped ? '' : '\n') + l.translateToString(true); } return s; });
  const type = (w, s) => w.evaluate(s => kajokTerm.input(s), s), sees = (w, re, what) => until(async () => re.exec(await text(w)), what || String(re));
  const open = async (w, how) => { const p = app.waitForEvent('window'); await how(w); const t = watch(await p); await t.waitForSelector('#term .xterm-screen'); await until(async () => (await text(t)).trim(), 'a prompt'); return t; };

  const h = await open(a, w => w.click('#openTerm'));
  assert.match(await h.evaluate(() => document.getElementById('to').textContent), /เทอร์มินัลของคอมพิวเตอร์/); assert(!await h.isVisible('#phone'));
  await type(h, 'echo "<$ANDROID_SERIAL|$TERM|$PWD|$LANG|${KRAJOK_CORE}>"\r'); const m = await sees(h, /<\|xterm-256color\|([^|]*)\|([^|]*UTF-8)\|>/); assert.equal(fs.realpathSync(m[1]), fs.realpathSync(tmp)); ok('from the home page: a shell of the computer, at home, and none of our own variables in it');
  await a.screenshot({ path: tmp + '/home.png' });
  await type(h, 'echo "ก"สวัสดีที่นี่\r'); await sees(h, /\nกสวัสดีที่นี่/); ok('Thai, in and out');

  await tell('test:authorize'); await a.waitForSelector('.dev .go:not([disabled])', { timeout: 12000 }); await a.click('.dev .go'); await a.waitForSelector('body.live', { timeout: 20000 }); await wait(1200);
  const serial = await a.evaluate(() => krajok.live.udid.slice(4));
  // under the screen: the window makes room for it as far as the display has it, and the keys go to one of the two
  const box = () => a.evaluate(() => { const s = document.getElementById('screen').getBoundingClientRect(), p = document.getElementById('termPane').getBoundingClientRect(); return { h: innerHeight, W: innerWidth, w: Math.round(s.width), sh: Math.round(s.height), low: Math.round(s.bottom), pane: Math.round(p.height), top: Math.round(p.top) }; });
  const log = () => fs.readFileSync(logf, 'utf8').split('\n').length, menu = async () => { await a.click('#b-menu'); await a.click('#b-term'); };
  const b0 = await box(); await menu(); await a.waitForSelector('#termBox .xterm-screen'); await until(async () => (await text(a)).trim(), 'a prompt'); await wait(700); const b1 = await box();
  assert(b1.pane >= 200 && b1.low <= b1.top + 1 && b1.h >= b0.h && b1.W >= 518, JSON.stringify([b0, b1])); assert(await a.evaluate(() => !!document.activeElement.closest('#termBox')), 'the keyboard is the terminal\'s');
  await type(a, 'echo "<$ANDROID_SERIAL>"\r'); await sees(a, new RegExp(`<${serial}>`)); assert.match(await a.evaluate(() => document.getElementById('termTo').textContent), /คำสั่ง adb ไปที่/);
  await a.screenshot({ path: tmp + '/pane.png' });
  const n = log(); await a.evaluate(() => { for (const k of ['keydown', 'keyup']) document.activeElement.dispatchEvent(new KeyboardEvent(k, { code: 'KeyG', key: 'g', bubbles: true, cancelable: true })); }); await wait(300); assert.equal(log(), n, 'the phone got a key of the terminal');
  await a.evaluate(() => document.getElementById('termEdge').dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true }))); await until(async () => (await box()).pane === b1.pane + 20, 'a higher terminal');
  await a.click('#termClose'); await wait(700); const b2 = await box(); assert(b2.pane === 0 && Math.abs(b2.sh - b0.sh) <= 4 && Math.abs(b2.W - b0.W) <= 4, JSON.stringify([b0, b2]));
  await menu(); await a.waitForSelector('#termBox .xterm-screen'); await until(async () => (await text(a)).trim(), 'a prompt'); ok(`under the phone's screen: ${b0.h} → ${b1.h} px, adb to that phone, its keys are not the phone's; higher, closed, and opened again`);

  const t = await open(a, w => w.click('#termOut'));
  assert.match(await t.evaluate(() => document.getElementById('to').textContent), /คำสั่ง adb ไปที่/); assert(await t.isVisible('#phone'));
  await type(t, 'echo "<$ANDROID_SERIAL>"; whence adb >/dev/null && echo has-adb\r'); await sees(t, new RegExp(`<${serial}>`)); await sees(t, /\nhas-adb/); assert(await a.evaluate(() => !!krajok.live)); ok('from there to a window of its own: adb is there and goes to that phone, which stays open');

  await t.screenshot({ path: tmp + '/window.png' });
  // the size of the window is the size of the terminal
  await type(t, 'stty size\r'); const [, r0, c0] = await sees(t, /\n(\d+) (\d+)/); const was = await t.evaluate(() => [kajokTerm.rows, kajokTerm.cols]); assert.deepEqual([+r0, +c0], was);
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => /^เทอร์มินัล · .+ · Kajok$/.test(w.getTitle())); const [x, y] = w.getSize(); w.setSize(x - 200, y - 100); });
  const now = await until(async () => { const n = await t.evaluate(() => [kajokTerm.rows, kajokTerm.cols]); return n[0] < was[0] && n[1] < was[1] && n; }, 'a smaller terminal'); await wait(300);
  await type(t, 'clear; stty size\r'); await sees(t, new RegExp(`\\n${now[0]} ${now[1]}(\\n|$)`)); ok(`the window made smaller: ${was} → ${now}, and the shell knows`);

  // more than can be drawn at once, then Ctrl+C: it stops soon, and nothing is lost at the end
  await type(t, 'clear; seq 1 200000; echo all-of-it\r'); await sees(t, /\n199999\n200000\nall-of-it/, 'the end of a long output'); 
  await type(t, 'clear; yes\r'); await wait(1500); await type(t, '\x03'); await type(t, 'clear; echo sto""pped\r'); await sees(t, /\nstopped/, 'Ctrl+C under a flood'); ok('200,000 lines to the last one, and Ctrl+C stops `yes`');

  // the shell ends, and another one starts; its window closes, and nothing of it stays
  await type(t, 'exit 3\r'); await sees(t, /เชลล์จบแล้ว \(3\)/); await type(t, '\r'); await wait(800); await type(t, 'echo ag""ain $$\r'); const pid = +(await sees(t, /\nagain (\d+)/))[1]; ok('exit says so, and Enter starts another');
  await type(t, 'sleep 987 & echo b""g $!; sleep 986\r'); const bg = +(await sees(t, /\nbg (\d+)/))[1]; await wait(300); assert(there(pid) && there(bg));
  await t.evaluate(() => { host.close(); }).catch(() => {}); await until(() => !there(pid) && !there(bg), 'the shell and what it ran are gone'); assert(await a.evaluate(() => !!krajok.live)); ok('the window closes: its shell and what ran in it end, the phone stays');

  assert.deepEqual(errs, []); await quit(0);
})().catch(async e => { console.error('FAIL', e); await quit(1); });
