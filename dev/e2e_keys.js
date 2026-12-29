// Sets of game controls in the window, against the fake Android: the old layout taken over, sets added, changed and shared, each way
// to press, and the set of the app that is in front.
const kajok = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokkeys-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const saved = () => JSON.parse(fs.readFileSync(tmp + '/settings.json'));
(async () => {
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: 'th', layout: [{ type: 'tap', x: .8, y: .7, key: 'Space' }] }));
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await kajok.launch({ env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const click = id => w.evaluate(i => document.getElementById(i).click(), id), names = () => w.$$eval('#kSet option', l => l.map(o => o.textContent));
  const touches = async f => { const n = log().length; await f(); await wait(200); return log().slice(n).filter(l => l[0] === 'touch').map(l => l[1]); }; // 0: down, 1: up
  const place = (sel, x, y) => w.evaluate(([s, x, y]) => { const c = document.getElementById('screen').getBoundingClientRect(), e = document.querySelector(s), go = (t, k, x, y) => t.dispatchEvent(new PointerEvent(k, { bubbles: true, cancelable: true, clientX: x, clientY: y })); go(e, 'pointerdown', 0, 0); go(window, 'pointermove', c.x + x * c.width, c.y + y * c.height); go(window, 'pointerup', 0, 0); }, [sel, x, y]);
  try {
    await tell('test:authorize'); await w.waitForSelector('.dev:has-text("Xiaomi จำลอง") .go:not([disabled])', { timeout: 9000 });
    await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
    await click('b-game'); assert.equal(await w.evaluate(() => document.querySelectorAll('#keymap .ctl').length), 1); await w.focus('#screen');
    assert.deepEqual(await touches(async () => { await w.keyboard.down('Space'); await wait(60); await w.keyboard.up('Space'); }), [0, 1]); ok('the layout of 1.6.4 goes on working');

    await click('b-edit'); await w.waitForSelector('#editor:not([hidden])'); assert.deepEqual(await names(), ['ชุดปุ่ม']);
    await w.selectOption('#kNew', 'shooter'); await wait(100); assert.deepEqual(await names(), ['ชุดปุ่ม', 'เดินและยิง (WASD)']); assert.equal(await w.evaluate(() => document.querySelectorAll('#keymap .ctl').length), 7);
    await wait(200); assert(await w.evaluate(() => document.getElementById('screen').getBoundingClientRect().bottom <= document.getElementById('editor').getBoundingClientRect().top)); ok('the strip leaves the whole picture free');
    await w.selectOption('#kNew', 'copy'); await wait(100); assert.equal((await names())[2], 'เดินและยิง (WASD) 2');
    await w.click('#kDrop'); assert.equal((await names()).length, 3); await w.click('#kDrop'); assert.equal((await names()).length, 2); ok('a set to start from, a copy of it, and the copy deleted after a second press');

    await w.selectOption('#kNew', 'empty'); await wait(100); await w.fill('#kName', 'เกมของฉัน'); await w.evaluate(() => { const n = document.getElementById('kName'); n.dispatchEvent(new Event('change')); n.blur(); });
    assert.equal((await names())[2], 'เกมของฉัน');
    for (const [key, press, x] of [['KeyE', 'toggle', .3], ['KeyR', 'once', .5]]) {
      await w.click('#editor [data-add=tap]'); await place('.ctl.sel', x, .5); await w.keyboard.press(key === 'KeyE' ? 'e' : 'r'); await w.selectOption('#kPress', press);
    }
    await w.waitForFunction(() => document.getElementById('kAppName').textContent === 'com.miui.home');
    await w.screenshot({ path: tmp + '/edit.png' });
    await click('editDone'); await wait(300);
    const mine = saved().layouts[2]; assert.deepEqual(mine.keys.map(k => [k.key, k.press, +k.x.toFixed(2)]), [['KeyE', 'toggle', .3], ['KeyR', 'once', .5]]); assert.equal(saved().layoutNow, mine.id); ok('a set of its own, with its name and ways to press, is kept');

    await w.focus('#screen');
    assert.deepEqual(await touches(() => w.keyboard.press('e')), [0]); assert(await w.isVisible('.ctl.toggle.down')); await w.screenshot({ path: tmp + '/play.png' });
    assert.deepEqual(await touches(() => w.keyboard.press('e')), [1]); assert.equal(await w.evaluate(() => document.querySelectorAll('.ctl.down').length), 0);
    assert.deepEqual(await touches(async () => { await w.keyboard.down('r'); await wait(150); await w.keyboard.up('r'); }), [0, 1]);
    await touches(() => w.keyboard.press('e')); assert.deepEqual(await touches(() => click('b-game')), [1]); ok('toggle and once on the phone; leaving game mode lifts what was held');

    // for an app
    await w.evaluate(() => krajok.call('app', { name: 'launch', text: 'com.game.one' })); await wait(200);
    await click('b-edit'); await w.waitForFunction(() => document.getElementById('kAppName').textContent === 'com.game.one'); await w.check('#kApp');
    await w.selectOption('#kSet', 'first'); await wait(100); assert.equal(await w.evaluate(() => document.getElementById('kApp').checked), false); await click('editDone'); await wait(300);
    assert.deepEqual(saved().layouts.map(s => s.apps), [[], [], ['com.game.one']]); assert.equal(saved().layoutNow, 'first'); await click('b-game'); await wait(100);
    await click('b-game'); await w.waitForSelector('.ctl.toggle'); assert((await w.textContent('#toast')).includes('เกมของฉัน')); await click('b-game'); await wait(100);
    ok('game mode takes the set of the app in front');

    // shared
    await click('b-edit'); await w.selectOption('#kSet', mine.id); await click('kCopy'); await wait(200); await w.selectOption('#kNew', 'paste'); await wait(300); assert.equal((await names())[3], 'เกมของฉัน 2');
    await w.evaluate(() => host.copy('something else')); await w.selectOption('#kNew', 'paste'); await wait(300); assert.equal((await names()).length, 4); await click('editDone'); await wait(300);
    assert.deepEqual(saved().layouts[3].keys, mine.keys); assert.deepEqual(saved().layouts[3].apps, []); ok('copied as text and added from the clipboard; another text is refused');
    assert.deepEqual(errs, []); ok('no errors on the page');
  } finally { console.log('    ' + tmp); await app.close(); fake.kill(); }
})().then(() => process.exit(0), e => { console.error('FAIL', e); process.exit(1); });
