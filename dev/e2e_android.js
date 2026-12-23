// The whole app against the fake Android phone.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokad-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await w.waitForSelector('.dev'); assert((await w.textContent('.dev')).includes('แตะอนุญาต')); assert(await w.isDisabled('.dev .go')); await tell('test:authorize');
  await w.waitForSelector('.dev:has-text("Xiaomi จำลอง")', { timeout: 8000 }); assert((await w.textContent('.dev')).includes('Android 16')); await w.screenshot({ path: tmp + '/1.png' }); ok('discovery, and waiting for permission; without Apple\'s USB service');
  await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(3500);
  const s = await w.evaluate(() => ({ w: krajok.screen.w, h: krajok.screen.h, c: krajok.screen.codec })), fps = +await w.textContent('#fps b');
  assert.deepEqual(s, { w: 864, h: 1920, c: 1 }); assert(fps > 45, fps + ' FPS'); await w.screenshot({ path: tmp + '/2.png' });
  const low = await w.evaluate(async () => { await krajok.native.take(); const l = [...document.getElementById('screen').getContext('2d').getImageData(60, 1800, 1, 1).data]; krajok.native.give(); return l; }); assert(low[0] > 200 && low[1] < 60, 'the lower part is ' + low); ok('whole picture, ' + fps + ' FPS');
  assert(await w.isHidden('#b-bt') && await w.isHidden('#b-air') && await w.isVisible('#b-back')); ok('buttons for Android');
  const at = async (x, y) => { const b = await w.locator('#screen').boundingBox(); return [b.x + x * b.width, b.y + y * b.height]; };
  let n = log().length; const since = k => log().slice(n).filter(l => l[0] === k);
  await w.mouse.move(...await at(.25, .5)); await w.mouse.down(); await w.mouse.move(...await at(.5, .25)); await w.mouse.up(); await wait(200);
  let t = since('touch'); assert.deepEqual(t.map(x => x[1]), [0, 2, 1]); assert(Math.abs(t[0][3] - 216) < 4 && Math.abs(t[2][4] - 480) < 6, t); assert.deepEqual(t[0].slice(5), [864, 1920, 65535]); ok('tap and drag');
  n = log().length; await w.evaluate(async () => {
    const k = krajok; k.input.setGame([{ type: 'stick', x: .2, y: .7, r: .1, keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'] }, { type: 'tap', x: .8, y: .7, key: 'Space' }]);
    const e = document.getElementById('screen'), d = (t, c) => e.dispatchEvent(new KeyboardEvent(t, { code: c, key: c, bubbles: true, cancelable: true }));
    d('keydown', 'KeyW'); await new Promise(r => setTimeout(r, 60)); d('keydown', 'Space'); d('keyup', 'Space'); d('keyup', 'KeyW'); k.input.setGame(null);
  }); await wait(200); assert.deepEqual(since('touch').map(x => [x[1], x[2]]), [[0, 1], [2, 1], [0, 2], [1, 2], [1, 1]]); ok('game mode with two fingers');
  n = log().length; await w.keyboard.press('Shift+a'); await wait(200); assert.deepEqual(since('key').map(k => [k[1], k[2], k[4]]), [[0, 59, 0x41], [0, 29, 0x41], [1, 29, 0x41], [1, 59, 0]]); ok('keys');
  n = log().length; await w.click('#b-type'); await w.fill('#typeText', 'สวัสดี 👋'); await w.click('#typing button.main'); await wait(200); assert.deepEqual(since('text'), [['text', 1, 'สวัสดี 👋']]); ok('Thai text is pasted');
  n = log().length; await w.click('#b-back'); await wait(150); await w.click('#b-home'); await wait(150); await w.mouse.click(...await at(.5, .5), { button: 'right' }); await wait(200); assert.deepEqual(since('key').map(k => k[2]), [4, 4, 3, 3, 4, 4]); ok('Back, Home, and the right button');
  await tell('test:turn'); await wait(1800); assert.deepEqual(await w.evaluate(() => [krajok.screen.w, krajok.screen.h]), [1920, 864]);
  n = log().length; await w.mouse.click(...await at(.5, .5)); await wait(200); t = since('touch'); assert.deepEqual(t[0].slice(5, 7), [1920, 864]); assert(Math.abs(t[0][3] - 960) < 6); await w.screenshot({ path: tmp + '/3.png' }); ok('a turned phone'); await tell('test:turn');
  n = log().length; await w.click('#b-list'); await w.waitForSelector('#appRows .tile'); const a = await w.locator('#appRows .tile').allTextContents(); assert(a.length === 2 && a[0].includes('LINE') && await w.locator('#appRows .tile:has-text("LINE") em').count() === 1); await w.waitForSelector('#appRows .tile:has-text("LINE") img.ico[src^="data:image/png"]', { timeout: 8000 }); assert.equal(await w.textContent('#appRows .tile:has-text("Settings") i.ico'), 'S', 'its letter, where the phone has no icon'); await w.screenshot({ path: tmp + '/4.png' });
  await w.click('#appRows .tile:has-text("Settings")'); await w.click('#appRows .tile:has-text("LINE")'); await w.click('#appOne .info'); await wait(500); assert(log().slice(n).some(l => l[0] === 'exec' && l[1].includes('APPLICATION_DETAILS_SETTINGS -d package:jp.naver.line.android'))); assert(!await w.evaluate(() => document.getElementById('apps').open)); await w.click('#b-list'); await w.click('#appRows .tile:has-text("LINE")'); await w.click('#appOne .open'); await wait(300); assert.deepEqual(since('start'), [['start', 'jp.naver.line.android']]); fs.writeFileSync(tmp + '/a.apk', Buffer.alloc(300000, 7));
  await w.evaluate(p => krajok.call('app', { name: 'install', text: p }), tmp + '/a.apk'); assert.deepEqual(since('apk'), [['apk', 300000]]);
  assert.equal(await w.evaluate(() => krajok.call('app', { name: 'stop', text: 'x;reboot' }).then(() => 'ran', e => 'refused')), 'refused'); assert(!log().some(l => String(l[1]).includes('reboot'))); ok('app list, launch, install; a bad name does not reach the shell');
  await w.click('#b-out'); await wait(600); assert.equal(await w.getAttribute('body', 'class'), 'home'); await w.waitForSelector('.dev .go'); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); ok('disconnect and connect again');
  fake.kill(); await w.waitForSelector('body.home', { timeout: 15000 }); ok('a phone that goes away ends the session');
  assert.deepEqual(errs, []); ok('no page errors'); await app.close(); console.log(tmp); process.exit(0);
})().catch(e => { console.error('FAIL', e); console.log(tmp); process.exit(1); });
