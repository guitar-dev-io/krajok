// One Android phone by cable and by Wi-Fi: its window goes from one to the other and back, asked for or because the way in
// use broke, with what was set, held and recorded; and it does not go where it should not. Against the fake adb server.
// usage: node e2e_handoff.js [a|b|c] ; a: what works, b: what must not happen, and two phones, c: UHID, sound, and what needs a yes; all when left out
const { _electron } = require('./driver');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path'), assert = require('assert');
const wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const W = '192.168.1.77:37001', WIFI = 'adb:' + W;

async function run(part) {
  const tmp = fs.mkdtempSync('/tmp/krajokmove-'), logf = tmp + '/adb.log', log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise((r, no) => { const b = Buffer.from(q), s = net.connect(+port, '127.0.0.1', () => s.write(b.length.toString(16).padStart(4, '0') + q)); s.on('data', d => { s.destroy(); /^OKAY/.test(d) ? r() : no(new Error(q + ': ' + d)); }); });
  if (part === 'c') fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ audio: true, input: 'uhid' }));
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: process.env.KRAJOK_CORE || path.join(__dirname, '../core/target/release/krajok-core') } });
  const errs = [], watch = w => { w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); return w; };
  const w = watch(await app.firstWindow()), ev = (f, a) => w.evaluate(f, a);
  const at = async (p, x, y) => { const b = await p.locator('#screen').boundingBox(); return [b.x + x * b.width, b.y + y * b.height]; };
  const on = (udid, p = w) => p.waitForFunction(u => krajok.live?.udid === u && krajok.screen.first && !krajok.live.gone, udid, { timeout: 25000 });
  const settled = () => w.waitForFunction(() => document.getElementById('move').hidden, null, { timeout: 25000 });
  const ids = () => log().filter(l => l[0] === 'server').map(l => l[1]);
  const box = async p => (await app.browserWindow(p)).evaluate(b => [b.id, b.getBounds()]);
  const via = async (p = w) => { const n = log().length; await p.mouse.click(...await at(p, .5, .5)); await wait(250); const t = log().slice(n).filter(l => l[0] === 'touch@'); assert(t.length === 2, 'touches: ' + JSON.stringify([t, await p.evaluate(() => [krajok.input.on, document.hidden, krajok.live?.udid, document.elementFromPoint(innerWidth / 2 - 30, innerHeight / 2)?.id])])); assert.equal(t[0][1], t[1][1]); return log().find(l => l[0] === 'via' && l[1] === t[0][1])[2]; };
  const toast = async t => { await w.waitForFunction(t => document.getElementById('toast').textContent.includes(t), t, { timeout: 15000 }).catch(async () => assert.fail(`${t} / ${await w.textContent('#toast')}`)); };
  /** No stream began while another of the same phone went on. */
  const single = () => { const open = new Set(); for (const [k, id] of log()) { if (k === 'server') { open.add(id); assert(open.size <= 1, 'two streams at once'); } else if (k === 'ended') open.delete(id); } };
  const start = async () => { await w.waitForSelector('.dev:has-text("Xiaomi จำลอง")', { timeout: 9000 }); await w.click('.dev .go'); await on('adb:SER1'); await wait(1200); };
  try {
    await tell('test:authorize'); await tell(`test:phone:${W}|SER1`);
    if (part === 'a') {
      await w.waitForSelector('.dev:has-text("สาย USB และ WiFi")', { timeout: 9000 }); assert.equal(await w.locator('.dev').count(), 1);
      assert.equal(await w.textContent('.dev .via'), 'เชื่อมต่อผ่าน WiFi'); ok('one row for one phone, with both ways');
      await tell(`test:mdns:adb-SER1-x|${W}|SER1`); await start(); assert.equal(await w.textContent('#b-way'), 'USB');
      await (await app.browserWindow(w)).evaluate(b => b.setBounds({ x: 120, y: 60, width: 520, height: 900 })); await wait(900);
      await ev(() => { window.home = 0; new MutationObserver(() => { if (document.body.classList.contains('home')) window.home++; }).observe(document.body, { attributes: true }); });
      const before = await box(w), held = log().length;

      // a finger is down when it goes
      await w.mouse.move(...await at(w, .3, .3)); await w.mouse.down(); await wait(150);
      const steps = await ev(async () => { await krajok.moveTo('wifi'); return krajok.lastMove; }); await w.mouse.up();
      await on(WIFI); assert.deepEqual(steps.steps, ['preparing', 'verifying', 'reconnecting', 'restoring']);
      const touch = log().slice(held).filter(l => l[0] === 'touch@'); assert.equal(touch[0][2], 0); assert.equal(touch.at(-1)[2], 1); assert(touch.every(t => t[1] === touch[0][1]), 'nothing of that press went to the new stream');
      assert.equal(await w.textContent('#b-way'), 'WiFi'); assert.equal(await via(), W); single(); assert.equal(ids().length, 2);
      assert.deepEqual(await box(w), before); assert.equal(await ev(() => window.home), 0); assert(await w.isHidden('#move'));
      ok(`USB to Wi-Fi: same window and place, the press let go, one stream at a time; the picture stood still for ${steps.cut} ms`); assert(steps.cut > 0);

      // recorded, turned, and in UHID
      await w.click('#b-rec'); await wait(1500); const back = await ev(async () => { await krajok.moveTo('usb'); return krajok.lastMove; }); await on('adb:SER1'); await wait(1500);
      assert.equal(await w.getAttribute('#b-rec', 'aria-pressed'), 'true'); await w.click('#b-rec'); await wait(1800);
      const clips = [tmp, os.homedir()].map(h => path.join(h, 'Movies/Krajok')).flatMap(d => { try { return fs.readdirSync(d).map(f => path.join(d, f)); } catch { return []; } }).filter(f => path.basename(f).startsWith('Xiaomi จำลอง') && fs.statSync(f).mtimeMs > Date.now() - 12000);
      assert.equal(clips.length, 1, clips.join());
      const probe = (...a) => execFileSync('ffprobe', ['-v', 'error', ...a, '-of', 'csv=p=0', clips[0]]).toString().trim().split('\n');
      const pts = probe('-select_streams', 'v', '-show_entries', 'packet=pts_time').map(parseFloat), dur = pts.at(-1) - pts[0]; const kinds = probe('-show_entries', 'stream=codec_type');
      const bad = execFileSync('sh', ['-c', 'ffmpeg -v error -i "$1" -f null - 2>&1 | grep -vc "dts to muxer\\|Last message" || true', '-', clips[0]]).toString().trim(); if (bad === '0') fs.rmSync(clips[0]); else fs.renameSync(clips[0], '/tmp/krajok-move-clip.mp4');
      const ad = kinds.includes('audio') ? (a => a.at(-1) - a[0])(probe('-select_streams', 'a', '-show_entries', 'packet=pts_time').map(parseFloat)) : null;
      assert.equal(bad, '0', 'it decodes'); assert([...pts].sort((a, b) => a - b).every((t, i, l) => !i || t > l[i - 1]) && dur > 3 && dur < 12, `${dur} s`);
      assert(ad === null || Math.abs(ad - dur) < .5, `picture ${dur} s, sound ${ad} s`);
      ok(`Wi-Fi to USB while recording: one file, ${dur.toFixed(1)} s of picture${ad === null ? '' : `, ${ad.toFixed(1)} s of sound`}, it decodes; stood still for ${back.cut} ms`);

      await tell('test:turn'); await w.waitForFunction(() => krajok.screen.w > krajok.screen.h); await wait(500);
      // by itself: the cable comes out, then the Wi-Fi goes after the cable is in again
      const list = ids().length; await tell('test:out:SER1'); await on(WIFI); await toast('สายหลุด สลับไปใช้ WiFi แล้ว'); await settled(); assert.equal(await via(), W); assert.equal(ids().length, list + 1);
      ok('the cable out: on to Wi-Fi by itself');
      await tell('test:phone:SER1|SER1'); await wait(9000); assert.equal(await w.textContent('#b-way'), 'WiFi', 'no preference: it stays');
      await tell('test:mdns:||'); await tell(`test:out:${W}`); await on('adb:SER1'); await toast('WiFi หลุด สลับไปใช้ USB แล้ว'); await settled(); assert.equal(await via(), 'SER1'); assert.equal(await ev(() => window.home), 0);
      single(); ok('the Wi-Fi gone: back to the cable; in between it stays where it is');

      // at a new address, found by what it announces; and the preferred way, once it is there
      await tell('test:mdns:adb-SER1-x|192.168.1.99:41000|SER1'); await wait(300); await ev(() => krajok.moveTo('wifi')); await on('adb:192.168.1.99:41000'); assert.equal(await via(), '192.168.1.99:41000');
      ok('a new address: found by its serial');
      await tell('test:locked:SER1|1'); await ev(() => krajok.moveTo('usb')); assert.equal(await ev(() => krajok.lastMove.error), 'adbauth'); assert.equal(await via(), '192.168.1.99:41000'); await tell('test:locked:SER1|0'); ok('the cable, not allowed yet: it says so, and stays on Wi-Fi');
      await w.click('#b-way'); await w.waitForSelector('#diag[open] #dRows .app'); await w.screenshot({ path: tmp + '/diag.png' }); await w.click('#dRows button:has-text("เชื่อมต่อผ่าน USB")'); await on('adb:SER1'); await settled();
      await w.click('#b-way'); await w.selectOption('#dPrefer', 'wifi'); await w.click('#diag menu .main'); await on('adb:192.168.1.99:41000'); await settled(); await ev(() => host.set('prefer', '')); ok('from “Check connection”; and to the preferred way by itself');
      assert.equal(Object.keys(JSON.parse(fs.readFileSync(tmp + '/settings.json')).droids || {}).length, 1, 'one phone is remembered once');
      await w.click('#b-out'); await w.waitForSelector('body.home'); await wait(3500); assert.equal(await w.locator('.dev').count(), 1); ok('one row after all of that');
    } else if (part === 'c') {
      await start(); assert.equal(await w.textContent('#b-mode'), 'UHID'); await ev(() => document.getElementById('screen').focus());
      const kb = id => log().slice(log().findIndex(l => l[0] === 'server' && l[1] === id)).filter(l => l[0] === 'uhid' && l[1] === 1).map(l => l.slice(2));
      await w.keyboard.down('KeyA'); await wait(200); await ev(() => krajok.moveTo('wifi')); await on(WIFI);
      const old = log().slice(0, log().findIndex(l => l[0] === 'server' && l[1] === ids()[1])), last = old.filter(l => l[0] === 'uhid' && l[1] === 1).at(-1); assert(last && last.slice(2).every(b => !b), 'the key was let go on the old way: ' + last);
      await w.keyboard.up('KeyA'); assert.equal(await w.textContent('#b-mode'), 'UHID'); const plus = log().filter(l => l[0] === 'uhid+').length; assert.equal(plus % 2, 0); assert(plus >= 6, 'its devices are there again');
      await w.keyboard.press('KeyB'); await wait(200); assert.equal(kb(ids()[1]).filter(b => b.includes(5)).length, 1, 'pressed once'); single(); ok('UHID: the held key let go, the same mode again, each key once');
      // with sound, recorded over the change
      await w.waitForFunction(() => krajok.sound.time !== undefined || krajok.sound.next !== undefined); await w.click('#b-rec'); await w.waitForFunction(() => krajok.rec?.t0); await wait(1500); await ev(() => krajok.moveTo('usb')); await on('adb:SER1'); const over = await ev(() => (Date.now() - krajok.rec.t0) / 1000); await wait(2000); await w.click('#b-rec'); await wait(1800);
      const clip = [tmp, os.homedir()].map(h => path.join(h, 'Movies/Krajok')).flatMap(d => { try { return fs.readdirSync(d).map(f => path.join(d, f)); } catch { return []; } }).filter(f => path.basename(f).startsWith('Xiaomi จำลอง') && fs.statSync(f).mtimeMs > Date.now() - 12000); assert.equal(clip.length, 1);
      const times = k => execFileSync('ffprobe', ['-v', 'error', '-select_streams', k, '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', clip[0]]).toString().trim().split('\n').map(parseFloat), [v, a] = [times('v'), times('a')]; fs.rmSync(clip[0]);
      const late = l => l.filter(t => t > l[0] + over + .5).length; assert(a.length > 50 && late(a) > 10 && late(v) > 10, `after the change: ${late(v)} pictures, ${late(a)} of sound, at ${over}; ${v[0]}-${v.at(-1)}, ${a[0]}-${a.at(-1)}`); assert(Math.abs(a.at(-1) - v.at(-1)) < .5, `${v.at(-1)} ${a.at(-1)}`); ok(`one file with sound: the picture ends at ${v.at(-1).toFixed(2)} s, the sound at ${a.at(-1).toFixed(2)} s`);
      // a phone that does not tell which one it is
      const go = () => { ev(() => { krajok.moveTo('wifi'); }); }, n = ids().length;
      await tell(`test:locked:${W}|1`); await ev(() => krajok.moveTo('wifi')); assert.equal(await ev(() => krajok.live.udid), 'adb:SER1'); ok(`one that has not allowed this computer: not taken (${await ev(() => krajok.lastMove.error)})`); await tell(`test:locked:${W}|0`); assert.equal(ids().length, n);
      const X = '192.168.1.88:37001'; await tell(`test:out:${W}`); for (const s of ['SER1', X]) { await tell(`test:id:${s}|null`); await tell(`test:told:${s}|0123456789ABCDEF`); } await tell(`test:phone:${X}|SER1`); await w.click('#b-out'); await w.waitForSelector('body.home'); await wait(3500); await start(); const m = ids().length;
      go(); await w.waitForSelector('#move button:has-text("เป็นเครื่องเดียวกัน")', { timeout: 15000 }); assert.equal(ids().length, m, 'nothing was opened before the yes'); await w.screenshot({ path: tmp + '/diag.png' });
      await w.click('#move button:has-text("ไม่ใช่")'); assert.equal(await ev(() => krajok.live.udid), 'adb:SER1'); go(); await w.click('#move button:has-text("เป็นเครื่องเดียวกัน")', { timeout: 15000 }); await on('adb:' + X); ok('one that cannot tell: asked first, and taken after a yes');
      await tell('test:locked:SER1|1'); await ev(() => krajok.moveTo('usb')); assert.equal(await ev(() => krajok.live.udid), 'adb:' + X); ok(`a cable that is not allowed yet (${await ev(() => krajok.lastMove.error)}): stays on Wi-Fi`);
    } else {
      await start(); const n = ids().length, same = async (code, why) => { const m = await ev(async () => { await krajok.moveTo('wifi'); return krajok.lastMove; }); assert.equal(m.error, code, JSON.stringify(m)); assert.equal(await ev(() => krajok.live.udid), 'adb:SER1'); assert.equal(await via(), 'SER1'); assert.equal(ids().length, n, 'the stream went on'); ok(why); };
      await tell(`test:id:${W}|another`); await same('otherphone', 'the same serial, another phone: not taken');
      await tell(`test:id:${W}|id-SER1`); await tell(`test:phone:${W}|SER9`); await same('otherphone', 'an address that is another phone of the same model now: not taken'); await tell(`test:phone:${W}|SER1`);
      await tell(`test:gone:${W}`); await same('nowifi', 'not on Wi-Fi: it says so, and the picture goes on'); await tell(`test:phone:${W}|SER1`);

      // connected, and no picture: back to the cable
      await tell(`test:black:${W}|1`); const r = await ev(async () => { await krajok.moveTo('wifi'); return krajok.lastMove; }); assert(r.rolled && r.steps.includes('rollback'), JSON.stringify(r)); assert.equal(await via(), 'SER1'); await toast('ไม่สำเร็จ ยังใช้ USB อยู่'); single();
      ok(`no picture that way: back on the cable, and why; stood still for ${r.cut} ms`);
      // and with the cable out as well there is nothing left: the picture stays, and what to do
      await ev(() => host.set('autoSwitch', true)); await tell('test:out:SER1'); await w.waitForSelector('body.home', { timeout: 30000 }); ok('no way left: home, where it says why'); await tell(`test:black:${W}|0`);

      // turned off: as it always was
      await tell('test:phone:SER1|SER1'); await ev(() => host.set('autoSwitch', false)); await w.reload(); await start(); await tell('test:out:SER1'); await w.waitForSelector('body.home', { timeout: 9000 }); assert.equal(await ev(() => krajok.live), null); ok('switching by itself turned off: home, as before');
      await tell('test:phone:SER1|SER1'); await ev(() => host.set('autoSwitch', true)); await w.reload(); await start();

      // many at once: only one change, and leaving during one leaves nothing behind
      const c = ids().length; await ev(() => Promise.all([krajok.moveTo('wifi'), krajok.moveTo('wifi'), krajok.moveTo('wifi')])); await on(WIFI); assert.equal(ids().length, c + 1); single(); ok('asked three times: moved once');
      ev(() => { krajok.moveTo('usb'); }); await wait(300); await w.click('#b-out'); await w.waitForSelector('body.home'); await wait(3500); assert.equal(await ev(() => krajok.live), null); { const l = log(), open = ids().filter(i => !l.some(x => x[0] === 'ended' && x[1] === i)); assert.deepEqual(open, []); } ok('left in the middle of it: no stream stays behind');

      // two of one model; only the window whose phone changed is touched
      await tell('test:phone:TWIN|TWIN'); await w.waitForFunction(() => document.querySelectorAll('.dev').length === 2, null, { timeout: 9000 }); await w.click('.dev:has(.via) .go'); await on('adb:SER1'); await wait(800);
      const opened = app.waitForEvent('window'); await ev(() => host.newWindow()); const b = watch(await opened); await b.waitForFunction(() => document.querySelectorAll('.dev').length === 2, null, { timeout: 9000 });
      await b.click('.dev .go:has-text("เชื่อมต่อ")'); await on('adb:TWIN', b); await wait(800); const k = log().filter(l => l[0] === 'via' && l[2] === 'TWIN').length;
      await tell('test:out:SER1'); await on(WIFI); await wait(800); assert.equal(await ev(() => krajok.live.udid), WIFI); assert.equal(await b.evaluate(() => krajok.live.udid), 'adb:TWIN'); assert.equal(log().filter(l => l[0] === 'via' && l[2] === 'TWIN').length, k); for (const [p, to] of [[w, W], [b, 'TWIN'], [w, W]]) { await p.bringToFront(); await wait(200); assert.equal(await via(p), to); }
      ok('two phones of one model: one goes over, the other goes on, and each gets its own touches');
      assert(!log().some(l => l[0] === 'kill' || (l[0] === 'exec' && /tcpip|setprop/.test(l[1])) || (l[0] === 'disconnect')), 'adb is left alone'); ok('adb is not restarted, and no port is opened');
    }
    assert.deepEqual(errs, []); ok('no errors in the window');
  } catch (e) { console.log('FAIL', part, e); await w.screenshot({ path: tmp + '/fail.png' }).catch(() => {}); fs.copyFileSync(logf, `/tmp/krajok-move-${part}.log`); process.exitCode = 1; }
  await app.close(); fake.kill();
}
(async () => { for (const p of process.argv[2] ? [process.argv[2]] : ['a', 'b', 'c']) await run(p); })();
