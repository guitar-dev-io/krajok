// Leaving a phone and coming back at once, while something asked before is still on its way (another quality, a screenshot, a recording),
// against the fake Android phone: the old answer must not end the new connection, and nothing may hold the window on the way home.
const { _electron } = require('./driver');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokagain-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
(async () => {
  for (const d of ['p', 'm']) fs.mkdirSync(path.join(tmp, d));
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: 'th', audio: true, volume: .02, shotDir: tmp + '/p', recDir: tmp + '/m' }));
  const fake = spawn('python3', [__dirname + '/fake_adb.py', tmp + '/adb.log'], { stdio: ['ignore', 'pipe', 'inherit'] }); process.on('exit', () => fake.kill());
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  await new Promise(r => { const q = 'test:authorize', s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')], env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const on = async () => { await w.waitForSelector('.dev .go', { timeout: 9000 }); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 9000 }); }, out = async () => { await w.click('#b-out'); await w.waitForSelector('body.home', { timeout: 7000 }); };
  const quality = v => w.evaluate(v => { const e = document.getElementById('vProfile'); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, v);
  for (let i = 0; i < 12; i++) { await on(); await wait(i * 40); await quality(i % 2 ? 'low' : 'balanced'); await wait(i % 4 * 60); await out(); await wait(i % 3 * 100); await on(); await wait(300); assert.equal(await w.evaluate(() => document.body.className), 'live', 'thrown out again, round ' + i); await out(); }
  ok('left while the quality changes, and back at once: the new connection stays');
  await on(); await w.waitForFunction(() => krajok.screen.first); await w.click('#b-shot'); await out(); await on(); await w.waitForFunction(() => krajok.screen.first); ok('left in the middle of a screenshot');
  await w.click('#b-rec'); await w.waitForFunction(() => krajok.rec?.mr); await wait(1200); await out(); assert.equal(fs.readdirSync(tmp + '/m').length, 1); ok('left while recording: the file is there');
  await on(); await w.waitForFunction(() => krajok.screen.first); await w.click('#b-rec'); await w.waitForFunction(() => krajok.rec?.mr); await wait(600); await w.evaluate(() => krajok.rec.mr.stop()); await wait(300); await out(); ok('also when the recorder had ended by itself');
  await on(); await w.waitForFunction(() => krajok.screen.first); await wait(500);
  for (let i = 0; i < 8; i++) { // stopped just as the recorder hands over its second part: WebKit threw that one away
    for (const f of fs.readdirSync(tmp + '/m')) fs.rmSync(tmp + '/m/' + f);
    await w.click('#b-rec'); await w.waitForFunction(() => krajok.rec?.mr);
    const wall = await w.evaluate(d => new Promise(ok => { const t = performance.now(); let n = 0; krajok.rec.mr.addEventListener('dataavailable', () => { if (++n === 1) setTimeout(() => { ok((performance.now() - t) / 1000); document.getElementById('b-rec').click(); }, d); }); }), 960 + i * 12);
    await wait(1100); const [f] = fs.readdirSync(tmp + '/m'), end = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', tmp + '/m/' + f]).toString().trim().split('\n').at(-1)); assert(end > wall - .3, `${end} s of ${wall}`);
  } ok('a recording has its last second, whenever it is stopped');
  assert.equal(await w.evaluate(() => document.body.className), 'live'); assert.deepEqual(errs, []); ok('and it still connects; no page errors');
  await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit();
})().catch(e => { console.log('FAIL', e, tmp); process.exit(1); });
