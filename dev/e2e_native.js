// The picture shown by macOS itself (desktop/src/picture.rs), against the fake Android phone: the page decodes nothing then, clicks
// land where they should, captures and recordings have the picture, and there is a way back. Only with KAJOK_APP, on a Mac.
const { _electron, tauri } = require('./driver');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path'), assert = require('assert');
if (!tauri || process.platform !== 'darwin') { console.log('skipped: only for Kajok on Tauri, on a Mac'); process.exit(0); }
const tmp = fs.mkdtempSync('/tmp/krajoknative-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const saved = (kind, ext) => { const d = path.join(tmp, kind, 'Krajok'); try { return fs.readdirSync(d).filter(f => f.endsWith(ext)).map(f => path.join(d, f)); } catch { return []; } };
(async () => {
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: 'th', native: true, audio: true, volume: .02, glass: process.env.GLASS !== '0', shotDir: tmp + '/Pictures/Krajok', recDir: tmp + '/Movies/Krajok' }));
  for (const d of ['Pictures', 'Movies']) fs.mkdirSync(path.join(tmp, d, 'Krajok'), { recursive: true });
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const native = () => w.waitForFunction(() => krajok.screen.sys && document.documentElement.classList.contains('native'), null, { timeout: 10000 });
  const canvas = () => w.waitForFunction(() => krajok.screen.first && !krajok.screen.sys && !document.documentElement.classList.contains('native'), null, { timeout: 10000 });
  const flows = async () => { const a = await w.evaluate(() => host.picture('shown')); await wait(1000); return await w.evaluate(() => host.picture('shown')) - a; };
  // the canvas's own pixels: something is drawn there, and in more than one colour
  const colours = f => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-frames:v', '1', '-vf', 'scale=16:16', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 24 }); return new Set(Array.from({ length: 256 }, (_, i) => b.subarray(i * 3, i * 3 + 3).map(x => x >> 5).join())).size; };
  // with LOOK=<dev/look.swift, compiled>, which needs the permission for screen recording: the window as it is on the display. The picture
  // has to begin and end where the page says; the page cannot tell by itself.
  const look = async (n, edges = true) => {
    if (!process.env.LOOK) return;
    await wait(400); const f = `${tmp}/${n}.png`; execFileSync(process.env.LOOK, [String(app.process().pid), f]);
    if (!fs.existsSync(f)) return console.log(`    ${n}: the window was not on the display`);
    const p = await w.evaluate(() => { const r = document.getElementById('screen').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, innerWidth, innerHeight]; });
    const [W, H] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim().split(',').map(Number), k = W / p[4], top = H / k - p[5]; // the title bar
    const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 }), at = (x, y) => { const i = (Math.round((y + top) * k) * W + Math.round(x * k)) * 3; return [...b.subarray(i, i + 3)]; };
    const lit = c => Math.max(...c) - Math.min(...c) > 120, x = p[0] + p[2] * .3; // the test picture is all strong colours, the window grey
    if (edges) { assert(lit(at(x, p[1] + 3)) && lit(at(x, p[1] + p[3] - 4)), `${n}: the picture does not reach its edges`); assert(!lit(at(x, p[1] - 4)), `${n}: the picture lies too high`); if (p[1] + p[3] + 5 < p[5]) assert(!lit(at(x, p[1] + p[3] + 4)), `${n}: the picture lies too low`); }
    console.log(`    ${n}: seen on the display, ${f}`);
  };
  try {
    await tell('test:authorize'); await w.waitForSelector('.dev:has-text("Xiaomi จำลอง")', { timeout: 8000 });
    await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await native();
    assert(await flows() > 20); assert.deepEqual(await w.evaluate(() => [krajok.screen.w, krajok.screen.h, krajok.screen.dec, krajok.screen.first]), [864, 1920, null, true]);
    assert(await w.isHidden('#wait')); await look('plain');
    ok('macOS shows the picture and the page decodes nothing');
    await wait(2000); const drift = await w.evaluate(async () => { const l = []; for (let i = 0; i < 10; i++) { l.push(krajok.sound.drift()); await new Promise(r => setTimeout(r, 100)); } return l; });
    assert(drift.some(d => d !== null && Math.abs(d) < .4), 'drift ' + drift); ok('the sound still knows the time of the picture');

    const tap = async (x, y) => { const n = log().length, b = await w.locator('#screen').boundingBox(); await w.mouse.click(b.x + x * b.width, b.y + y * b.height); await wait(300); const t = log().slice(n).filter(l => l[0] === 'touch'); assert(t.length >= 2, 'no touch'); return [t[0][3], t[0][4]]; };
    let [x, y] = await tap(.25, .75); assert(Math.abs(x - 216) < 6 && Math.abs(y - 1440) < 8, `${x},${y}`); ok('a click lands on the same place of the phone');

    await w.click('#b-shot'); for (let i = 0; i < 60 && !saved('Pictures', '.png').length; i++) await wait(100);
    const [png] = saved('Pictures', '.png'); assert(png && colours(png) > 8, 'an empty screenshot'); ok('a screenshot has the picture');
    await native(); assert(await flows() > 20); ok('and macOS shows it again');

    await w.keyboard.press('ControlOrMeta+Shift+R'); await w.waitForFunction(() => krajok.rec?.t0); await wait(2500); assert.equal(await w.evaluate(() => krajok.screen.sys), null);
    await w.keyboard.press('ControlOrMeta+Shift+R'); for (let i = 0; i < 60 && !saved('Movies', '4').length && !saved('Movies', 'm').length; i++) await wait(100);
    await wait(500); const [film] = [...saved('Movies', '4'), ...saved('Movies', 'm')], count = +execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', film], { encoding: 'utf8' }).replace(/\D/g, '');
    assert(count > 40 && colours(film) > 8, `${count} pictures`); await native(); ok(`a recording has the picture (${count} of them), and macOS shows it again`);

    await tell('test:turn'); await w.waitForFunction(() => krajok.screen.w === 1920 && krajok.screen.h === 864); await native(); await look('wide');
    [x, y] = await tap(.25, .75); assert(Math.abs(x - 480) < 8 && Math.abs(y - 648) < 6, `${x},${y}`); await tell('test:turn'); await w.waitForFunction(() => krajok.screen.w === 864); ok('a phone that is turned');
    await w.evaluate(() => { krajok.screen.turn = 90; krajok.screen.repaint(); }); await w.waitForFunction(() => krajok.screen.w === 1920); await native(); await look('turned', false);
    await w.evaluate(() => { krajok.screen.turn = 0; krajok.screen.repaint(); }); await w.waitForFunction(() => krajok.screen.w === 864); ok('a picture that is turned here');

    await w.click('#b-view'); await w.selectOption('#fMode', 'presentation').catch(() => {}); await wait(400); await w.click('#view menu .main'); await wait(300);
    assert(await w.isVisible('#bezel')); assert((await w.evaluate(() => document.getElementById('bezel').style.clipPath)).startsWith('path(')); await look('frame', false); ok('in a device frame');
    await w.evaluate(() => { const s = document.getElementById('fMode'); s.value = 'none'; s.dispatchEvent(new Event('change', { bubbles: true })); }); await wait(300);

    await w.evaluate(() => { const c = document.getElementById('sNative'); c.checked = false; c.dispatchEvent(new Event('change')); }); await canvas(); const n = await flows(); assert(n < 3, 'still shown by macOS: ' + n);
    assert(await w.evaluate(() => { const c = document.getElementById('screen'), g = document.createElement('canvas').getContext('2d'); g.drawImage(c, 0, 0, 8, 8); return new Set(g.getImageData(0, 0, 8, 8).data).size > 6; })); ok('switched off, the page shows it as before');
    await w.evaluate(() => { const c = document.getElementById('sNative'); c.checked = true; c.dispatchEvent(new Event('change')); }); await native(); ok('and on again');

    await w.click('#b-out'); await w.waitForSelector('body.home'); assert(!await w.evaluate(() => document.documentElement.classList.contains('native')));
    await w.waitForSelector('.dev .go'); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await native(); assert(await flows() > 20); ok('left and connected again');
    execFileSync('pkill', ['-KILL', '-P', String(app.process().pid), 'krajok-core']); await w.waitForSelector('body.home', { timeout: 10000 }); await w.waitForSelector('.dev .go', { timeout: 20000 });
    await wait(2500); if (await w.isVisible('.dev .go')) await w.click('.dev .go').catch(() => {}); await w.waitForSelector('body.live', { timeout: 20000 }); await native(); ok('also with a new core');
    assert.deepEqual(errs.filter(e => !/WebSocket/.test(e)), []); ok('no page errors');
  } catch (e) { console.log('FAIL', e, errs, await w.evaluate(() => JSON.stringify([document.body.className, krajok.screen.sys, krajok.screen.first, krajok.native.on, krajok.native.holds, krajok.native.fails, document.getElementById('toast').innerText])).catch(() => '')); process.exitCode = 1; }
  await app.close().catch(() => {}); fake.kill(); if (!process.env.LOOK) fs.rmSync(tmp, { recursive: true, force: true }); process.exit();
})();
