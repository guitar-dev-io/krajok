// The toolbar and the settings, against the fake Android phone: what comes into the bar where there is room, the menu's switches, and the kinds of settings.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const assert = require('assert'), fs = require('fs'), net = require('net'), path = require('path');
const tmp = fs.mkdtempSync('/tmp/krajokbar-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
(async () => {
  const fake = spawn('python3', [__dirname + '/fake_adb.py', tmp + '/adb.log'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(Buffer.byteLength(q).toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  try {
    const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message));
    await tell('test:authorize'); await w.waitForSelector('.dev .go:not([disabled])', { timeout: 9000 });
    const size = async (width, height) => { await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), { x: 20, y: 20, width, height }); await wait(500); };
    const up = () => w.evaluate(() => ['up', 'down', 'turn', 'full'].filter(k => document.getElementById('bar').contains(document.getElementById('b-' + k))).join());

    await w.click('#openSettings'); await w.waitForSelector('#settings[open]');
    assert.deepEqual(await w.$$eval('#settings [role=tabpanel]:not([hidden])', l => l.map(x => x.id)), ['t-general']);
    await w.focus('#tab-general'); await w.keyboard.press('ArrowDown'); assert.equal(await w.getAttribute('#tab-connect', 'aria-selected'), 'true'); assert(await w.isVisible('#sConn') && await w.isHidden('#sLang'));
    await w.click('#tab-control'); assert(await w.isVisible('#sScroll') && await w.isHidden('[name=mode][value=uhid]')); await w.click('#sMore summary'); assert(await w.isVisible('[name=mode][value=uhid]'));
    await w.click('#settings menu .main'); ok('settings by kind, by mouse and by arrow keys; what is technical is folded');

    await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
    await size(415, 780); assert.equal(await up(), 'up,down,turn,full'); assert(await w.isVisible('#b-up') && await w.getAttribute('#b-up', 'aria-label'));
    const n = fs.readFileSync(tmp + '/adb.log', 'utf8').length; await w.click('#b-up'); await w.click('#b-up'); await wait(200);
    assert.equal(fs.readFileSync(tmp + '/adb.log', 'utf8').slice(n).split('\n').filter(l => l.startsWith('["key"')).length, 4, 'two presses, down and up'); ok('a high window: volume, turning and full screen in the bar');
    const menu = () => w.evaluate(() => document.getElementById('moreMenu').matches(':popover-open'));
    for (const want of [true, false, true, false]) { await w.click('#b-menu'); await wait(250); assert.equal(await menu(), want, 'the menu after a press'); } ok('the button of the menu opens it, and closes it');
    for (const id of ['view', 'list']) {
      const d = { view: 'view', list: 'apps' }[id], open = () => w.evaluate(d => document.getElementById(d).open, d);
      await w.click('#b-' + id); await wait(400); assert(await open(), d); const r = await w.locator('#' + d).boundingBox(); await w.mouse.click(r.x + 12, r.y + 12); await wait(200); assert(await open(), 'a press inside leaves it open');
      const b = await w.locator('#b-' + id).boundingBox(); await w.mouse.click(b.x + b.width - 4, 45); await wait(200); assert(!await open(), 'a press beside ' + d + ' closes it');
    } ok('what a button of the bar opens is closed by a press beside it');
    assert(await w.evaluate(() => document.getElementById('moreMenu').contains(document.getElementById('b-group')))); assert.equal(await w.evaluate(() => document.querySelector('#moreMenu button').id), 'b-group'); ok('one phone: controlling several is the first in the menu');
    await size(415, 420); assert.equal(await up(), ''); await w.click('#b-menu'); await w.click('#b-up'); assert(await w.isVisible('#moreMenu'), 'open for the next press');
    { const m = await w.locator('#moreMenu').boundingBox(), h = await w.evaluate(() => innerHeight); assert(m.y >= 0 && m.y + m.height <= h, JSON.stringify([m, h])); }
    await w.click('#b-gear'); await w.waitForSelector('#settings[open]'); await w.keyboard.press('Escape'); ok('a low window: they are in the menu, which scrolls and stays open for the volume');

    assert.equal(await w.getAttribute('#b-still', 'aria-checked'), 'false'); assert(!(await w.getAttribute('#b-menu', 'class') || '').includes('lit'));
    await w.click('#b-menu'); await w.click('#b-notify'); assert.equal(await w.getAttribute('#b-notify', 'aria-checked'), 'true'); assert(!(await w.getAttribute('#b-menu', 'class') || '').includes('lit'));
    await w.click('#b-menu'); await w.click('#b-still'); assert.equal(await w.getAttribute('#b-still', 'aria-checked'), 'true'); assert((await w.getAttribute('#b-menu', 'class')).includes('lit')); ok('switches in the menu; the dot is only for a mode that changes what the mouse does');
    await w.click('#b-mode'); assert(await w.isVisible('[name=mode][value=uhid]')); await w.keyboard.press('Escape'); ok('the word in the bar opens the way of control');
    assert.deepEqual(errs, []);
  } finally { await app.close(); fake.kill(); }
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
