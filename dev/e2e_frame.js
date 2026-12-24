// The device frame in the whole app, against the fake Android phone: switched while the picture goes on, clicks on the
// screen and none on the frame, its buttons, a turned phone, a resized window, and captures in the frame.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokframe-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const made = []; // what the test saved: taken away at the end
const newest = (since, ext) => made[made.push([tmp, os.homedir()].flatMap(h => ['Pictures', 'Movies'].map(k => path.join(h, k, 'Krajok')))
  .flatMap(d => { try { return fs.readdirSync(d).map(f => path.join(d, f)); } catch { return []; } })
  .filter(f => f.endsWith(ext) && path.basename(f).startsWith('Xiaomi จำลอง') && fs.statSync(f).mtimeMs >= since).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]) - 1];
const pngSize = f => { const b = fs.readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20), b[25]]; }; // width, height, color type (6: with alpha)
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  try {
    await tell('test:authorize'); await w.waitForSelector('.dev:has-text("Xiaomi จำลอง")', { timeout: 8000 });
    await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(2500);
    const at = async (x, y) => { const b = await w.locator('#screen').boundingBox(); return [b.x + x * b.width, b.y + y * b.height]; };
    let n = log().length; const since = k => log().slice(n).filter(l => l[0] === k), streams = () => log().filter(l => l[0] === 'exec' && l[1].includes('scid=')).length;
    const tapX = async (x, y) => { n = log().length; await w.mouse.click(...await at(x, y)); await wait(200); const t = since('touch'); assert(t.length >= 2, 'no touch'); return [t[0][3], t[0][4], t[0][5], t[0][6]]; };
    const choose = async (id, v) => { if (!await w.isVisible('#view[open]')) await w.click('#b-view'); typeof v === 'boolean' ? await w.setChecked('#' + id, v) : await w.selectOption('#' + id, v); await wait(250); };
    const done = () => w.click('#view menu .main');

    assert(await w.isHidden('#bezel') && await w.isHidden('#hw')); const plain = await w.locator('#screen').boundingBox();
    let [x, y] = await tapX(.5, .5); assert(Math.abs(x - 432) < 4 && Math.abs(y - 960) < 6); ok('no frame unless chosen; input as before');

    await choose('fMode', 'auto'); assert((await w.textContent('#fWho')).includes('ไม่รู้รุ่น'), 'a Xiaomi of a Pixel\'s size gets a frame of its own shape'); await done(); await wait(300);
    assert(await w.isVisible('#bezel')); assert.equal(streams(), 1, 'the stream was not started again');
    const framed = await w.locator('#screen').boundingBox(), bz = await w.locator('#bezel').boundingBox();
    assert(framed.height < plain.height && bz.x < framed.x && bz.x + bz.width > framed.x + framed.width, 'the frame is around the picture');
    assert(Math.abs(framed.width / framed.height - 864 / 1920) < .01, 'not squeezed');
    await w.screenshot({ path: tmp + '/1.png' }); ok('Automatic frame, at once, on the same stream');

    for (const [px, py] of [[.5, .5], [.1, .9], [.97, .03]]) { [x, y] = await tapX(px, py); assert(Math.abs(x - 864 * px) < 5 && Math.abs(y - 1920 * py) < 8, `${px},${py}: ${x},${y}`); }
    n = log().length; await w.mouse.click(framed.x - 4, framed.y + framed.height / 2); await w.mouse.click(framed.x + framed.width / 2, framed.y + framed.height + 6); await wait(200);
    assert.equal(since('touch').length, 0, 'a click on the frame is no touch');
    n = log().length; await w.mouse.move(framed.x + framed.width / 2, framed.y + framed.height / 2); await w.mouse.down(); await w.mouse.move(framed.x - 30, framed.y + framed.height / 2, { steps: 4 }); await w.mouse.up(); await wait(200);
    const drag = since('touch'); assert(drag.length >= 3 && drag.every(t => t[3] >= 0 && t[3] <= 864), 'a drag that leaves the screen stays at its edge');
    ok('clicks land by the screen\'s own bounds; none on the frame; drags stay on the screen');

    const btns = await w.$$eval('#hw .hw', e => e.map(b => b.dataset.button)); assert.deepEqual(btns.sort(), ['lock', 'volumeDown', 'volumeUp']);
    n = log().length; for (const b of ['lock', 'volumeUp', 'volumeDown']) { await w.click(`#hw .hw[data-button=${b}]`); await wait(150); }
    assert.deepEqual(since('key').filter(k => k[1] === 0).map(k => k[2]), [26, 24, 25]); assert.equal(since('touch').length, 0);
    assert.equal(await w.evaluate(() => document.activeElement.id), 'screen', 'the keyboard stays with the phone');
    await choose('fKeys', false); await done(); assert.equal(await w.$$eval('#hw .hw', e => e.length), 0);
    await choose('fKeys', true); await done(); ok('the buttons on the frame go the toolbar\'s way to the phone, and can be turned off');

    await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.setSize(700, 600); }); await wait(500);
    const small = await w.locator('#screen').boundingBox(); assert(small.height < framed.height);
    [x, y] = await tapX(.25, .75); assert(Math.abs(x - 216) < 5 && Math.abs(y - 1440) < 8); ok('a resized window');

    await tell('test:turn'); await wait(1800); assert.deepEqual(await w.evaluate(() => [krajok.screen.w, krajok.screen.h]), [1920, 864]);
    const turned = await w.locator('#screen').boundingBox(), tb = await w.locator('#bezel').boundingBox();
    assert(turned.width > turned.height && tb.width > tb.height, 'the frame turned with the phone');
    [x, y] = await tapX(.5, .5); assert(Math.abs(x - 960) < 6 && Math.abs(y - 432) < 6); await w.screenshot({ path: tmp + '/2.png' });
    await tell('test:turn'); await wait(1800); ok('a turned phone, and its frame');

    await choose('fMode', 'minimal'); assert(await w.isVisible('#bezel')); assert.equal(await w.$$eval('#hw .hw', e => e.length), 0);
    await choose('fMode', 'presentation'); await choose('fBack', 'dusk'); assert((await w.evaluate(() => document.getElementById('stageBox').style.background)).includes('gradient'));
    await choose('fMode', 'custom'); assert(await w.isHidden('#bezel'), 'no custom frame chosen yet'); assert(await w.isVisible('#fCustom'));
    await choose('fMode', 'none'); assert(await w.isHidden('#bezel')); assert.equal(await w.evaluate(() => document.getElementById('stageBox').style.background), '');
    await done(); assert.equal(streams(), 1); [x] = await tapX(.5, .5); assert(Math.abs(x - 432) < 4); ok('Minimal, Presentation, Custom and None, all on one stream');

    const saved = JSON.parse(fs.readFileSync(tmp + '/settings.json')).frames; assert.deepEqual(Object.keys(saved), ['adb:SER1']); assert.equal(saved['adb:SER1'].mode, 'none'); ok('the choice is kept for this phone');

    // captures
    await choose('fMode', 'auto'); await choose('fExport', 'frame'); await done();
    let t0 = Date.now() - 1000; await w.click('#b-shot'); await wait(800);
    let f = newest(t0, '.png'); assert(f, 'no screenshot'); let [pw, ph, type] = pngSize(f); assert(pw > 864 && ph > 1920 && type === 6, `${pw}×${ph} ${type}`); ok(`a clear PNG of the screen in its frame, ${pw}×${ph}`);
    await choose('fExport', 'back'); await choose('fBack', 'mint'); await done();
    t0 = Date.now() - 1000; await w.click('#b-shot'); await wait(800); f = newest(t0, '.png'); const [bw, bh] = pngSize(f); assert(bw > pw && bh > ph); ok('with a background');
    await choose('fExport', 'screen'); await done();
    t0 = Date.now() - 1000; await w.click('#b-shot'); await wait(800); f = newest(t0, '.png'); assert.deepEqual(pngSize(f).slice(0, 2), [864, 1920]); ok('the screen alone, as before');

    t0 = Date.now() - 1000; await w.click('#b-rec'); await wait(2500); await w.click('#b-rec'); await wait(1500);
    f = newest(t0, '.mp4') || newest(t0, '.webm'); assert(f && fs.statSync(f).size > 10000, 'no video'); console.log('    errors after a plain recording:', errs.length); ok('a recording of the screen alone, as before');
    await choose('fExport', 'frame'); await done();
    t0 = Date.now() - 1000; await w.click('#b-rec'); await wait(2500);
    const fps = +await w.textContent('#fps b'); assert(fps > 45, fps + ' FPS while recording in a frame');
    await w.click('#b-rec'); await wait(1500); f = newest(t0, '.mp4') || newest(t0, '.webm'); assert(f && fs.statSync(f).size > 10000, 'no video'); ok(`a recording in the frame (${fs.statSync(f).size} bytes), ${fps} FPS on the screen`);
    assert.equal(await w.evaluate(() => krajok.screen.onPaint), null, 'nothing is drawn twice after it ends');

    // the toolbar: one column, the rest in “More”
    const bar = await w.locator('#bar').boundingBox(); assert(bar.width <= 56, 'one column: ' + bar.width);
    assert(await w.isVisible('#b-shot') && await w.isVisible('#b-lock') && await w.isVisible('#b-list') && await w.isHidden('#moreMenu'));
    await w.click('#b-menu'); await w.waitForSelector('#moreMenu:popover-open'); assert(await w.isVisible('#b-turn') && await w.isVisible('#b-gear') && await w.isHidden('#b-bt'));
    await w.screenshot({ path: tmp + '/3.png' });
    n = log().length; await w.keyboard.press('Escape'); await wait(200); assert(await w.isHidden('#moreMenu')); assert.equal(since('key').length, 0, 'Esc closes the menu and is not the phone\'s');
    await w.click('#b-menu'); await w.click('#b-turn'); await wait(400); assert(await w.isHidden('#moreMenu')); assert.equal(await w.evaluate(() => krajok.screen.turn), 90);
    await w.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+Shift+KeyO'); await wait(400); assert.equal(await w.evaluate(() => krajok.screen.turn), 180, 'its key as before');
    await w.click('#b-menu'); await w.click('#b-turn'); await w.click('#b-menu'); await w.click('#b-turn'); await wait(300); assert.equal(await w.evaluate(() => krajok.screen.turn), 0);
    ok('a toolbar of one column; the rest in More, with its keys, and Esc only closes it');
    await w.click('#b-menu'); await w.click('#b-gear'); await w.waitForSelector('#settings[open]'); await w.click('#tab-control'); await w.click('#sMore summary');
    assert(await w.isHidden('#sIos') && await w.isVisible('#sDroid') && await w.isVisible('#sPointer') && await w.isHidden('#sPinned'));
    await w.click('#sAll'); await w.click('#tab-connect'); assert(await w.isVisible('#sIos')); await w.click('#settings menu .main');
    ok('settings: only what is for an Android, the rest on request; always-on-top only in the window\'s settings');
    await w.click('#b-out'); await w.waitForSelector('body.home'); await wait(300);
    assert.deepEqual(await w.$$eval('footer button', b => b.map(x => x.id)), ['openIos', 'openPair', 'byAddress', 'openSettings', 'openDiag', 'openTerm', 'newWindow']);
    await w.screenshot({ path: tmp + '/4.png' }); ok('the home page: connecting first');

    // the cable comes out of a phone that is on Wi-Fi too: it goes on there, in the same window, and keeps recording
    // adb holds it three times: on the cable, at its address, and by the name it announces; it is one phone, in one row
    await tell('test:phone:192.168.1.77:5555|SER1'); await tell('test:phone:adb-SER1-x._adb-tls-connect._tcp|SER1');
    await w.waitForSelector('.dev:has-text("สาย USB และ WiFi")', { timeout: 9000 });
    assert.equal(await w.locator('#devices .dev').count(), 1, 'one row for the one phone'); ok('one phone held by adb three ways: one row');
    await tell('test:gone:adb-SER1-x._adb-tls-connect._tcp');
    await w.click('.dev:has-text("สาย USB") .go'); await w.waitForSelector('body.live'); await wait(2000);
    assert.equal(await w.evaluate(() => krajok.live.udid), 'adb:SER1');
    await w.evaluate(() => { window.wentHome = false; new MutationObserver(() => { if (document.body.className === 'home') window.wentHome = true; }).observe(document.body, { attributes: true }); });
    const t1 = Date.now(); await w.click('#b-rec'); await wait(1500);
    await tell('test:gone:SER1'); await tell('test:drop');
    await w.waitForFunction(() => krajok.live?.udid === 'adb:192.168.1.77:5555' && krajok.screen.first, null, { timeout: 20000 });
    assert(!await w.evaluate(() => window.wentHome), 'stays in the window');
    await w.waitForFunction(() => document.getElementById('toast').textContent.includes('สลับไปใช้ WiFi'), null, { timeout: 5000 }); // said once the picture is there
    await wait(1500); assert.equal(await w.getAttribute('#b-rec', 'aria-pressed'), 'true', 'still recording');
    n = log().length; [x, y] = await tapX(.5, .5); assert(Math.abs(x - 432) < 4 && Math.abs(y - 960) < 6, 'taps on Wi-Fi');
    await w.click('#b-rec'); await wait(1500);
    const clips = [tmp, os.homedir()].map(h => path.join(h, 'Movies/Krajok')).flatMap(d => { try { return fs.readdirSync(d).map(f => path.join(d, f)); } catch { return []; } })
      .filter(f => path.basename(f).startsWith('Xiaomi จำลอง') && fs.statSync(f).mtimeMs >= t1);
    made.push(...clips); assert.equal(clips.length, 1, clips.join()); assert(clips.every(f => fs.statSync(f).size > 10000));
    ok('cable out: on to Wi-Fi in the same window, taps there, the recording goes on in the same file');

    assert.deepEqual(errs, []); ok('no errors in the window');
  } catch (e) { console.log('FAIL', e); await w.screenshot({ path: tmp + '/fail.png' }).catch(() => {}); process.exitCode = 1; }
  for (const f of made) if (f) fs.rmSync(f, { force: true });
  console.log(tmp); await app.close(); fake.kill();
})();
