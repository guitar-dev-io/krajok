// Restarting adb against the fake one: asked first, then ended, started again, and the phones on Wi-Fi called back. One that
// hangs is found out, and nothing but adb is ended. Also: the settings open without a ring around their first tab.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokadb-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse), count = n => log().filter(l => l[0] === n).length;
let app, fake, shown = []; const quit = async c => { await app?.close().catch(() => {}); fake?.kill(); process.exit(c); };
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  // in the place of adb: `start-server` brings the fake server back
  fs.writeFileSync(tmp + '/adb', `#!/bin/sh\necho "$@" >> ${tmp}/ran\n: > ${logf}.start\nwhile [ -e ${logf}.start ]; do sleep .05; done\n`, { mode: 0o755 });
  fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const env = { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_ADB: tmp + '/adb', KRAJOK_ADB_START: '', KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') };
  app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')], env });
  const w = await app.firstWindow(), errs = shown, ev = (f, a) => w.evaluate(f, a); w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; while (!await f()) { if (Date.now() > end) throw Error('not in time: ' + what); await wait(80); } };
  const toasted = t => until(async () => (await w.textContent('#toast')).includes(t), t, 25000);

  await w.waitForFunction(() => window.krajok && document.querySelector('.dev'), null, { timeout: 15000 });
  await w.click('#openSettings'); await w.waitForSelector('#settings[open]');
  assert(await ev(() => !document.activeElement.matches('[role=tab]')), 'no tab has the focus');
  assert(await ev(() => getComputedStyle(document.getElementById('settings')).outlineStyle === 'none'));
  await w.focus('#tab-general'); assert(await ev(() => { const t = document.getElementById('tab-general').getBoundingClientRect(), b = document.getElementById('tabs').getBoundingClientRect(); return t.top - b.top >= 4 && t.left - b.left >= 4; }), 'room for its ring');
  await w.screenshot({ path: tmp + '/settings.png' }); await w.keyboard.press('ArrowDown'); assert.equal(await ev(() => document.activeElement.id), 'tab-connect'); await w.click('#settings menu .main');
  ok('the settings open without a ring around the first tab, and a ring is not cut off');

  await tell('test:authorize'); await tell('test:phone:192.168.1.77:5555|SER2'); await until(async () => await w.locator('.dev .go').count() >= 2, 'both phones');
  await w.click('#openDiag'); await w.waitForSelector('#diagRows .app'); await w.click('#diagAdb'); await w.waitForSelector('#adbAsk[open]'); await w.screenshot({ path: tmp + '/ask.png' });
  await w.click('#adbAsk .quiet'); await wait(500); assert.equal(count('kill'), 0); ok('it asks first; cancelled, nothing is ended');
  await w.click('#diagAdb'); await w.click('#adbAsk .main'); await toasted('พบ Android 2 เครื่อง');
  assert.equal(count('kill'), 1); assert.equal(count('started'), 1); assert(log().some(l => l[0] === 'connect' && l[1] === '192.168.1.77:5555'));
  assert.equal(fs.readFileSync(tmp + '/ran', 'utf8'), `-P ${port} start-server\n`);
  await until(async () => /SER1/.test(await w.textContent('#diagRows')), 'checked again'); await w.screenshot({ path: tmp + '/diag.png' }); await w.click('#diag menu .main');
  ok('ended, started again, and the phone on Wi-Fi called back');

  // it is there and says nothing. What holds the port here is not adb by its name, so it must not be ended
  await tell('test:hang'); await w.waitForSelector('#help:has-text("adb ไม่ตอบ")', { timeout: 40000 }); await w.screenshot({ path: tmp + '/hung.png' });
  assert.equal(count('kill'), 1, 'not ended by itself'); ok('one that hangs is told on the home page, and left alone');
  await w.click('#help .main'); await w.click('#adbAsk .main'); await toasted('ถูกโปรแกรมอื่นใช้อยู่'); assert.equal(fake.exitCode, null); assert.equal(fake.signalCode, null);
  ok('another program at that port is not ended');
  await tell('test:unhang'); await until(() => w.isHidden('#help'), 'the notice goes', 40000); await until(async () => await w.locator('.dev .go').count() >= 1, 'the phone again'); ok('answers again: the notice goes by itself');
  assert.deepEqual(errs, []); await quit(0);
})().catch(e => { console.error('FAIL', e, shown); quit(1); });
