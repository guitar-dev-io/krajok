// UHID input in the whole app, against the fake Android phone. It shows what is sent, not what a real phone makes of it.
const { _electron } = require('playwright-core');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokuhid-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse), until = async (f, what) => { for (let i = 0; i < 80; i++) { if (await f()) return; await wait(50); } throw new Error('not in time: ' + what); };
const KB = 1, MOUSE = 2, BTN = 11;
// the mouse is lent only to the window in front, which is not ours while someone uses the computer: it comes to the front first
let front;
(async () => {
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const errs = [];
  const start = async (...args) => {
    const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app'), ...args],
      env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
    const w = await app.firstWindow(); w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    front = async () => {
      const focused = await app.evaluate(async ({ app: a, BrowserWindow }) => { a.focus({ steal: true }); const b = BrowserWindow.getAllWindows()[0]; b.focus(); await new Promise(r => setTimeout(r, 300)); return b.isFocused(); });
      if (!focused) throw new Error('the window could not come to the front, and macOS lends the mouse only to that one: run this test while nobody uses the computer');
    };
    await w.waitForSelector('.dev:has-text("Xiaomi")', { timeout: 9000 }); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await until(() => w.evaluate(() => krajok.screen.first), 'picture');
    return { app, w, at: async (x, y) => { const b = await w.locator('#screen').boundingBox(); return [b.x + x * b.width, b.y + y * b.height]; }, held: () => w.evaluate(() => krajok.input.capture.held && !!document.pointerLockElement), mode: () => w.textContent('#b-mode') };
  };
  let n = 0; const mark = () => { n = log().length; }, since = (...k) => log().slice(n).filter(l => k.includes(l[0])), hid = id => since('uhid').filter(l => l[1] === id).map(l => l.slice(2));
  const saved = () => { try { return JSON.parse(fs.readFileSync(tmp + '/settings.json')).input; } catch { return undefined; } };
  await tell('test:authorize');

  // Automatic, on a phone that refuses injected events
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th","input":"auto"}'); await tell('test:may inject 0');
  let { app, w, at, held, mode } = await start(); assert.equal(await mode(), 'SDK'); mark();
  await front(); await w.mouse.click(...await at(.5, .5)); await until(async () => await mode() === 'UHID', 'the change to UHID'); await wait(300);
  assert.deepEqual(since('uhid+').map(l => [l[1], l[2], l[3], l[5]]), [[KB, 0, 0, 63], [MOUSE, 0, 0, 67], [BTN, 0, 0, 39]]); assert.equal(since('uhid').length, 0); assert.equal(since('reset').length, 0); assert.equal(log().filter(l => l[0] === 'exec' && l[1].includes('scid=')).length, 1);
  assert((await w.textContent('#toast')).includes('UHID')); await w.screenshot({ path: tmp + '/1.png' }); ok('Automatic goes to UHID after a refusal; same stream, and the click is not repeated');

  mark(); await front(); await w.mouse.click(...await at(.5, .5)); await until(held, 'capture'); await wait(200); assert.equal(since('uhid', 'touch').length, 0); ok('a click takes the mouse, and is not sent');
  mark(); const [cx, cy] = await at(.5, .5); await w.mouse.move(cx + 30, cy - 20); await w.mouse.down(); await w.mouse.move(cx + 40, cy - 20, { steps: 5 }); await w.mouse.up(); await wait(200);
  { const r = hid(MOUSE), sum = i => r.reduce((a, b) => a + (b[i] << 24 >> 24), 0); assert.deepEqual([sum(1), sum(2)], [40, -20], JSON.stringify(r)); assert(r.some(x => x[0] === 1 && !x[1]) && r.some(x => x[0] === 1 && x[1])); assert.deepEqual(r.at(-1), [0, 0, 0, 0, 0]); assert.equal(since('touch').length, 0); } ok('movement, click and drag');
  mark(); await w.mouse.click(cx, cy, { button: 'right' }); await w.mouse.click(cx, cy, { button: 'middle' }); await w.mouse.wheel(0, 200); await w.mouse.wheel(-100, 0); await wait(300);
  { const r = hid(MOUSE); assert(r.some(x => x[0] === 2) && r.some(x => x[0] === 4)); assert(r.some(x => x[3] === 254) && r.some(x => x[4] === 255), JSON.stringify(r)); } ok('right, middle, wheel');
  mark(); await w.keyboard.press('Shift+a'); await wait(200); assert.deepEqual(hid(KB), [[2, 0, 0, 0, 0, 0, 0, 0], [2, 0, 4, 0, 0, 0, 0, 0], [2, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0]]); assert.equal(since('key').length, 0); ok('keys with modifiers');

  mark(); await w.mouse.down(); await w.keyboard.down('Shift'); await wait(100); await w.keyboard.press('Escape'); await until(async () => !await held(), 'release'); await wait(200);
  assert.deepEqual(hid(MOUSE).at(-1), [0, 0, 0, 0, 0]); assert.deepEqual(hid(KB).at(-1), Array(8).fill(0)); assert(!hid(KB).some(r => r.slice(2).includes(0x29))); await w.mouse.up(); await w.keyboard.up('Shift'); ok('Esc gives the mouse back, lifts all, and does not reach Android');
  mark(); await w.click('#b-back'); await wait(150); await w.click('#b-home'); await wait(150); await w.click('#b-apps'); await wait(150); await w.click('#b-menu'); await w.click('#b-up'); await wait(150); await w.click('#b-menu'); await w.click('#b-down'); await wait(200);
  assert.deepEqual(hid(BTN), [[2], [0], [1], [0], [4], [0], [8], [0], [16], [0]]); assert.equal(since('key', 'exec').length, 0); ok('Back, Home, Recents and volume are HID keys, not injected');
  await wait(600); mark(); await w.focus('#screen'); await w.keyboard.press('Alt'); await until(held, 'capture by Alt'); await w.keyboard.press('Alt'); await until(async () => !await held(), 'release by Alt'); await w.keyboard.press('Meta'); await until(held, 'capture by Command'); await w.keyboard.press('Meta'); await until(async () => !await held(), 'release by Command'); assert.equal(hid(KB).length, 0); ok('Alt and Command toggle, and do not reach Android');

  const take = async () => { await wait(300); await front(); await w.mouse.click(...await at(.5, .5)); await until(held, 'capture'); }, gone = async t => { await until(async () => !await held(), t); };
  await take(); await w.mouse.down(); mark(); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('blur')); await gone('blur'); await wait(100); assert.deepEqual(hid(MOUSE).at(-1), [0, 0, 0, 0, 0]); await w.mouse.up(); await take(); ok('another window: the mouse is free, and can be taken again');
  await app.evaluate(({ Menu, BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-settings')); await w.waitForSelector('#settings[open]'); await w.click('#tab-control'); await gone('settings'); await w.waitForSelector('#droidFacts dt:has-text("ปุ่มผ่าน UHID")'); await w.locator('[name=mode][value=uhid]').scrollIntoViewIfNeeded(); await w.screenshot({ path: tmp + '/2.png' }); await w.click('#settings menu .main'); ok('a dialog frees it first');
  const second = app.waitForEvent('window'); await take(); await w.evaluate(() => { host.newWindow(); }); const b = await second; await b.waitForSelector('.dev'); await b.evaluate(() => host.capture(true)); await gone('second window'); await b.close(); ok('one window at a time has it');
  mark(); await w.evaluate(t => krajok.call('text', { text: t }), 'สวัสดี').then(r => assert.equal(r.pasted, true)); await wait(150); assert.deepEqual(since('text'), [['text', 0, 'สวัสดี']]); assert.deepEqual(hid(BTN), [[64], [0]]); ok('Thai text: the clipboard, and a paste key');
  assert.equal(await w.evaluate(() => krajok.call('input', { input: { mouse: 'uhid', keyboard: 'uhid' } }).then(v => v.buttons.switcher)), 'hid');

  // back to SDK and forth, while the picture goes on
  await tell('test:may inject 1'); const pick = async m => { await w.click('#b-mode'); await w.click(`.way:has([value=${m}])`); await wait(300); await w.click('#settings menu .main'); };
  mark(); await pick('sdk'); assert.equal(await mode(), 'SDK'); assert.equal(saved(), 'sdk'); assert.deepEqual(since('uhid-').map(l => l[1]), [KB, MOUSE, BTN]);
  mark(); await w.mouse.click(...await at(.5, .5)); await w.keyboard.press('b'); await wait(200); assert.deepEqual(since('touch').map(l => l[1]), [0, 1]); assert.equal(since('key').length, 2); assert.equal(since('uhid').length, 0); ok('SDK again: touches by place');
  await tell('test:may recents 0'); mark(); await pick('uhid'); assert.equal(await mode(), 'UHID'); assert.equal(saved(), 'uhid'); assert.equal(since('uhid+').length, 3); await wait(500);
  mark(); await w.click('#b-apps'); await wait(200); assert.deepEqual(hid(KB).map(r => [r[0], r[2]]), [[8, 0], [8, 0x2b], [8, 0], [0, 0]]); assert.equal(hid(BTN).length, 0); ok('a phone without a key for Recents gets the shortcut instead');
  assert(+await w.textContent('#fps b') > 30); assert.equal(log().filter(l => l[0] === 'exec' && l[1].includes('scid=')).length, 1); assert(await w.evaluate(() => !!krajok.live)); ok('the picture went on through all changes');
  await take(); mark(); await w.evaluate(() => document.getElementById('b-out').click()); await w.waitForSelector('body.home'); await wait(400); assert(await w.evaluate(() => !document.pointerLockElement)); assert.deepEqual(since('uhid-').map(l => l[1]), [KB, MOUSE, BTN]); ok('disconnecting frees the mouse and removes the devices');
  await app.close();

  // the command line, over a saved choice
  await tell('test:may recents 1'); fs.writeFileSync(tmp + '/settings.json', '{"lang":"th","input":"sdk"}'); mark(); ({ app, w, at, held, mode } = await start('--mouse=uhid', '--keyboard=uhid')); assert.equal(await mode(), 'UHID'); assert.equal(saved(), 'sdk'); await app.close(); await wait(300); assert.equal(since('uhid-').length, 3); ok('--mouse=uhid --keyboard=uhid, for this run; quitting removes the devices');
  mark(); ({ app, w, at, held, mode } = await start('-M')); assert.equal(await mode(), 'UHID+SDK'); assert.deepEqual(since('uhid+').map(l => l[1]), [MOUSE, BTN]); await w.keyboard.press('b'); await wait(200); assert.equal(since('key').length, 2); await app.close(); ok('-M alone: the keyboard stays as the settings say');

  // a phone that does not let its shell use UHID: asking the server would end the picture
  await tell('test:may uhid 0'); fs.writeFileSync(tmp + '/settings.json', '{"lang":"th","input":"uhid"}'); mark(); ({ app, w, at, held, mode } = await start()); await wait(500); assert.equal(await mode(), 'SDK'); assert((await w.textContent('#toast')).includes('ไม่เปิดให้ใช้ UHID')); await tell('test:may inject 0'); await w.mouse.click(...await at(.5, .5)); await w.waitForSelector('#toast:has-text("การตั้งค่าความปลอดภัย")', { timeout: 4000 });
  assert.equal(since('uhid+', 'died').length, 0); assert(await w.evaluate(() => !!krajok.live)); await app.close(); ok('no UHID on the phone: the picture stays, the mode says SDK, and a refusal is explained');
  // the default, on a phone that refuses: nothing changes unless the user says so
  await tell('test:may uhid 1'); await tell('test:may inject 0'); fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}'); ({ app, w, at, held, mode } = await start()); mark(); await w.mouse.click(...await at(.5, .5)); await w.waitForSelector('#toast button:has-text("เปลี่ยนเป็น UHID")', { timeout: 4000 }); assert.equal(since('uhid+').length, 0); await w.click('#toast button'); await until(async () => await mode() === 'UHID', 'UHID by hand'); assert.equal(saved(), undefined); await app.close(); ok('SDK stays SDK, with an offer');
  assert.deepEqual(errs, []); ok('no page errors'); fake.kill(); console.log(tmp); process.exit(0);
})().catch(e => { console.error('FAIL', e); console.log(tmp); process.exit(1); });
