// Direct Pointer over UHID in the whole app, against the fake Android phone. It shows where Krajok sends a click, and
// that the computer's mouse stays free. Whether a real phone takes the touch screen only that phone can show.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokdirect-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse), until = async (f, what, ms = 6000) => { for (let i = 0; i < ms / 50; i++) { if (await f()) return; await wait(50); } throw new Error('not in time: ' + what); };
const part = process.argv[2]; // touch, led, or both
const KB = 1, MOUSE = 2, BTN = 11, TOUCH = 12, s8 = v => v << 24 >> 24;
let fake, page; const errs = []; process.on('exit', () => fake?.kill());
// the mouse is lent only to the window in front, which is not ours while someone uses the computer: it comes to the front first
let front;
(async () => {
  fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const start = async (...args) => {
    const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app'), ...args],
      env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
    const w = page = await app.firstWindow(); w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    front = async () => {
      const focused = await app.evaluate(async ({ app: a, BrowserWindow }) => { a.focus({ steal: true }); const b = BrowserWindow.getAllWindows()[0]; b.focus(); await new Promise(r => setTimeout(r, 300)); return b.isFocused(); });
      if (!focused) throw new Error('the window could not come to the front, and macOS lends the mouse only to that one: run this test while nobody uses the computer');
    };
    await w.evaluate(() => { window.locks = 0; const f = Element.prototype.requestPointerLock; Element.prototype.requestPointerLock = function (...a) { window.locks++; return f.apply(this, a); }; });
    await w.waitForSelector('.dev:has-text("Xiaomi")', { timeout: 9000 }); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await until(() => w.evaluate(() => krajok.screen.first), 'picture');
    return { app, w, at: async (x, y) => { const b = await w.locator('#screen').boundingBox(); return [b.x + x * b.width, b.y + y * b.height]; }, state: () => w.evaluate(() => krajok.pointer?.provider + ' ' + krajok.pointer?.mode + ' ' + krajok.pointer?.state), free: () => w.evaluate(() => !window.locks && !document.pointerLockElement && krajok.input.capture.state === 'free') };
  };
  let n = 0; const mark = () => { n = log().length; }, since = (...k) => log().slice(n).filter(l => k.includes(l[0])), hid = id => since('uhid').filter(l => l[1] === id).map(l => l.slice(2));
  /** The reports of the touch screen: how many fingers, and the first of them. */
  const fingers = () => hid(TOUCH).map(r => ({ n: r[30], tip: r[0], id: r[1], x: (r[2] | r[3] << 8) / 32767, y: (r[4] | r[5] << 8) / 32767, tip2: r[6], id2: r[7] }));
  const close = (f, x, y, t = .006) => assert(Math.hypot(f.x - x, f.y - y) < t, `${f.x},${f.y} is not ${x},${y}`);
  const direct = () => fs.writeFileSync(tmp + '/settings.json', '{"lang":"th","input":"uhid","pointer":"direct"}');
  await tell('test:authorize'); await tell('test:may inject 0');

  let app, w, at, state, free;
  if (part !== 'led') {
  // ---- the touch screen, on a phone that refuses injected events
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th","input":"sdk"}');
  ({ app, w, at, state, free } = await start('--mouse=uhid', '--keyboard=uhid', '--pointer-mode=direct'));
  assert.deepEqual(since('uhid+').map(l => l[1]), [KB, TOUCH, BTN]); await until(async () => await state() === 'uhid-touch direct active', 'the touch screen'); assert.deepEqual(JSON.parse(fs.readFileSync(tmp + '/settings.json')).pointer, undefined); ok('--pointer-mode=direct: a touch screen instead of the mouse, once Android says that it took it');
  const taps = async (map = (x, y) => [x, y]) => { for (const [x, y] of [[.5, .5], [.004, .004], [.996, .004], [.004, .996], [.996, .996], [.25, .8]]) { mark(); await w.mouse.click(...await at(x, y)); await until(() => fingers().length >= 2, 'tap'); await wait(40); const f = fingers(); assert.deepEqual(f.map(v => v.tip), [1, 0]); close(f[0], ...map(x, y)); assert.equal(since('touch', 'key').length, 0); } };
  await taps(); assert(await free()); ok('middle, corners and in between; the mouse is never taken');
  await (await app.browserWindow(w)).evaluate(b => b.setSize(520, 760)); await wait(500); await taps(); await (await app.browserWindow(w)).evaluate(b => b.setSize(1200, 700)); await wait(500); await taps(); ok('another size of the window: the same places');
  { const b = await w.locator('#stageBox').boundingBox(), s = await w.locator('#screen').boundingBox(); assert(s.x - b.x > 20); mark(); await w.mouse.click(b.x + 5, b.y + b.height / 2); await w.mouse.wheel(0, 100); await wait(200); assert.equal(since('uhid').length, 0); } ok('beside the picture nothing is sent');
  mark(); await w.mouse.move(...await at(.5, .8)); await w.mouse.down(); await w.mouse.move(...await at(.5, .3), { steps: 8 }); await w.mouse.up(); await wait(200); { const f = fingers(); assert(f.length > 5 && f.slice(0, -1).every(v => v.tip) && !f.at(-1).tip); close(f[0], .5, .8); close(f.at(-1), .5, .3); }
  mark(); await w.mouse.move(...await at(.4, .4)); await w.mouse.down(); await wait(700); assert.deepEqual(fingers().map(f => f.tip), [1]); await w.mouse.up(); await wait(100); assert.deepEqual(fingers().map(f => f.tip), [1, 0]);
  mark(); await w.mouse.dblclick(...await at(.4, .4)); await wait(200); assert.deepEqual(fingers().map(f => f.tip), [1, 0, 1, 0]); mark(); await w.mouse.wheel(0, 60); await wait(400); { const f = fingers(); assert(f.length >= 3 && f[0].tip && !f.at(-1).tip && f.at(-1).y < f[0].y); } ok('swipe, long press, double click and wheel');
  mark(); await w.mouse.click(...await at(.5, .5), { button: 'right' }); await wait(200); assert.deepEqual(hid(BTN), [[2], [0]]); assert.equal(fingers().length, 0); mark(); for (const b of ['back', 'home', 'apps']) { await w.click('#b-' + b); await wait(150); } assert.deepEqual(hid(BTN), [[2], [0], [1], [0], [4], [0]]); await taps(); ok('right click is Back; the toolbar works right after the phone, and the phone after the toolbar');
  mark(); await w.keyboard.down('Alt'); await w.mouse.move(...await at(.4, .4)); await w.mouse.down(); await w.mouse.move(...await at(.3, .3)); await w.mouse.up(); await w.keyboard.up('Alt'); await wait(200); { const f = fingers(); assert(f.some(v => v.n === 2 && v.tip && v.tip2 && v.id === 0 && v.id2 === 1)); assert(!f.at(-1).tip); } assert(await free()); ok('two fingers with Alt, and Alt does not take the mouse');

  await tell('test:turn'); await until(() => w.evaluate(() => krajok.screen.w > krajok.screen.h), 'the turn'); await wait(400); await taps((x, y) => [1 - y, x]); ok('turned to the left: the same places on the panel');
  await tell('test:half'); await wait(600); await taps((x, y) => [y, 1 - x]); ok('and to the other side, where the picture has the same size');
  mark(); await w.mouse.move(...await at(.5, .5)); await w.mouse.down(); await wait(100); await tell('test:turn'); await until(() => w.evaluate(() => krajok.screen.w < krajok.screen.h), 'the turn back'); await wait(500); assert(!fingers().at(-1).tip); await w.mouse.up(); await taps(); ok('a turn in the middle of a press lifts the finger');

  mark(); await w.mouse.move(...await at(.5, .5)); await w.mouse.down(); await w.keyboard.down('Shift'); await wait(100); await w.evaluate(() => window.dispatchEvent(new Event('blur'))); await wait(200); assert(!fingers().at(-1).tip); assert.deepEqual(hid(KB).at(-1), Array(8).fill(0)); await w.mouse.up(); await w.keyboard.up('Shift'); ok('another window: nothing stays pressed');
  mark(); await w.keyboard.press('Escape'); await wait(150); assert(hid(KB).some(r => r[2] === 0x29)); ok('Esc is a key for the phone, for there is nothing to give back');

  // ---- changing the mode, while the picture goes on
  await w.click('#b-mode'); await w.waitForSelector('#settings[open]'); assert(await w.isChecked('[name=pointer][value=direct]')); assert.equal(await w.textContent('#ptState'), 'Direct Pointer Active'); assert(await w.isHidden('#ptCal')); await w.locator('[name=pointer][value=direct]').scrollIntoViewIfNeeded(); await w.screenshot({ path: tmp + '/1.png' });
  mark(); await w.click('.way:has([name=pointer][value=relative])'); await until(async () => await w.textContent('#ptState') === 'Relative Pointer Active', 'relative'); assert.deepEqual([since('uhid+').map(l => l[1]), since('uhid-').map(l => l[1])], [[MOUSE], [TOUCH]]); await w.click('#settings menu .main');
  mark(); await front(); await w.mouse.click(...await at(.5, .5)); await until(() => w.evaluate(() => krajok.input.capture.held), 'capture'); assert.equal(since('uhid').length, 0); await w.keyboard.press('Escape'); await until(() => w.evaluate(() => !document.pointerLockElement), 'release'); await wait(600); ok('Relative Pointer takes the mouse as before');
  await w.click('#b-mode'); await w.click('.way:has([name=pointer][value=direct])'); await until(async () => await state() === 'uhid-touch direct active', 'direct again'); await w.click('#settings menu .main'); await taps(); assert.equal(JSON.parse(fs.readFileSync(tmp + '/settings.json')).pointer, 'direct'); assert.equal(log().filter(l => l[0] === 'exec' && l[1].includes('scid=')).length, 1); ok('and back; one stream all the time');
  await w.click('#b-out'); await w.waitForSelector('body.home'); await wait(500); mark(); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(300); await until(async () => await state() === 'uhid-touch direct active', 'the same after connecting again'); await taps(); await app.close(); ok('disconnect and connect again: the same way in');

  // ---- the phone's display is off: that is no answer
  await tell('test:may lit 0'); direct(); mark(); ({ app, w, at, state, free } = await start()); await wait(4500); assert.equal(await state(), 'uhid-touch direct check'); await w.mouse.click(...await at(.5, .5)); await wait(200); assert.equal(hid(TOUCH).length, 0); await tell('test:may lit 1'); await until(async () => await state() === 'uhid-touch direct active', 'a lit display'); await taps(); ok('while the display is off nothing is pressed, and nothing is given up');
  mark(); await w.evaluate(async () => { host.set('quality', { profile: 'low' }); }); await w.click('#b-view'); await w.selectOption('#vProfile', 'low'); await until(() => since('uhid+').length === 3, 'a new stream', 15000); await until(async () => await state() === 'uhid-touch direct active', 'the same mode'); await w.click('#view menu .main'); await taps(); await app.close(); ok('another quality keeps the way of input');

  }
  if (part !== 'touch') {
  // ---- a phone that takes it for something else: the led mouse, which has to be measured
  direct(); await tell('test:may touch 0'); mark(); ({ app, w, at, state, free } = await start()); await until(async () => await state() === 'uhid-mouse direct calibrate', 'the mouse instead', 9000); assert.deepEqual(since('uhid-').map(l => l[1]), [TOUCH]); assert.deepEqual(since('uhid+').map(l => l[1]), [KB, TOUCH, BTN, MOUSE]);
  const D = { 1: 1, 3: 3, 12: 12, 32: 46, 127: 381 }, size = [1080, 2400];
  const play = (from = 0) => { let [x, y, b] = [300, 300, 0], i = 0; const ev = []; for (const l of log()) { i++; if (l[0] !== 'uhid' || l[1] !== MOUSE) continue; const [h, dx, dy, wh] = [l[2], s8(l[3]), s8(l[4]), s8(l[5])]; assert(!(dx && dy), 'diagonal'); x = Math.max(0, Math.min(size[0], x + Math.sign(dx) * (D[Math.abs(dx)] || 0))); y = Math.max(0, Math.min(size[1], y + Math.sign(dy) * (D[Math.abs(dy)] || 0))); if (i <= from) { b = h; continue; } if (h !== b) { b = h; ev.push([h ? 'down' : 'up', x / size[0], y / size[1]]); } if (wh) ev.push(['wheel', wh]); } return { x: x / size[0], y: y / size[1], ev }; };
  mark(); await w.mouse.click(...await at(.3, .3)); await wait(400); assert.equal(since('uhid', 'touch').length, 0); await w.waitForSelector('#bt h2:has-text("ปรับเทียบจุดชี้ของ Android")'); assert(await free()); await w.screenshot({ path: tmp + '/2.png' }); ok('no click goes to a place that is not certain: the window asks for the measuring');
  const measure = async () => { await w.click('#bt button:has-text("เริ่มปรับเทียบ")'); for (let i = 1; i <= 3; i++) { await w.waitForSelector(`#bt h2:has-text("${i} จาก 3")`, { timeout: 15000 }); await w.waitForSelector('#bt p:has-text("คลิกบนภาพ")', { timeout: 15000 }); const p = play(); await w.mouse.click(...await at(p.x + .001, p.y - .0005)); } await w.waitForSelector('#bt h2:has-text("ปลายลูกศรอยู่กลางจอ")', { timeout: 15000 }); };
  mark(); const from = n; await measure(); { const p = play(); assert(Math.hypot((p.x - .5) * 1080, (p.y - .5) * 2400) < 30, JSON.stringify(p)); assert.deepEqual(play(from).ev, []); } await w.click('#bt button:has-text("อยู่กลางจอ")'); await until(async () => await state() === 'uhid-mouse direct active', 'measured'); await w.click('#bt button:has-text("ซ่อน")'); await wait(300); ok('measured with three clicks, and nothing was pressed meanwhile');
  let worst = 0; const led = async () => { for (const [x, y] of [[.5, .5], [.05, .03], [.95, .03], [.05, .97], [.95, .97]]) { mark(); await w.mouse.click(...await at(x, y)); await until(() => play(n).ev.length >= 2, 'tap', 8000); const { ev } = play(n); assert.deepEqual(ev.map(e => e[0]), ['down', 'up']); worst = Math.max(worst, Math.hypot((ev[0][1] - x) * size[0], (ev[0][2] - y) * size[1])); } };
  await led(); assert(worst < 40, worst); assert(await free()); ok(`the led mouse: taps within ${worst.toFixed(0)} px of 1080x2400 in the simulation, and the mouse is free`);
  await tell('test:turn'); await until(() => w.evaluate(() => krajok.screen.w > krajok.screen.h), 'the turn'); size.reverse(); await until(async () => await state() === 'uhid-mouse direct active', 'led again'); await wait(200); worst = 0; await led(); assert(worst < 40, worst); ok(`turned: within ${worst.toFixed(0)} px, without measuring again`);
  mark(); await w.mouse.wheel(0, 240); await until(() => play(n).ev.some(e => e[0] === 'wheel'), 'wheel'); await wait(300); await w.mouse.move(...await at(.05, .05)); await wait(1500); await w.mouse.move(...await at(.95, .95)); await w.mouse.down(); await w.mouse.up(); await wait(60); mark(); await w.evaluate(() => window.dispatchEvent(new Event('blur'))); await wait(2500); assert.deepEqual(play(n).ev, []); ok('wheel; and a click that is still on its way is forgotten with the window');
  await w.click('#b-mode'); assert(await w.isVisible('#ptCal')); await w.click('#ptCal'); await w.waitForSelector('#bt h2:has-text("ปรับเทียบจุดชี้ของ Android")'); await w.click('#bt button:has-text("เริ่มปรับเทียบ")'); await wait(300); await w.waitForSelector('#bt p:has-text("คลิกบนภาพ")', { timeout: 15000 }); await w.click('#bt button:has-text("ยกเลิก")'); await until(async () => await state() === 'uhid-mouse direct active', 'as before'); await wait(300); worst = 0; await led(); assert(worst < 40, worst); ok('measuring again can be given up: the old measure stays');
  await app.close(); size.reverse(); mark(); ({ app, w, at, state, free } = await start()); await until(async () => await state() === 'uhid-mouse direct active', 'the saved measure', 9000); assert(await free()); await app.close(); ok('the measure is remembered for this phone');

  }
  assert.deepEqual(errs, []); ok('no page errors'); console.log(tmp); process.exit(0);
})().catch(async e => { console.error('FAIL', e, errs); await page?.screenshot({ path: tmp + '/fail.png' }).catch(() => {}); console.log(tmp); process.exit(1); });
