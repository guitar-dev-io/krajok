// What the picture does and why, ports by adb, and `krajok-core ctl`, with the fake Android.
const kajok = require('./driver');
const { spawn, spawnSync, execFile } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajoktools-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const core = process.env.KRAJOK_CORE || path.join(__dirname, '../core/target/release/krajok-core');
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse), ports = () => log().filter(l => /forward/.test(l[0]));
const saved = () => JSON.parse(fs.readFileSync(tmp + '/settings.json'));
(async () => {
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: 'th' }));
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const env = { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: core };
  const app = await kajok.launch({ env });
  const w = await app.firstWindow(), errs = []; w.setDefaultTimeout(12000); w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const click = id => w.evaluate(i => document.getElementById(i).click(), id), text = id => w.textContent('#' + id);
  const ctl = (...a) => new Promise(r => execFile(core, ['ctl', ...a], { env, encoding: 'buffer' }, (e, out, err) => r({ code: e ? e.code : 0, out, text: String(out).trim(), err: String(err).trim() })));
  const open = async () => { await w.waitForSelector('.dev:has-text("Xiaomi จำลอง") .go:not([disabled])', { timeout: 9000 }); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); };
  try {
    await tell('test:authorize'); await open(); await wait(2500);

    // ---- the picture ----
    await click('fps'); await w.waitForSelector('#stats[open]'); await w.waitForFunction(() => document.querySelectorAll('#stRows tr').length >= 6);
    assert(['ภาพลื่นปกติ', 'คอมพิวเตอร์แสดงภาพไม่ทัน'].includes(await text('stTitle')), await text('stTitle')); // a slow computer may run this test
    assert((await text('stEvents')).includes('เชื่อมต่อแล้ว')); await w.screenshot({ path: tmp + '/stats.png' });
    await w.evaluate(() => { const lag = window.slow = setInterval(() => krajok.netEvent({ fps: 20, kbps: 900, lag: 850 }), 40); });
    await w.waitForFunction(() => /สาย|เครือข่าย/.test(document.getElementById('stTitle').textContent), null, { timeout: 9000 }); assert(await w.isVisible('#fpsWhy')); await w.screenshot({ path: tmp + '/slow.png' });
    await click('stCopy'); await wait(300); const t = await w.evaluate(() => host.paste());
    assert(/^Kajok: /.test(t) && /\tway$/m.test(t) && /connected/.test(t), t); assert(!/SER1|จำลอง/.test(t), 'no name and no serial number in the log');
    await w.evaluate(() => { clearInterval(window.slow); document.getElementById('stats').close(); }); await w.waitForFunction(() => !/เน็ต|สาย/.test(document.getElementById('fpsWhy').textContent), null, { timeout: 9000 }); ok('the statistics name a slow way, and the log names no phone');

    // ---- ports ----
    await click('b-ports'); await w.waitForFunction(() => /ยังไม่มี/.test(document.getElementById('ptRows').textContent)); assert(!log().some(l => /forward/.test(l[0])));
    await w.fill('#ptPc', '8081'); await w.press('#ptPc', 'Enter'); await w.waitForFunction(() => /มือถือ 8081 → คอมพิวเตอร์ 8081.*จำไว้/.test(document.getElementById('ptRows').textContent));
    assert.deepEqual(ports().at(-1), ['reverse forward', '(reverse)', 'tcp:8081;tcp:8081']);
    await w.selectOption('#ptKind', 'forward'); await w.fill('#ptPc', '9000'); await w.fill('#ptPhone', '80'); await w.click('#ptAdd'); await w.waitForFunction(() => /คอมพิวเตอร์ 9000 → มือถือ 80/.test(document.getElementById('ptRows').textContent));
    assert.deepEqual(ports().at(-1), ['forward', 'SER1', 'norebind:tcp:9000;tcp:80']); await w.screenshot({ path: tmp + '/ports.png' });
    const kept = Object.values(saved().ports)[0]; assert.deepEqual(kept, [{ reverse: true, pc: 8081, phone: 8081 }, { reverse: false, pc: 9000, phone: 80 }]);
    for (const [a, b, why] of [['9000', '81', /9000 ถูกส่งต่อไปที่ 80/], ['7777', '1', /7777 ในคอมพิวเตอร์ถูกโปรแกรมอื่น/], ['70000', '1', /1 ถึง 65535/], ['x', '', /1 ถึง 65535/]]) {
      await w.fill('#ptPc', a); await w.fill('#ptPhone', b); await w.click('#ptAdd'); await w.waitForFunction(s => new RegExp(s).test(document.getElementById('ptSays').textContent), why.source);
    }
    assert.equal(Object.values(saved().ports)[0].length, 2, 'what failed is not kept'); ok('ports both ways, kept for the phone; one that is in use is left alone');
    await tell('host-serial:SER1:killforward:tcp:9000'); await tell('host-serial:SER1:forward:tcp:5000;tcp:5001'); await w.evaluate(() => document.getElementById('ports').close());
    await click('b-out'); await w.waitForSelector('body.home'); const n = ports().length; await open(); await wait(1500);
    assert.deepEqual(ports().slice(n).map(l => l[2]).sort(), ['norebind:tcp:9000;tcp:80', 'tcp:8081;tcp:8081']); ok('made again when the phone connects');
    await click('b-ports'); await w.waitForFunction(() => /คอมพิวเตอร์ 5000 → มือถือ 5001.*โปรแกรมอื่น/.test(document.getElementById('ptRows').textContent));
    await w.click('#ptRows .app:has-text("9000") button'); await w.waitForFunction(() => !/9000/.test(document.getElementById('ptRows').textContent)); assert.deepEqual(ports().at(-1), ['killforward', 'SER1', 'tcp:9000']);
    await w.click('#ptRows .app:has-text("8081") button'); await w.waitForFunction(() => !/8081/.test(document.getElementById('ptRows').textContent)); assert.deepEqual(saved().ports, {}); await w.evaluate(() => document.getElementById('ports').close()); ok('taken away, and forgotten');

    // ---- ctl ----
    assert.equal(spawnSync(core, ['ctl', 'help']).status, 0); assert.equal((await ctl('shell', 'ls')).code, 2); assert.equal((await ctl('tap', '1')).code, 2);
    let r = await ctl('devices'); assert.equal(r.code, 1); assert(/Settings/.test(r.err), r.err); ok('nothing by a script before the user allows it');
    await click('b-gear'); await w.click('#tab-ai'); await w.check('#sAi'); assert(/ctl/.test(await text('ctlCmd'))); await w.locator('#ctlCopy').scrollIntoViewIfNeeded(); await w.screenshot({ path: tmp + '/ctl.png' }); await w.evaluate(() => document.getElementById('settings').close()); await wait(300);
    r = await ctl('devices'); assert.equal(r.code, 0, r.err); const row = r.text.split('\n').find(l => l.includes('Xiaomi')).split('\t'); assert.equal(row.length, 4); assert.equal(row[3], 'open');
    assert.equal(JSON.parse((await ctl('--json', 'devices')).text).find(d => d.id === row[0]).open, true);
    r = await ctl('screenshot', tmp + '/shot.jpg'); assert.equal(r.code, 0, r.err); const jpeg = fs.readFileSync(tmp + '/shot.jpg'); assert.equal(jpeg.subarray(0, 3).toString('hex'), 'ffd8ff'); const [W, H] = r.text.split(' ').at(-1).split('x').map(Number); assert(W > 100 && H > 100);
    assert.equal((await ctl('screenshot', '-')).out.subarray(0, 3).toString('hex'), 'ffd8ff');
    const before = log().length; assert.equal((await ctl('--phone', row[0], 'tap', String(W / 2), String(H / 2))).code, 0); await wait(200); assert.deepEqual(log().slice(before).filter(l => l[0] === 'touch').map(l => l[1]), [0, 1]);
    r = await ctl('tap', '99999', '1'); assert.equal(r.code, 1); assert(/outside/.test(r.err));
    r = await ctl('--phone', 'nobody', 'press', 'home'); assert.equal(r.code, 1); ok('devices, screenshot and tap from a script; what cannot be done says so');
    assert.deepEqual(errs, []); ok('no errors on the page');
  } finally { console.log('    ' + tmp); await app.close(); fake.kill(); }
})().then(() => process.exit(0), e => { console.error('FAIL', e); process.exit(1); });
