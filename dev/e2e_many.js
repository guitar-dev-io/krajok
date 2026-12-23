// Several phones at once, a window each: the fake iPhone with its live picture and Bluetooth, and the fake Android phone.
const { _electron } = require('./driver');
const { spawn, execSync } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokmany-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const CORE = path.join(__dirname, '../core/target/fake/release/krajok-core'); // built with: cargo build --release --features fake-bt --target-dir target/fake
const cores = () => execSync(`pgrep -f ${JSON.stringify(CORE)} || true`).toString().split('\n').filter(Boolean).length; // ours, not those of a Kajok in use
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const start = (f, l) => { const p = spawn('python3', [__dirname + '/' + f, l], { stdio: ['ignore', 'pipe', 'inherit'] }); return new Promise(r => p.stdout.once('data', d => r([p, String(d).trim()]))); };
  const [ios, iport] = await start('fake_ios16.py', tmp + '/ios.log'), [adb, aport] = await start('fake_adb.py', tmp + '/adb.log'), before = cores();
  await new Promise(r => { const s = net.connect(+aport, '127.0.0.1', () => s.write('000etest:authorize')); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:' + iport, ANDROID_ADB_SERVER_PORT: aport, KRAJOK_BT_LOG: tmp + '/bt.log', KRAJOK_CORE: CORE } });
  const errs = [], watch = w => { w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (process.env.V) console.log(m.text()); if (m.type() === 'error') errs.push(m.text()); }); return w; };
  const a = watch(await app.firstWindow()), go = (w, n) => w.click(`.dev:has-text("${n}") .go`), fps = async w => { let f = 0; for (let i = 0; i < 6 && f < 51; i++) { f = Math.max(f, +await w.textContent('#fps b')); await wait(700); } return f; } /* the best of a few: the machine is busy */, title = async w => app.evaluate((_, t) => t, await (await app.browserWindow(w)).evaluate(b => b.getTitle()));
  await a.waitForSelector('.dev:has-text("Xiaomi")', { timeout: 9000 }); await go(a, 'iPhone 8'); await a.waitForSelector('body.live', { timeout: 20000 }); await wait(2500);
  assert.deepEqual(await a.evaluate(() => [krajok.screen.codec, krajok.screen.w, krajok.live.caps.live, krajok.live.mode]), [1, 750, true, 'live']); { const f = await fps(a); assert(f > 50, f + ' FPS'); } assert(await a.isHidden('#b-air')); assert((await title(a)).includes('iPhone 8')); ok('iPhone live over the cable, ' + await fps(a) + ' FPS');
  await a.click('#b-menu'); await a.click('#b-bt'); await a.waitForSelector('#bt h2:has-text("วงกลมจุดชี้")', { timeout: 9000 }); await a.click('#bt button:has-text("อยู่กลางจอ")'); await wait(300); await a.click('#bt button:has-text("ซ่อน")');
  const opened = app.waitForEvent('window'); await a.click('#b-menu'); await a.click('#b-more'); const b = watch(await opened); await b.waitForSelector('.dev:has-text("iPhone 8")', { timeout: 9000 });
  assert.equal(await b.textContent('.dev:has-text("iPhone 8") .go'), 'ไปที่หน้าต่าง'); ok('the second window knows that the first has the iPhone');
  await go(b, 'Xiaomi'); await b.waitForSelector('body.live', { timeout: 20000 }); await wait(2500); const f = [await fps(a), await fps(b)]; assert(Math.min(...f) > 40, f); ok(`both at once: ${f.join(' and ')} FPS`);
  // a glass window has no title of the system: its strip says which phone it is
  for (const [w, n] of [[a, 'iPhone 8'], [b, 'Xiaomi']]) if (await w.evaluate(() => document.documentElement.classList.contains('inset') || document.body.classList.contains('inset') || !!document.querySelector('.inset'))) assert((await w.innerText('#drag')).includes(n), n); else assert.equal(process.platform === 'darwin', false, 'a Mac window has the strip');
  await b.screenshot({ path: tmp + '/title.png' }); ok('the name of its phone at the top of each window');
  assert.equal(cores() - before, 2); const at = async (w, x, y) => { const r = await w.locator('#screen').boundingBox(); return [r.x + x * r.width, r.y + y * r.height]; };
  await b.mouse.click(...await at(b, .5, .5)); await a.mouse.click(...await at(a, .5, .5)); await wait(500); const bt = fs.readFileSync(tmp + '/bt.log', 'utf8');
  assert(fs.readFileSync(tmp + '/adb.log', 'utf8').split('\n').filter(l => l.startsWith('["touch"')).length === 2); assert(/ 2 \[1,/.test(bt)); ok('each window controls its own phone');
  const box = async w => (await app.browserWindow(w)).evaluate(b => b.getBounds()); assert.equal(await a.evaluate(() => host.tile()), 2); await wait(700); const [p, q] = [await box(a), await box(b)];
  assert(p.x + p.width <= q.x + 2 || p.y + p.height <= q.y + 2, JSON.stringify([p, q])); await b.mouse.click(...await at(b, .25, .5)); await wait(400); { const t = JSON.parse(fs.readFileSync(tmp + '/adb.log', 'utf8').split('\n').filter(l => l.startsWith('["touch"')).at(-1)); assert(t.some(v => Math.abs(v - 216) < 6), t); } ok('side by side, and taps still land');
  await a.click('#b-view'); await a.fill('#vVolume', '0.5'); await wait(200); await a.click('#view menu .main'); await a.click('#b-menu'); await a.click('#b-sound'); await wait(300); { const v = fs.readFileSync(tmp + '/bt.log', 'utf8').split('\n').filter(l => l.startsWith('volume')); assert.equal(v.at(-1), 'volume 0', v); assert(v.includes('volume 0.5'), v); } ok('volume and mute of the iPhone');
  await a.evaluate(() => host.set('borderless', true));
  const third = app.waitForEvent('window'); await a.click('#b-menu'); await a.click('#b-more'); const c = watch(await third); await c.waitForSelector('.dev'); // Bluetooth moves only when asked to
  await c.evaluate(() => host.bluetooth(true, true)).then(r => assert.equal(r, false)); assert.equal(await a.getAttribute('#b-bt', 'aria-pressed'), 'true');
  await c.evaluate(() => host.bluetooth(true)).then(r => assert.equal(r, true)); await wait(300); assert.equal(await a.getAttribute('#b-bt', 'aria-pressed'), 'false'); assert((await a.textContent('#toast')).includes('อีกหน้าต่าง')); ok('Bluetooth belongs to one window at a time');
  assert(await c.isVisible('#edge button[aria-label="ปิดหน้าต่าง"]')); assert(!await a.evaluate(() => document.body.classList.contains('bare'))); { const [n, m] = await (await app.browserWindow(c)).evaluate(w => [w.getBounds(), w.getContentBounds()]); assert.deepEqual(n, m); } const gone = c.waitForEvent('close'); await c.click('#edge button[aria-label="ปิดหน้าต่าง"]'); await gone; ok('a window without a frame has its own buttons');
  await b.close(); await wait(3000); assert.equal(cores() - before, 1); { const f = await fps(a); assert(f > 40, f + ' FPS after closing'); } assert.equal(await a.evaluate(() => !!krajok.live), true); ok('closing a window leaves the other phone alone');
  assert.deepEqual(errs, []); ok('no page errors'); await app.close(); ios.kill(); adb.kill(); console.log(tmp); process.exit(0);
})().catch(e => { console.error('FAIL', e); console.log(tmp); process.exit(1); });
