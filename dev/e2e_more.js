// What came after 1.4.0, against the fake Android phone: quality, sound, clipboard, controllers, views, wireless pairing, and going on after a drop.
const kajok = require('./driver');
const { spawn } = require('child_process');
const jsQR = require('jsqr'), fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokmore-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const until = async (f, what, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(60)) { const v = await f(); if (v) return v; } throw new Error('never: ' + what); };
let app, fake, quit = async code => { fake?.kill(); await Promise.race([app?.close().catch(() => {}), wait(5000)]); console.log(tmp); process.exit(code); };
setTimeout(() => { console.error('FAIL too slow'); quit(1); }, 170000);
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'; // the window's shortcuts are ⌘⇧ on a Mac
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(Buffer.byteLength(q).toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  await tell('test:authorize');
  app = await kajok.launch({ env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const live = () => w.waitForSelector('body.live', { timeout: 20000 }), ev = (f, a) => w.evaluate(f, a), win = await app.browserWindow(w), size = () => win.evaluate(b => b.getBounds());
  const starts = () => log().filter(l => l[0] === 'exec' && l[1].includes('scid=')).map(l => l[1]), fps = async () => +await w.textContent('#fps b');
  await w.click('.dev .go'); await live(); await until(async () => await fps() > 40, 'a picture');
  assert(/audio=false video_codec=h264 max_size=1920 max_fps=120 video_bit_rate=16000000 .*clipboard_autosync=false/.test(starts()[0])); ok('without a choice the phone is asked for what 1.4.0 asked for');

  // quality
  let n0, before = await size(); await w.click('#b-view'); await w.screenshot({ path: tmp + '/view.png' }); await w.selectOption('#vProfile', 'low'); await until(() => starts().length === 2, 'a new stream');
  assert(/max_size=1600 max_fps=60 video_bit_rate=4000000/.test(starts()[1]), starts()[1]); await until(() => ev(() => krajok.live?.stream?.size === 720), 'the session'); assert.equal(await w.getAttribute('body', 'class'), 'live');
  assert.deepEqual(await size(), before); ok('a profile is taken up while connected, and the window stays');
  await w.selectOption('#vProfile', 'custom'); await w.fill('#vFps', '45'); await w.locator('#vFps').blur(); await until(() => starts().some(s => /max_fps=45 /.test(s)), 'custom');
  await until(() => ev(() => krajok.live?.stream?.fps === 45), 'custom session'); await wait(300);
  if (await w.isEnabled('#vHevc')) { await w.check('#vHevc'); } else await ev(() => krajok.call('connect', { args: { udid: 'adb:SER1', stream: { size: 720, hevc: true } } }));
  await until(() => starts().some(s => /h265/.test(s)), 'h265'); await until(() => /h264/.test(starts().at(-1)), 'h264 again'); await wait(1500); assert.equal(await w.getAttribute('body', 'class'), 'live'); ok('a phone without H.265 falls back to H.264');
  await until(() => ev(() => krajok.net?.fps > 30 && krajok.net.kbps > 100), 'numbers of the stream'); await until(async () => /Mbps/.test(await w.textContent('#vInfo')), 'numbers in the window');
  n0 = starts().length; const lag = k => ev(k => { for (let i = 0; i < k; i++) krajok.netEvent({ fps: 20, kbps: 900, lag: 900 }); }, k); // only the decision: the lag is made up
  await lag(8); await wait(300); assert.equal(starts().length, n0); await w.selectOption('#vProfile', 'high'); await until(() => starts().length > n0 && ev(() => krajok.live?.stream?.size === 1440), 'high'); await wait(300); await w.check('#vAuto'); await lag(3); await wait(300); n0 = starts().length;
  await lag(4); await until(() => starts().length > n0 && /video_bit_rate=8000000/.test(starts().at(-1)), 'a lighter stream'); await until(() => ev(() => krajok.live?.stream?.size === 1080), 'the lighter session'); await wait(300);
  const fluent = k => ev(k => { for (let i = 0; i < k; i++) krajok.netEvent({ fps: 60, kbps: 900, lag: 5 }); }, k);
  n0 = starts().length; await ev(() => krajok.input.touch([[0, .5, .5, true]])); await fluent(30); await wait(300); assert.equal(starts().length, n0, 'not under a finger'); await ev(() => krajok.input.touch([[0, .5, .5, false]]));
  await fluent(1); await until(() => starts().length > n0 && /video_bit_rate=16000000/.test(starts().at(-1)), 'the chosen stream'); await until(() => ev(() => krajok.live?.stream?.size === 1440), 'the chosen session'); await wait(300);
  await lag(4); await until(() => ev(() => krajok.live?.stream?.size === 1080), 'lighter again'); await wait(300); await w.uncheck('#vAuto'); await until(() => ev(() => krajok.live?.stream?.size === 1440), 'back when turned off'); await wait(300);
  ok('a slow network steps the picture down, only when asked to, and a better one up again');
  await w.selectOption('#vProfile', ''); if (await w.isEnabled('#vHevc')) await w.uncheck('#vHevc'); await until(() => /max_size=1920 max_fps=120/.test(starts().at(-1)), 'the old values'); await wait(1200);

  // sound
  await w.check('#vSound'); await until(() => /audio=true/.test(starts().at(-1)), 'sound asked for'); await until(() => ev(() => krajok.sound.played > 100), 'sound played', 15000);
  await wait(2500); const s = await ev(() => ({ d: krajok.sound.drift(), g: krajok.sound.gaps, n: krajok.sound.played })); assert(s.d !== null && Math.abs(s.d) < .25, JSON.stringify(s)); ok(`sound: ${s.n} packets, ${s.g} gaps, ${Math.round(s.d * 1000)} ms from the picture`);
  await w.click('#view menu .main'); await w.click('#b-rec'); await wait(3000); await w.click('#b-menu'); await w.click('#b-sound'); assert.equal(await ev(() => krajok.sound.gain.gain.value), 0); await w.click('#b-menu'); await w.click('#b-sound'); await w.click('#b-rec');
  const dir = tmp + '/Movies/Krajok' /* KRAJOK_HOME: the test's own Movies */; const f = await until(() => fs.existsSync(dir) && fs.readdirSync(dir).filter(x => fs.statSync(dir + '/' + x).mtimeMs > Date.now() - 20000).map(x => dir + '/' + x).at(-1), 'a file'); await wait(800);
  const kinds = require('child_process').execSync(`ffprobe -v error -show_entries stream=codec_type -of csv=p=0 "${f}"`).toString().trim().split('\n').sort(); assert.deepEqual(kinds, ['audio', 'video']); fs.unlinkSync(f); ok('mute, and a recording with sound');

  // the sound goes to one place: here, or back to the phone, which is silent for as long as this computer takes its sound
  const lit = () => w.getAttribute('#b-sound', 'aria-pressed'), press = async () => { await w.click('#b-menu'); await w.click('#b-sound'); }, asked = () => /audio=true/.test(starts().at(-1));
  await until(() => ev(() => krajok.live?.stream?.audio), 'sound here'); assert.equal(await lit(), 'true'); let k = starts().length;
  await press(); assert.equal(await lit(), 'false', 'at once'); await until(() => starts().length > k && !asked(), 'the phone gets its sound back'); await until(() => ev(() => krajok.live?.stream && !krajok.live.stream.audio), 'the session without sound'); await wait(400); assert.equal(await lit(), 'false');
  await press(); assert.equal(await lit(), 'true', 'at once'); await until(asked, 'sound here again'); await until(() => ev(() => krajok.live?.stream?.audio && krajok.sound.gain?.gain.value > 0), 'and heard', 15000); assert.equal(await lit(), 'true');
  await press(); await press(); await press(); await wait(3500); assert.equal(await lit(), 'false'); assert(!asked(), 'what the button says is what the phone was asked for'); await press(); await until(() => ev(() => krajok.live?.stream?.audio && krajok.sound.gain?.gain.value > 0), 'sound again', 15000);
  k = starts().length; await w.click('#b-rec'); await wait(2000); await press(); await wait(600); assert.equal(starts().length, k, 'a recording is not cut'); assert(asked()); await w.click('#b-rec'); await until(() => starts().length > k && !asked(), 'the phone has its sound after the recording'); assert.equal(await lit(), 'false');
  await wait(500); for (const x of fs.readdirSync(dir)) fs.unlinkSync(dir + '/' + x); await press(); await until(() => ev(() => krajok.live?.stream?.audio), 'on again', 15000); await wait(500); ok('sound off gives it back to the phone, at once or after a recording, and the button says what is so');

  // clipboard, controller, touch screen
  await w.click('#b-view'); await w.check('#vClip'); await until(() => /clipboard_autosync=true/.test(starts().at(-1)), 'clipboard'); await until(() => ev(() => krajok.live?.stream?.clip), 'clipboard session'); await w.click('#view menu .main'); await wait(300);
  await tell('test:clip:จากมือถือ'); await until(async () => await app.evaluate(({ clipboard }) => clipboard.readText()) === 'จากมือถือ', 'the text here');
  await ev(() => dispatchEvent(new Event('focus'))); await wait(200); assert(!log().some(l => l[0] === 'text')); await app.evaluate(({ clipboard }) => clipboard.writeText('จากคอม')); await ev(() => dispatchEvent(new Event('focus')));
  await until(() => log().some(l => l[0] === 'text' && l[1] === 0 && l[2] === 'จากคอม'), 'the text there'); ok('one clipboard, without an echo and without pasting');
  await ev(() => { krajok.pads.put(0, { u: 1, axes: [1, 0, 0, 0, 0, 0] }); krajok.pads.put(0, { u: 1, axes: [1, 0, 0, 0, 0, 0] }); krajok.pads.rest(); krajok.pads.stop(); }); await until(() => log().some(l => l[0] === 'uhid-'), 'unplugged');
  assert.deepEqual(log().filter(l => l[0] === 'uhid+'), [['uhid+', 3, 0x45e, 0x28e, 'Microsoft X-Box 360 Pad', 80]]); const rep = log().filter(l => l[0] === 'uhid' && l[1] === 3); assert.equal(rep.length, 2); assert.deepEqual(rep[0].slice(2, 4), [255, 255]); assert.equal(rep[0][14], 1); assert.equal(rep[1][14], 0); ok('a game controller, each state once');
  let n = log().length; await ev(() => { const c = document.getElementById('screen'), r = c.getBoundingClientRect(), p = (t, id, x) => c.dispatchEvent(new PointerEvent(t, { pointerId: id, pointerType: 'touch', clientX: r.x + r.width * x, clientY: r.y + r.height / 2, bubbles: true })); p('pointerdown', 11, .3); p('pointerdown', 12, .6); p('pointerup', 11, .3); p('pointerup', 12, .6); });
  await until(() => log().slice(n).filter(l => l[0] === 'touch').length === 4, 'four touches'); assert.deepEqual(log().slice(n).filter(l => l[0] === 'touch').map(l => [l[1], l[2]]), [[0, 0], [0, 1], [1, 0], [1, 1]]); ok('two fingers on a touch screen');

  // views
  const at = async (x, y) => { const b = await w.locator('#screen').boundingBox(); return [b.x + x * b.width, b.y + y * b.height]; }, hit = async (x, y, W = 864) => { n = log().length; await w.mouse.click(...await at(x, y)); const t = await until(() => log().slice(n).find(l => l[0] === 'touch'), 'a touch'); assert(Math.abs(t[3] - x * W) < 5, t + ' for ' + x); };
  await win.evaluate(b => b.setBounds({ x: 50, y: 40, width: 900, height: 700 })); await wait(700); await w.click('#b-view'); await w.selectOption('#vFit', 'fit'); await w.fill('#vZoom', '1.5'); await w.click('#view menu .main'); await wait(300);
  assert(await ev(() => document.getElementById('stageBox').classList.contains('pan'))); await hit(.4, .3); await w.screenshot({ path: tmp + '/zoom.png' }); await w.click('#b-view'); await w.fill('#vZoom', '1'); await w.click('#view menu .main'); await hit(.7, .5); ok('zoom and fit keep touches in their place');
  before = await size(); await w.keyboard.press(MOD + '+Shift+M'); await wait(600); let b = await size(); assert(b.height <= 430 && await win.evaluate(x => x.isAlwaysOnTop())); await hit(.25, .5); await w.screenshot({ path: tmp + '/mini.png' });
  await w.keyboard.press(MOD + '+Shift+M'); await wait(600); b = await size(); assert(Math.abs(b.width - before.width) < 4 && Math.abs(b.height - before.height) < 4, JSON.stringify([b, before])); assert(!await win.evaluate(x => x.isAlwaysOnTop())); ok('floating window and back');
  await w.keyboard.press(MOD + '+Shift+K'); await wait(500); assert(await ev(() => { const r = document.getElementById('bar').getBoundingClientRect(); return r.left > innerWidth - 8; })); await w.keyboard.press(MOD + '+Shift+K'); await wait(500); ok('toolbar hides and returns');
  await win.evaluate(x => x.setBounds({ x: 120, y: 90, width: 560, height: 820 })); await wait(1200); await w.click('#b-out'); await w.waitForSelector('body.home'); await wait(500); assert.equal((await size()).width, 820); await w.click('.dev .go'); await live(); await wait(1000); b = await size(); assert(Math.abs(b.width - 560) < 4 && Math.abs(b.height - 820) < 4, JSON.stringify(b)); ok('the window of a phone comes back where it was');

  // dropped
  assert(/audio=true/.test(starts().at(-1))); await tell('test:drop'); await w.waitForSelector('body.home'); await live(); assert(/audio=false/.test(starts().at(-1))); await wait(500); ok('a phone that stops because of its sound comes back without it');
  await w.click('#b-view'); await w.uncheck('#vSound'); await w.click('#view menu .main'); await wait(1200);
  await tell('test:drop'); await w.waitForSelector('body.home'); assert(await w.isHidden('#again')); await w.click('#toast button'); assert(await w.isVisible('#again')); await live(); await wait(600); ok('no reconnecting unless asked; then the phone comes back by itself');
  await tell('test:drop'); await w.waitForSelector('body.home'); await live(); assert(await w.isHidden('#again')); await until(async () => await fps() > 40, 'a picture again'); ok('and does so again');
  const t0 = Date.now(); await tell('test:freeze'); await w.waitForSelector('body.home', { timeout: 30000 }); await tell('test:thaw'); ok(`a phone that silently went away is noticed after ${Math.round((Date.now() - t0) / 1000)} s`); await live(); await w.click('#b-out'); await wait(3500); assert.equal(await w.getAttribute('body', 'class'), 'home'); ok('leaving on purpose does not reconnect');

  // Wi-Fi of one phone only
  await tell('test:phone:192.168.1.77:5555|SER1'); await tell('test:phone:10.0.0.5:5555|OTHER'); await ev(() => krajok.call('wifi', { udid: 'adb:SER1', on: false }).catch(() => {})); assert.deepEqual(log().filter(l => l[0] === 'disconnect'), [['disconnect', '192.168.1.77:5555']]); await tell('test:gone:10.0.0.5:5555'); ok('turning Wi-Fi off for one phone leaves the others connected');

  // wireless debugging
  await w.click('#openPair'); await w.waitForSelector('#qr canvas'); const img = await ev(() => { const c = document.querySelector('#qr canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height); return { w: c.width, h: c.height, d: [...d.data] }; });
  const qr = jsQR(Uint8ClampedArray.from(img.d), img.w, img.h).data, m = qr.match(/^WIFI:T:ADB;S:(krajok-\w+);P:(\w+);;$/); assert(m, qr); await w.screenshot({ path: tmp + '/pair.png' });
  await tell(`test:scan:${m[1]}|${m[2]}`); await live(); assert(log().some(l => l[0] === 'pair' && l[1] === m[2])); assert.equal(await ev(() => krajok.live.udid), 'adb:127.0.0.9:37001'); ok('QR: scanned, paired and connected'); await w.click('#b-out'); await w.waitForSelector('body.home');
  await tell('test:gone:127.0.0.9:37001'); await tell('test:near:'); await w.waitForSelector('.dev:has-text("เคยต่อไว้")', { timeout: 9000 }); await w.screenshot({ path: tmp + '/home.png' }); await w.click('.dev:has-text("เคยต่อไว้") .go'); await live(); ok('a phone that was paired is remembered'); await w.click('#b-out'); await w.waitForSelector('body.home');
  await tell('test:gone:127.0.0.9:37001'); await w.click('.forget'); await until(async () => !await w.locator('.dev:has-text("เคยต่อไว้")').count(), 'forgotten');
  await w.click('#openPair'); await w.fill('#pairAddr', '127.0.0.9:40001'); await w.fill('#pairCode', '000000'); await w.click('#pairGo'); await until(async () => /ไม่สำเร็จ/.test(await w.textContent('#pairMsg')), 'a refusal'); await w.fill('#pairCode', m[2] === '123456' ? '' : '123456'); await w.keyboard.press('Escape');
  await tell('test:near:127.0.0.8:4000'); await w.waitForSelector('.dev:has-text("Android ใน WiFi")', { timeout: 9000 }); await w.click('.dev:has-text("Android ใน WiFi") .go'); await w.waitForSelector('#help:has-text("WiFi เดียวกัน")', { timeout: 9000 }); ok('a wrong code, and a phone that was never paired, are explained');
  // the code that a phone downloads Kajok Companion with: where Kajok waits for that app, and in the settings; on Windows, what to do instead
  const apk = async sel => { await w.waitForSelector(sel + ' canvas'); const c = await ev(q => { const c = document.querySelector(q + ' canvas'); return { d: [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data], w: c.width, h: c.height }; }, sel); return jsQR(Uint8ClampedArray.from(c.d), c.w, c.h)?.data; };
  const file = 'https://github.com/guitar-dev-io/krajok/releases/latest/download/Kajok-Companion.apk';
  await ev(() => krajok.guide({ code: 'aoacompanion' })); assert.equal(await apk('#help'), file); await until(() => ev(() => { const c = document.querySelector('#help canvas').getBoundingClientRect(); return c.top >= 0 && c.bottom <= document.querySelector('footer').getBoundingClientRect().top; }), 'the whole code in sight'); await w.screenshot({ path: tmp + '/companion.png' });
  await ev(() => krajok.guide({ code: 'aoadriver' })); assert(/USB Debugging แทน/.test(await w.textContent('#help')) && !await w.locator('#help canvas').count()); await w.screenshot({ path: tmp + '/windows.png' }); await w.click('#help .quiet');
  await w.click('#openSettings'); await w.click('#tab-connect'); await w.check('[name=conn][value=aoa]');
  if (process.platform === 'win32') assert(await w.isVisible('#aoaWin') && await w.isHidden('#aoaHelp')); else { assert(await w.isHidden('#aoaWin')); await w.click('#apkQr'); assert.equal(await apk('#apkCode'), file); await w.screenshot({ path: tmp + '/settings.png' }); }
  await w.check('[name=conn][value=auto]'); await w.click('#settings menu .main'); ok('Kajok Companion: a code that downloads it, and what to do on Windows');
  await w.click('#openDiag'); await w.waitForSelector('#diagRows .app'); const dg = await w.textContent('#diagRows'); assert(dg.includes('ADB') && dg.includes('SER1') && dg.includes('Apple')); await w.screenshot({ path: tmp + '/diag.png' }); ok('diagnostics'); await w.click('#diag button.main');
  assert(!log().some(l => l[0] === 'kill')); assert.deepEqual(errs, []); ok('the adb server is never ended; no page errors'); await quit(0);
})().catch(e => { console.error('FAIL', e); quit(1); });
