// The picture as scrcpy 5.2's options make it, against the fake phone: the sound on the phone too, the orientation kept,
// and view only, where nothing the mouse or the keys do reaches the phone.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokview-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const until = async (f, what, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(100)) { const v = f(); if (v) return v; } throw new Error('waited for ' + what); };
(async () => {
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ audio: true }));
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const errs = [], w = await app.firstWindow(); w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const servers = () => log().filter(l => l[0] === 'server').map(l => l[1]), opt = id => log().find(l => l[0] === 'power' && l[1] === id)[2];
  const next = (old, what) => until(() => { const s = servers().at(-1); return s && s !== old && s; }, what);
  const click = id => w.evaluate(i => document.getElementById(i).click(), id);

  await tell('test:authorize'); await w.waitForSelector('.dev:has-text("Xiaomi จำลอง") .go:not([disabled])', { timeout: 9000 });
  await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
  let s = servers().at(-1); assert(!opt(s).audio_dup && !opt(s).capture_orientation, JSON.stringify(opt(s)));
  ok('nothing chosen: neither option is asked for, as before');

  await click('b-view'); await w.waitForSelector('#vDupRow:not([hidden])'); assert(await w.isVisible('#vLockRow'));
  await w.check('#vDup'); s = await next(s, 'a stream with the sound on the phone too'); assert.deepEqual([opt(s).audio_source, opt(s).audio_dup], ['playback', 'true'], 'scrcpy plays it twice only from the playback');
  await w.selectOption('#vLock', '2'); s = await next(s, 'a stream kept upright'); assert.deepEqual([opt(s).audio_dup, opt(s).capture_orientation], ['true', '@0']);
  ok('the sound on the phone too, and the picture kept upright: the stream starts again with them');
  await w.selectOption('#vLock', '0'); s = await next(s, 'turning with the phone again'); assert(!opt(s).capture_orientation);
  await w.evaluate(() => document.querySelector('dialog[open]')?.close()); await wait(300);

  // view only: a click and a key do nothing; the bar still works
  await click('b-still'); await wait(300); assert.equal(await w.getAttribute('#b-still', 'aria-pressed'), 'true');
  let n = log().length; const box = await w.locator('#screen').boundingBox();
  await w.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await w.focus('#screen'); await w.keyboard.press('a'); await wait(600);
  assert.deepEqual(log().slice(n).filter(l => ['touch', 'touch@', 'key', 'uhid', 'text'].includes(l[0])), []);
  await click('b-home'); await until(() => log().slice(n).some(l => l[0] === 'key' && l[2] === 3), 'Home from the bar');
  ok('view only: the mouse and the keys do not reach the phone, the bar\'s Home does');
  await click('b-still'); await wait(300); n = log().length;
  await w.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await until(() => log().slice(n).some(l => l[0].startsWith('touch')), 'a touch again');
  ok('in control again: a click touches the phone');

  // at its real size, in the middle of windows of any size, each pixel of the phone is one of the screen
  const off = await w.evaluate(async () => {
    const d = devicePixelRatio, box = document.getElementById('stageBox'), c = document.getElementById('screen'), sel = document.getElementById('vFit'), out = [];
    sel.value = 'orig'; sel.dispatchEvent(new Event('change'));
    for (const by of [0, 1, .5, 1.5, 2.25]) {
      box.style.marginLeft = box.style.marginTop = by + 'px'; await new Promise(r => setTimeout(r, 150));
      const r = c.getBoundingClientRect(), far = v => Math.abs(v * d - Math.round(v * d)), now = [far(r.x), far(r.y)]; const l = c.style.left, t = c.style.top;
      c.style.left = c.style.top = ''; const q = c.getBoundingClientRect(); out.push({ now: Math.max(...now), without: Math.max(far(q.x), far(q.y)), size: [r.width * d, r.height * d] }); c.style.left = l; c.style.top = t;
    }
    box.style.marginLeft = box.style.marginTop = ''; sel.value = ''; sel.dispatchEvent(new Event('change')); return { out, w: krajok.screen.w, h: krajok.screen.h };
  });
  if (process.env.V) console.log(JSON.stringify(off));
  assert(off.out.every(o => o.now < .02 && Math.abs(o.size[0] - off.w) < .1 && Math.abs(o.size[1] - off.h) < .1), JSON.stringify(off)); assert(off.out.some(o => o.without > .2), 'the test shows nothing: ' + JSON.stringify(off));
  ok('real size: every edge of the picture is on a whole pixel of the screen');

  assert.deepEqual(errs, []); ok('no errors in the window');
  await app.close(); fake.kill(); console.log(tmp);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
