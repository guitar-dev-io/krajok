// App Mode against the fake Android phone: an app in a window of its own, on a display of its own, beside the phone's own window.
// The fake phone cannot show that a real Android puts the app on that display; it shows what Kajok asks of the server.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokappwin-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const LINE = 'jp.naver.line.android';
let n0 = 0;
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const errs = [], watch = w => { w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); return w; };
  const a = watch(await app.firstWindow());
  await tell('test:authorize'); await a.waitForSelector('.dev:has-text("Xiaomi จำลอง") .go:not([disabled])', { timeout: 9000 });
  await a.click('.dev .go'); await a.waitForSelector('body.live', { timeout: 20000 }); await wait(2000);
  const servers = () => log().filter(l => l[0] === 'server');
  const mirror = servers().at(-1);
  assert.deepEqual(mirror.slice(2), [false, false, false]); assert(await a.evaluate(() => krajok.live.caps.window)); ok('the phone\'s own window: its whole screen, and it can open an app in a window');

  // from the list of apps, LINE in a window of its own; with a chosen quality, for which Kajok waits until it sees a picture
  await a.evaluate(() => host.set('quality', { profile: 'high' })); await wait(300);
  await a.click('#b-list'); await a.waitForSelector('#appRows .tile');
  const opened = app.waitForEvent('window');
  await a.click('#appRows .tile:has-text("LINE")'); await a.click('#appOne .window');
  const b = watch(await opened); await b.waitForSelector('body.live', { timeout: 20000 }); await wait(2000);
  const own = servers().at(-1);
  assert.notEqual(own[1], mirror[1]); assert.deepEqual(own.slice(2), [true, true, false]);
  assert.deepEqual(log().filter(l => l[0] === 'start@'), [['start@', own[1], LINE]]);
  ok('a display of its own, without the phone\'s bars, without sound; LINE started on it');
  const lb = await b.evaluate(() => ({ app: krajok.live.app, mouse: krajok.live.input.mouse, keyboard: krajok.live.input.keyboard, window: krajok.live.caps.window, buttons: krajok.live.caps.buttons, audio: krajok.live.caps.audio }));
  assert.deepEqual(lb, { app: LINE, mouse: 'sdk', keyboard: 'sdk', window: false, buttons: false, audio: false }, JSON.stringify(lb));
  assert(!log().some(l => l[0] === 'uhid+'), 'no UHID device was made'); assert(await b.isVisible('#b-back'));
  assert((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.getTitle()))).some(t => t.startsWith('LINE · ')));
  ok('input only by injection, which goes to that display; Back is there, Home and the app switcher are not');

  // the window's shape is the app's: a wider window, a wider display, in the phone's pixels as the window was fitted
  assert(log().some(l => l[0] === 'exec' && /new_display=.*flex_display=true display_ime_policy=local/.test(l[1])), 'a display that takes another size, with the keyboard on it');
  const before = await b.evaluate(() => { const r = document.getElementById('stageBox'); return [r.offsetWidth, r.offsetHeight, krajok.screen.w, krajok.screen.h]; });
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => w.getTitle().startsWith('LINE · ')); const [x, y] = w.getSize(); w.setSize(Math.round(x * 1.8), y); });
  const rs = await (async () => { for (let i = 0; i < 40; i++) { const r = log().filter(l => l[0] === 'resize'); if (r.length) return r; await wait(100); } return []; })();
  assert.equal(rs.length, 1, JSON.stringify(rs)); assert.equal(rs[0][1], own[1]);
  const after = await b.evaluate(() => { const r = document.getElementById('stageBox'); return [r.offsetWidth, r.offsetHeight]; });
  const k = Math.max(before[2] / before[0], before[3] / before[1]); // a flex display is its picture
  assert(Math.abs(rs[0][2] - after[0] * k) <= 16 && Math.abs(rs[0][3] - after[1] * k) <= 16, JSON.stringify({ rs, before, after, k }));
  assert(rs[0][2] % 8 === 0 && rs[0][3] % 8 === 0);
  ok(`a wider window: the app's display ${rs[0][2]}×${rs[0][3]}, as large in the phone's pixels as the window`);

  // the app ends on its display: the window offers to start it again
  await tell('test:appgone'); await b.waitForSelector('#toast.on:has-text("ปิดไปแล้ว")', { timeout: 8000 });
  n0 = log().length; await b.click('#toast button:has-text("เปิดอีกครั้ง")'); await wait(300);
  assert.deepEqual(log().slice(n0).filter(l => l[0] === 'start@'), [['start@', own[1], LINE]]);
  ok('the app ends on its display: "open again" starts it there once more');

  // each window to its own display
  const tap = async (w, x, y) => { const m = log().length, r = await w.locator('#screen').boundingBox(); await w.mouse.click(r.x + x * r.width, r.y + y * r.height); for (let i = 0; i < 40 && log().slice(m).filter(l => l[0] === 'touch@').length < 2; i++) await wait(50); };
  let n = log().length; await tap(b, .5, .5);
  let to = log().slice(n).filter(l => l[0] === 'touch@'); assert(to.length && to.every(l => l[1] === own[1]), JSON.stringify(to));
  n = log().length; await tap(a, .5, .5);
  to = log().slice(n).filter(l => l[0] === 'touch@'); assert(to.length && to.every(l => l[1] === mirror[1]), JSON.stringify(to));
  ok('a click in the window of the app goes to its display, and one in the phone\'s window to the phone\'s screen');

  // the stream of the app's window breaks: it comes back by itself, with its app, although reconnecting is not chosen in Settings
  const ownBefore = servers().length;
  await tell('test:drop'); await b.waitForSelector('body.home', { timeout: 8000 });
  await b.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
  const back = servers().at(-1);
  assert(servers().length > ownBefore && back[2], 'a new display of its own'); assert(log().some(l => l[0] === 'start@' && l[1] === back[1] && l[2] === LINE));
  assert.equal(await b.evaluate(() => krajok.live.app), LINE); own[1] = back[1];
  ok('the app\'s window lost its stream: it came back by itself, LINE on a new display');

  // out of sight, its picture is not decoded; seen again, it starts from a key frame
  const W = `BrowserWindow.getAllWindows().find(w => w.getTitle().startsWith('LINE · '))`;
  await b.evaluate(() => { const p = krajok.screen.push.bind(krajok.screen); window.__pushed = 0; krajok.screen.push = (...x) => { window.__pushed++; return p(...x); }; const s = krajok.screen.seen.bind(krajok.screen); krajok.screen.seen = (...x) => { window.__pushed++; return s(...x); }; }); // decoded here, or by macOS
  const [away, seen] = process.platform === 'linux' || process.env.KAJOK_HIDE ? ['hide', 'show'] : ['minimize', 'restore']; // xvfb has no window manager to minimize with; nor does a Mac always do it to a program that is not in front
  await app.evaluate(({ BrowserWindow }, [w, f]) => eval(w)[f](), [W, away]); await wait(1500); // the system's animation first
  await b.evaluate(() => { window.__pushed = 0; }); await wait(1000);
  const hiddenN = await b.evaluate(() => window.__pushed); n0 = log().length;
  await app.evaluate(({ BrowserWindow }, [w, f]) => eval(w)[f](), [W, seen]); await wait(1500);
  assert.equal(hiddenN, 0, 'nothing decoded while it is minimized'); assert(await b.evaluate(() => window.__pushed) > 20, 'decoding again');
  assert(log().slice(n0).some(l => l[0] === 'reset'), 'a key frame asked for');
  ok('minimized, the app\'s window decodes nothing; back, it asks for a key frame and goes on');

  // the same app again: that window comes forward, no second one
  await a.click('#b-list'); await a.waitForSelector('#appRows .tile');
  const had = servers().length; await a.click('#appRows .tile:has-text("LINE")'); await a.click('#appOne .window'); await wait(800);
  assert.equal(app.windows().length, 2); assert.equal(servers().length, had, 'no new stream'); assert(!await a.evaluate(() => document.getElementById('apps').open), 'the list closes');
  assert.deepEqual((await a.evaluate(() => host.phones())).sort(), [`adb:SER1#${LINE}`]);
  ok('the same app again brings its window forward; the phone and its app are two windows apart');

  // closing the app's window leaves the phone's
  await b.evaluate(() => document.getElementById('b-out').click()); for (let i = 0; i < 30 && app.windows().length > 1; i++) await wait(100);
  assert.equal(app.windows().length, 1, 'Disconnect closes the window of an app'); assert(await a.evaluate(() => document.body.classList.contains('live')));
  n = log().length; await tap(a, .4, .4); assert(log().slice(n).some(l => l[0] === 'touch@' && l[1] === mirror[1]));
  assert(!log().some(l => l[0] === 'stop' || (l[0] === 'shell' && /force-stop/.test(l[1]))), 'no app was stopped');
  ok('Disconnect in the app\'s window closes it; the phone\'s window goes on, and no app is stopped');

  assert.deepEqual(errs, []); ok('no errors in the windows');
  await app.close(); fake.kill(); console.log(tmp);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
