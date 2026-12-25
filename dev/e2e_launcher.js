// App Mode's launcher against the fake Android phone: favourites in the list of apps and on the home screen,
// and an app opened from the command line, as a shortcut on the desktop would.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajoklaunch-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const LINE = 'jp.naver.line.android', SET = 'com.android.settings';
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const env = { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') };
  const launch = extra => _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app'), ...extra], env });
  const errs = [], watch = w => { w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); return w; };
  let app = await launch([]);
  const a = watch(await app.firstWindow());
  await tell('test:authorize'); await a.waitForSelector('.dev:has-text("Xiaomi จำลอง") .go:not([disabled])', { timeout: 9000 });
  assert.equal(await a.locator('.dev .chips').count(), 0); ok('nothing opened yet: no launcher on the home screen');
  await a.click('.dev .go'); await a.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);

  await a.click('#b-list'); await a.waitForSelector('#appRows .tile');
  assert.equal(await a.locator('#appRows .tile .fav').count(), 0);
  await a.click('#appRows .tile:has-text("LINE")'); await a.click('#appOne .star'); await a.waitForSelector('#appRows .tile:has-text("LINE") .fav');
  ok('a star in the list of apps: LINE is a favourite, at the top of the list');

  let opened = app.waitForEvent('window');
  await a.click('#appOne .window'); let b = watch(await opened); await b.waitForSelector('body.live', { timeout: 20000 });
  assert.equal(await b.evaluate(() => krajok.live.app), LINE); assert(!await a.evaluate(() => document.getElementById('apps').open));
  await b.close(); await wait(800);
  await a.click('#b-list'); await a.waitForSelector('#appRows .tile');
  opened = app.waitForEvent('window'); await a.click('#appRows .tile:has-text("Settings")'); await a.click('#appOne .window'); b = watch(await opened); await b.waitForSelector('body.live', { timeout: 20000 });
  assert.equal(await b.evaluate(() => krajok.live.app), SET, 'the window of Settings');
  await b.close(); await wait(800);
  await a.click('#b-list'); await a.waitForSelector('#appRows .tile:has-text("Settings")', { timeout: 5000 });
  assert.deepEqual(await a.locator('#appRows .tile span').allTextContents(), ['LINE', 'Settings']); await a.keyboard.press('Escape');
  ok('opened from the launcher; the favourite is first in the list');

  await a.click('#b-out'); await a.waitForSelector('body.home'); await a.waitForSelector('.dev .chips');
  assert.deepEqual(await a.locator('.dev .chip').allTextContents(), ['★ LINE'], 'what was opened and not starred is not shown');
  // on the cable and on Wi-Fi at once: all that can be under a phone, one below the other
  await tell('test:phone:192.168.1.77:5555|SER1'); await a.waitForSelector('.dev:has(.via):has(label):has(.chips)', { timeout: 9000 });
  const parts = await a.$$eval('.dev:has(.chips) > *', l => l.map(e => { const r = e.getBoundingClientRect(); return [e.className || e.tagName, r.top, r.bottom]; }));
  assert.equal(parts.length, 6); for (let i = 1; i < parts.length; i++) assert(parts[i][1] >= parts[i - 1][2] - 1, 'one over the other: ' + JSON.stringify(parts.slice(i - 1, i + 1)));
  await a.screenshot({ path: tmp + '/home.png' }); ok('the favourites are below what else is under a phone');
  opened = app.waitForEvent('window'); await a.click('.dev .chip:has-text("LINE")'); b = watch(await opened); await b.waitForSelector('body.live', { timeout: 20000 });
  assert.equal(await b.evaluate(() => krajok.live.app), LINE); assert(await a.evaluate(() => document.body.classList.contains('home')));
  const s = log().filter(l => l[0] === 'server').at(-1); assert(s[2], 'on a display of its own');
  ok('from the home screen: LINE in a window of its own, and the phone\'s whole screen is not opened');
  assert.deepEqual(errs, []); await app.close(); await wait(800);

  // a shortcut on the desktop: kajok --start-app=<package> -s <serial>
  app = await launch(['--start-app=' + SET, '-s', 'SER1']);
  const c = watch(await app.firstWindow()); await c.waitForSelector('body.live', { timeout: 20000 });
  assert.equal(await c.evaluate(() => krajok.live.app), SET); assert.equal(app.windows().length, 1);
  assert(log().some(l => l[0] === 'start@' && l[2] === SET));
  ok('--start-app with -s: the app opens in its own window, the only one');
  await app.close(); await wait(800);
  // without -s, and never opened before: on the phone that is here
  const NEW = 'com.example.first', NEXT = 'com.example.second';
  app = await launch(['--start-app=' + NEW]); const d = watch(await app.firstWindow()); await d.waitForSelector('body.live', { timeout: 20000 });
  assert.equal(await d.evaluate(() => krajok.live.app), NEW); assert(log().some(l => l[0] === 'start@' && l[2] === NEW)); await app.close(); await wait(800); ok('--start-app alone: on the one phone that is here');
  // with two of them, on the one that is chosen
  await tell('test:phone:SER2|SER2'); app = await launch(['--start-app', NEXT]); const e = watch(await app.firstWindow()); await e.waitForSelector('#toast:has-text("มี Android หลายเครื่อง")', { timeout: 15000 });
  assert(!log().some(l => l[0] === 'start@' && l[2] === NEXT)); await e.locator('.dev .go').first().click(); await e.waitForSelector('body.live', { timeout: 20000 }); assert.equal(await e.evaluate(() => krajok.live.app), NEXT); await app.close(); await wait(500); ok('with two phones it asks, and opens on the one that is chosen');
  app = await launch(['--start-app=?line']); await watch(await app.firstWindow()).waitForSelector('#toast:has-text("ชื่อแพ็กเกจ")', { timeout: 9000 }); ok('a name instead of a package is refused, in words');
  await app.close();
  assert.deepEqual(errs, []); ok('no errors in the windows');
  fake.kill(); console.log(tmp);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
