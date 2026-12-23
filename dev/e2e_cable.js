// A recording of an iPhone on its cable has the phone's sound, in step with the picture. The fake phone (KRAJOK_USB=beep) is
// white and gives a tone together, for a tenth of each second. The core is built with fake-bt.
const { _electron } = require('./driver');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), assert = require('assert');
const wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const run = (c, a) => execFileSync(c, a, { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
/** Where the flashes and the tones of a film begin, in seconds. */
function begins(f) {
  const start = l => l.filter((x, i) => x[1] && i && !l[i - 1][1]).map(x => x[0]);
  const at = run('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', f]).toString().trim().split('\n').map(parseFloat);
  const px = run('ffmpeg', ['-v', 'error', '-i', f, '-fps_mode', 'passthrough', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
  const s = run('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', '48000', '-f', 's16le', '-']), n = 240, sound = [];
  for (let i = 0; i + n * 2 <= s.length; i += n * 2) { let m = 0; for (let j = 0; j < n; j++) m = Math.max(m, Math.abs(s.readInt16LE(i + j * 2))); sound.push([i / 2 / 48000, m > 2000]); }
  const first = parseFloat(run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', f]).toString()) || 0;
  return { flash: start(at.map((t, i) => [t, px[i] > 225])), tone: start(sound).map(t => t + first), end: [at.at(-1), sound.at(-1)?.[0]] };
}
async function phone(usb, go) {
  const tmp = fs.mkdtempSync('/tmp/krajokcable-'), rec = tmp + '/rec'; fs.mkdirSync(rec); fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: 'th', recDir: rec, volume: .5 }));
  const fake = spawn('python3', [__dirname + '/fake_ios16.py', tmp + '/ios.log'], { stdio: ['ignore', 'pipe', 'inherit'] }), port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:' + port, KRAJOK_BT_LOG: tmp + '/bt.log', KRAJOK_USB: usb, KRAJOK_CORE: path.join(__dirname, '../core/target/fake/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const film = async ms => {
    const old = fs.readdirSync(rec); await w.click('#b-rec'); await w.waitForFunction(() => krajok.rec?.t0, null, { timeout: 9000 }); await wait(ms); await w.click('#b-rec');
    for (let i = 0; i < 100; i++) { const f = fs.readdirSync(rec).find(f => !old.includes(f)); if (f && await w.evaluate(() => /บันทึกวิดีโอแล้ว/.test(document.getElementById('toast').innerText) && !krajok.rec)) { await wait(300); return rec + '/' + f; } await wait(100); }
    throw new Error('no film');
  };
  try { await w.waitForSelector('.dev .go:not([disabled])', { timeout: 15000 }); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await w.waitForFunction(() => krajok.screen.first); await wait(1500); await go(w, film); assert.deepEqual(errs, []); } finally { await app.close(); fake.kill(); }
}
(async () => {
  // a flash at the very end has no room for its tone; 20-60 ms on a computer at rest, more on a busy one
  await phone('beep', async (w, film) => {
    for (const [i, ms] of [[1, 5200], [2, 4000]]) {
      const b = begins(await film(ms)), d = b.flash.filter(t => t < b.end[1] - .2).map(t => b.tone.map(x => x - t).sort((p, q) => Math.abs(p) - Math.abs(q))[0]);
      assert(b.flash.length >= 3 && b.tone.length >= 3, JSON.stringify(b)); assert(Math.abs(b.end[0] - b.end[1]) < .4, 'picture and sound are as long: ' + b.end);
      assert(d.every(x => Math.abs(x) < .2), 'the tones come with the flashes: ' + JSON.stringify(b));
      assert.equal(await w.evaluate(() => krajok.sound.ctx), null, 'nothing of the sound stays after it');
      ok(`film ${i} has the sound of the phone, ${d.map(x => Math.round(x * 1000)).join(' ')} ms from the picture`);
    }
  });
  await phone('nomic', async (w, film) => {
    await w.evaluate(() => { window.said = []; new MutationObserver(() => said.push(document.getElementById('toast').innerText)).observe(document.getElementById('toast'), { childList: true, subtree: true, characterData: true }); });
    const f = await film(2500); assert((await w.evaluate(() => said.join('|'))).includes('ไมโครโฟน')); assert(run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', f]).toString().includes('video'));
    ok('without the microphone permission it says so, and records the picture');
  });
  ok('no errors in the window');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
