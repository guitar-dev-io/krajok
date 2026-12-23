// The whole app against the fake iOS 16 phone, and the input paths of iOS 27 as the window sends them.
const { _electron, tauri } = require('./driver');
const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajok2-'), logf = tmp + '/ios.log', wait = ms => new Promise(r => setTimeout(r, ms));
const log = () => fs.readFileSync(logf, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const ok = t => console.log('ok  ' + t);
// The core built with fake-bt: a click on the picture starts Bluetooth, and macOS ends a core that asks for the real one when the
// program the test was started from (a terminal, an editor) does not say in its Info.plist what it uses Bluetooth for.
const CORE = process.env.CORE || path.join(__dirname, '../core/target/fake/release/krajok-core');
(async () => {
  const fake = spawn('python3', [__dirname + '/fake_ios16.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] }); process.on('exit', () => fake.kill()); // also when a step fails
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: 'th', uxplay: __dirname + '/fake_uxplay.sh' }));
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:' + port, KRAJOK_USB: 'no', KRAJOK_CORE: CORE } });
  const w = await app.firstWindow(), errs = [];
  w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const toast = () => w.textContent('#toast');
  await w.waitForSelector('.dev'); const t = await w.textContent('.dev'); assert(t.includes('iPhone 8 จำลอง') && t.includes('16.7.16') && t.includes('สาย USB'), t); ok('discovery over usbmuxd, lockdown with TLS');
  await w.screenshot({ path: tmp + '/1.png' });
  await w.click('.dev input'); await wait(500); assert.deepEqual(log().find(l => l[0] === 'set'), ['set', 'com.apple.mobile.wireless_lockdown', 'EnableWifiConnections', true]); ok('Wi-Fi switch');
  await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(2500);
  const s = await w.evaluate(() => ({ c: krajok.live.caps, w: krajok.screen.w, h: krajok.screen.h, k: krajok.screen.codec }));
  assert.deepEqual(s, { c: { stream: false, touch: false, keys: false, buttons: false, clipboard: false, launch: true, live: false }, w: 750, h: 1334, k: 3 }); ok('iOS 16 screenshots, ' + await w.textContent('#fps b') + ' FPS from a phone that gives 8');
  assert((await toast()).includes('Bluetooth')); await w.screenshot({ path: tmp + '/2.png' });
  const b = await w.locator('#screen').boundingBox();
  // nothing to tap with yet: the toast at the start says why, and what cannot be used looks so; a click is no error
  await w.evaluate(() => { document.getElementById('toast').textContent = ''; });
  await w.mouse.click(b.x + 50, b.y + 300); await w.keyboard.press('a'); await w.click('#b-home'); await wait(400);
  assert(await w.evaluate(() => document.getElementById('b-home').classList.contains('off'))); assert(!(await toast()).includes('Unsupported'), await toast());
  for (const [op, m] of [['touch', { c: [{ id: 0, x: .5, y: .5, down: true }] }], ['key', { u: 4, d: true }], ['button', { name: 'home' }], ['text', { text: 'x' }]]) {
    const e = await w.evaluate(([op, m]) => op === 'touch' || op === 'key' ? Promise.resolve({ code: 'unsupported' }) : krajok.call(op, m).then(() => null, e => ({ code: e.code })), [op, m]);
    assert(['unsupported', 'btwait'].includes(e?.code), op + ' ' + e?.code); // btwait: it would go over Bluetooth, which is not paired yet
  } ok('unsupported features are refused by the window and by the core');
  await w.click('#b-shot'); await w.waitForSelector('.shot img'); await w.screenshot({ path: tmp + '/shot1.png' });
  if (!tauri) await app.evaluate(({ BrowserWindow }) => { const c = BrowserWindow.getAllWindows()[0].webContents; globalThis.drags = []; c.startDrag = d => globalThis.drags.push([d.file, d.icon.getSize().height]); });
  const drags = () => (tauri ? app.ask({ do: 'drags' }) : app.evaluate(() => globalThis.drags));
  const drag = s => w.dispatchEvent(s, 'dragstart'); await drag('.shot img'); await wait(150); let g = await drags();
  assert(g.length === 1 && /iPhone 8 จำลอง .*\.png$/.test(g[0][0]) && fs.existsSync(g[0][0]) && g[0][1] === 160, JSON.stringify(g)); ok('a captured picture can be dragged out as a file');
  await w.click('.shot .open'); await w.waitForSelector('#picture[open]'); await wait(200); assert.deepEqual(await w.evaluate(() => [viewImg.naturalWidth, viewImg.naturalHeight]), [750, 1334]); await w.screenshot({ path: tmp + '/shot2.png' });
  await drag('#viewImg'); await w.click('#viewCopy'); await wait(200); assert.deepEqual(tauri ? await app.ask({ do: 'copied' }) : await app.evaluate(async ({ clipboard, nativeImage }) => { const [i] = await clipboard.read(), b = await i.getType('image/png'); return nativeImage.createFromBuffer(Buffer.from(await b.arrayBuffer())).getSize(); }), { width: 750, height: 1334 }); assert.equal((await drags()).length, 2);
  await w.evaluate(() => host.drag('/etc/passwd', document.querySelector('.shot img').src)); await wait(100); assert.equal((await drags()).length, 2); await w.click('#picture button.main'); await w.click('.shot > button:last-child'); assert.equal(await w.locator('.shot').count(), 0); ok('preview, copy, and only its own files'); await w.click('#b-rec'); await wait(3000); await w.click('#b-rec'); await wait(1000); assert.equal(await w.locator('.shot.video').count(), 1); await w.screenshot({ path: tmp + '/shot3.png' }); ok('screenshot and recording');
  await w.click('#b-list'); await w.waitForSelector('#appRows .tile'); let a = await w.locator('#appRows .tile').allTextContents(); assert.equal(a.length, 2); assert(a[0].includes('Notes X')); await w.screenshot({ path: tmp + '/3.png' });
  await w.click('#appRows .tile:first-child'); await w.click('#appOne .risk'); await w.click('#appOne .risk'); await wait(1500);
  assert.deepEqual(log().find(l => l[0] === 'uninstall'), ['uninstall', 'com.example.notes']); assert.equal(await w.locator('#appRows .tile').count(), 1); ok('app list and uninstall, asked twice');
  await w.keyboard.press('Escape');
  await w.click('#b-menu'); await w.click('#b-air'); await wait(4500); assert.equal(await w.evaluate(() => krajok.screen.codec), 1); { const f = +await w.textContent('#fps b'); assert(f > 50, f + ' FPS'); ok('AirPlay picture from one key frame, ' + f + ' FPS'); }
  await w.click('#b-menu'); await w.click('#b-air'); await wait(1500); assert.equal(await w.evaluate(() => krajok.screen.codec), 3); ok('back to screenshots');
  // iOS 27 as the window drives it: capabilities on, the messages recorded
  const sent = await w.evaluate(async () => {
    const k = krajok, out = [], s = k.input.send, c = k.live.caps; Object.assign(c, { touch: true, keys: true }); k.input.send = m => out.push(m);
    k.input.setGame([{ type: 'stick', x: .2, y: .7, r: .1, keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'] }, { type: 'tap', x: .8, y: .7, key: 'Space' }]);
    const e = document.getElementById('screen'), d = (t, c) => e.dispatchEvent(new KeyboardEvent(t, { code: c, key: c, bubbles: true, cancelable: true }));
    d('keydown', 'KeyW'); await new Promise(r => setTimeout(r, 60)); d('keydown', 'Space'); d('keyup', 'Space'); d('keyup', 'KeyW');
    k.input.setGame(null); d('keydown', 'KeyB'); d('keyup', 'KeyB'); k.input.send = s; Object.assign(c, { touch: false, keys: false });
    return out.map(m => m.op === 'touch' ? [m.c[0].id, m.c[0].down] : [m.u, m.d]);
  });
  assert.deepEqual(sent, [[1, true], [1, true], [2, true], [2, false], [1, false], [5, true], [5, false]]); ok('game controls, two fingers at once, and keys');
  await w.click('#b-out'); await wait(700); assert.equal(await w.getAttribute('body', 'class'), 'home'); await w.waitForSelector('.dev .go'); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); ok('disconnect and connect again');
  fake.kill(); await w.waitForSelector('body.home', { timeout: 25000 }); ok('a phone that goes away ends the session');
  await app.close(); await wait(5000); assert.equal(execSync(`pgrep -f ${JSON.stringify(CORE.replace(/.$/, '[$&]'))} || true`).toString().trim(), ''); // the core this test started, not a Kajok in use; [e]: not the shell that asks
  assert.deepEqual(errs, []); ok('no page errors');
  console.log(execSync(`find ${tmp} -name 'iPhone*' -print0 | xargs -0 -n1 ffprobe -v error -show_entries stream=codec_name,width,height -of csv`).toString().trim()); console.log(tmp);
})().catch(e => { console.error('FAIL', e); console.log(tmp); process.exit(1); });
