// Screen and power of an Android against the fake phone: scrcpy's server options, SET_DISPLAY_POWER, and windows of one phone together.
// The fake phone changes and puts back its settings as scrcpy's server does; it cannot show what a real screen does.
const { _electron } = require('playwright-core');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokpower-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const until = async (f, what, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(100)) { const v = f(); if (v) return v; } throw new Error('waited for ' + what); };
(async () => {
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ layout: [{ type: 'tap', x: .8, y: .7, key: 'Space' }] }));
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const errs = [], watch = w => { w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); return w; };
  const a = watch(await app.firstWindow());
  const servers = () => log().filter(l => l[0] === 'server').map(l => l[1]), power = id => log().find(l => l[0] === 'power' && l[1] === id)[2];
  const displays = (id, n = 0) => log().slice(n).filter(l => l[0] === 'display' && l[1] === id).map(l => l[2]), ended = id => log().some(l => l[0] === 'ended' && l[1] === id);
  const sleeps = () => log().filter(l => l[0] === 'key' && l[1] === 0 && l[2] === 223).length; // presses
  const click = (w, id) => w.evaluate(i => document.getElementById(i).click(), id);

  await tell('test:authorize'); await a.waitForSelector('.dev:has-text("Xiaomi จำลอง") .go:not([disabled])', { timeout: 9000 });
  await a.click('.dev .go'); await a.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
  let s1 = servers().at(-1);
  assert.deepEqual(power(s1), { stay_awake: 'true' }); assert(await a.evaluate(() => krajok.live.caps.power));
  ok('nothing chosen: the server is asked what Kajok always asked, awake while charging');

  await click(a, 'b-dark'); await until(() => displays(s1).length === 1, 'screen off');
  assert.deepEqual(displays(s1), [0]); assert(await a.evaluate(() => krajok.live.dark && document.getElementById('b-dark').getAttribute('aria-pressed') === 'true'));
  await click(a, 'b-dark'); await until(() => displays(s1).length === 2, 'screen on'); assert.deepEqual(displays(s1), [0, 1]);
  let n = log().length; await click(a, 'b-wake'); await wait(300);
  assert.deepEqual(log().slice(n).filter(l => l[0] === 'key').map(l => [l[1], l[2]]), [[0, 224], [1, 224]]);
  ok('the phone\'s screen off and on while the picture goes on; wake with KEYCODE_WAKEUP, which never turns it off');

  await click(a, 'b-gear'); await a.click('#tab-power'); await a.waitForSelector('#settings[open] #sPower:not([hidden])');
  assert.equal(await a.textContent('#powerSays'), ''); assert(await a.isChecked('#pAwake') && !await a.isChecked('#pActive') && await a.isChecked('#gRestore'));
  await a.check('#pActive'); await a.selectOption('#pTimeout', '300');
  let s2 = await until(() => { const s = servers().at(-1); return s !== s1 && power(s).screen_off_timeout && s; }, 'a stream with the new options');
  assert.deepEqual(power(s2), { stay_awake: 'true', keep_active: 'true', screen_off_timeout: '300000' }); assert(await until(() => ended(s1), 'the old server ends'));
  ok('keep active and a screen timeout: chosen in Settings, the stream starts again with them');

  await a.check('#pTouches'); const s2t = await until(() => { const s = servers().at(-1); return s !== s2 && power(s).show_touches && s; }, 'a stream that shows touches');
  assert.deepEqual(power(s2t), { stay_awake: 'true', keep_active: 'true', screen_off_timeout: '300000', show_touches: 'true' });
  await a.uncheck('#pTouches'); const s2b = await until(() => { const s = servers().at(-1); return s !== s2t && s; }, 'touches no more'); assert(!power(s2b).show_touches);
  await until(() => ended(s2t), 'the stream with touches ends');
  ok('show touches: chosen in Settings, and put back by the server when it ends');
  s2 = s2b;

  await a.check('#gDark'); await a.evaluate(() => document.getElementById('settings').close()); await wait(300);
  n = log().length; await click(a, 'b-game'); await until(() => displays(s2, n).length, 'dark for the game');
  assert.deepEqual(displays(s2, n), [0]); assert.equal(servers().at(-1), s2, 'what the stream has is enough: no new one');
  await click(a, 'b-game'); await until(() => displays(s2, n).length === 2, 'lit after the game'); assert.deepEqual(displays(s2, n), [0, 1]);
  ok('game mode: the screen off while it lasts, and on again after it');

  // windows of one phone: a screen kept dark, settings taken up again, and sleep only after the last
  await click(a, 'b-gear'); await a.waitForSelector('#settings[open]'); await a.check('#pSleep'); await a.evaluate(() => document.getElementById('settings').close());
  await click(a, 'b-dark'); await until(() => displays(s2).length === 3, 'dark');
  let opened = app.waitForEvent('window');
  await a.evaluate(u => host.openApp(u, 'jp.naver.line.android', 'LINE'), await a.evaluate(() => krajok.live.udid));
  let b = watch(await opened); await b.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
  const s3 = servers().at(-1); assert(power(s3).keep_active === 'true');
  n = log().length; await b.close(); await until(() => ended(s3), 'the app window ends');
  await until(() => displays(s2, n).length, 'dark again'); assert.deepEqual(displays(s2, n), [0]); assert.equal(sleeps(), 0, 'not the last window: no sleep');
  ok('an app window of the same phone ends: the phone\'s window keeps its screen dark, and the phone does not sleep');

  opened = app.waitForEvent('window');
  await a.evaluate(u => host.openApp(u, 'jp.naver.line.android', 'LINE'), await a.evaluate(() => krajok.live.udid));
  b = watch(await opened); await b.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
  const s4 = servers().at(-1);
  await a.close(); await until(() => ended(s2), 'the phone\'s window ends');
  const s5 = await until(() => { const s = servers().at(-1); return s !== s4 && s; }, 'the app window takes the settings up', 10000);
  await until(() => log().some(l => l[0] === 'start@' && l[1] === s5), 'LINE again on its display');
  assert.equal(sleeps(), 0);
  ok('the phone\'s window ends first: the app window finds the settings put back, and takes them up again');

  await b.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
  await b.evaluate(() => krajok.call('disconnect')); await until(() => ended(s5), 'the last one ends');
  assert.equal(sleeps(), 1); ok('the last window of the phone ends: the phone goes to sleep, as chosen');

  assert.deepEqual(errs, []); ok('no errors in the windows');
  await app.close(); fake.kill(); console.log(tmp);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
