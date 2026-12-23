// Does Kajok on Tauri start here at all? For the build on GitHub, on Windows: the window and its core, what the WebView can decode, and
// the fake Android phone's picture, clicks, a screenshot and a recording.  KAJOK_APP=<built with the feature `driver`> node dev/smoke.js
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path'), assert = require('assert');
const win = process.platform === 'win32', tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kajok-smoke-')), logf = path.join(tmp, 'adb.log');
const wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l));
const dirs = { shotDir: path.join(tmp, 'Pictures'), recDir: path.join(tmp, 'Movies') }, saved = d => fs.readdirSync(d).map(f => path.join(d, f));
(async () => {
  for (const d of Object.values(dirs)) fs.mkdirSync(d);
  fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ lang: 'th', audio: true, volume: .02, ...dirs }));
  const fake = spawn(win ? 'python' : 'python3', [path.join(__dirname, 'fake_adb.py'), logf], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PYTHONUTF8: '1' } });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ timeout: 60000, env: { ...process.env, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: process.env.KRAJOK_CORE || path.join(__dirname, '../core/target/release/krajok-core' + (win ? '.exe' : '')) } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  try {
    await w.waitForFunction(() => globalThis.krajok, null, { timeout: 60000 }); ok('the window and its page');
    console.log('    ' + await w.evaluate(async () => { const can = async c => typeof VideoDecoder === 'function' && (await VideoDecoder.isConfigSupported({ codec: c, codedWidth: 1920, codedHeight: 1080 })).supported; return JSON.stringify({ agent: navigator.userAgent, platform: host.platform, h264: await can('avc1.640028'), hevc: await can('hev1.1.6.L153.B0'), sound: typeof AudioDecoder, mp4: MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.640033') }); }));
    await tell('test:authorize'); await w.waitForSelector('.dev:has-text("Xiaomi จำลอง")', { timeout: 20000 }); ok('the core answers and finds the phone');
    await w.click('.dev:has-text("Xiaomi จำลอง") .go'); await w.waitForSelector('body.live', { timeout: 30000 }); await w.waitForFunction(() => krajok.screen.first, null, { timeout: 20000 });
    await wait(5000); console.log('    ' + await w.evaluate(() => JSON.stringify({ size: [krajok.screen.w, krajok.screen.h], codec: krajok.screen.str, fps: document.querySelector('#fps b').textContent, sound: krajok.sound.played, gaps: krajok.sound.gaps, seen: document.visibilityState })));
    assert.deepEqual(await w.evaluate(() => [krajok.screen.w, krajok.screen.h]), [864, 1920]); ok('its picture');
    const n = log().length, b = await w.locator('#screen').boundingBox(); await w.mouse.click(b.x + .25 * b.width, b.y + .75 * b.height); await wait(500);
    const t = log().slice(n).filter(l => l[0] === 'touch'); assert(t.length >= 2 && Math.abs(t[0][3] - 216) < 8 && Math.abs(t[0][4] - 1440) < 10, JSON.stringify(t)); ok('a click');
    await w.click('#b-shot'); for (let i = 0; i < 80 && !saved(dirs.shotDir).length; i++) await wait(100); assert(fs.statSync(saved(dirs.shotDir)[0]).size > 5000); ok('a screenshot');
    await w.click('#b-rec'); await w.waitForFunction(() => krajok.rec?.t0); await wait(3000); await w.click('#b-rec'); await wait(2500); assert(fs.statSync(saved(dirs.recDir)[0]).size > 50000); ok('a recording, ' + path.extname(saved(dirs.recDir)[0]));
    const opened = app.waitForEvent('window'); await w.evaluate(() => host.newWindow()); const b2 = await opened; await b2.waitForFunction(() => globalThis.krajok, null, { timeout: 30000 }); await b2.close(); ok('a second window');
    await w.click('#b-out'); await w.waitForSelector('body.home'); ok('back at the first page');
    assert.deepEqual(errs, []); ok('no page errors');
  } catch (e) { console.log('FAIL', e, errs); process.exitCode = 1; }
  await app.close().catch(() => {}); fake.kill(); await wait(1000); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* still held */ } process.exit();
})().catch(e => { console.log('FAIL', e); process.exit(1); });
