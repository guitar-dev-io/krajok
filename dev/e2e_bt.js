// Bluetooth control against the fake iOS 16 phone. The core is built with `fake-bt`; this script plays the phone's
// pointer: it takes absolute positions or not, and moves by the curve that iPhone Use measured on an iPhone 7.
const { _electron } = require('playwright-core');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokbt-'), blog = tmp + '/bt.log', wait = ms => new Promise(r => setTimeout(r, ms));
const ok = t => console.log('ok  ' + t), W = 750, H = 1334;
const D = { 1: .667, 3: 2.667, 12: 18.667, 32: 110, 127: 900 };
const lines = () => fs.readFileSync(blog, 'utf8').split('\n').slice(0, -1).filter(l => /^\d/.test(l)).map(l => { const [t, r, ...d] = l.split(' '); return { t: +t, r: +r, d: JSON.parse(d.join(' ')) }; });
const s8 = v => (v > 127 ? v - 256 : v), clampTo = (v, m) => Math.max(0, Math.min(m, v));
function play(abs, from = 0) { // -> pointer in px and what happened with the button and the wheel
  let x = 300, y = 300, b = 0; const ev = [];
  lines().forEach((l, i) => {
    if (l.r === 2 && abs) { x = (l.d[1] | l.d[2] << 8) / 32767 * W; y = (l.d[3] | l.d[4] << 8) / 32767 * H; }
    if (l.r === 3) {
      const [dx, dy, w] = l.d.slice(1).map(s8); assert(!(dx && dy), 'diagonal');
      x = clampTo(x + Math.sign(dx) * (D[Math.abs(dx)] || 0), W); y = clampTo(y + Math.sign(dy) * (D[Math.abs(dy)] || 0), H);
      if (w && i >= from) ev.push(['wheel', w]);
    }
    if ((l.r === 3 || (l.r === 2 && abs)) && l.d[0] !== b) { b = l.d[0]; if (i >= from) ev.push([b ? 'down' : 'up', x, y, l.t]); }
    if (l.r === 1 && i >= from) ev.push(['key', ...l.d]); if (l.r === 4 && i >= from) ev.push(['consumer', l.d[0] | l.d[1] << 8]);
  });
  return { x, y, b, ev, n: lines().length };
}
const near = (p, x, y, tol) => assert(Math.hypot(p[0] - x, p[1] - y) < tol, `${p} is not ${x},${y}`);
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const fake = spawn('python3', [__dirname + '/fake_ios16.py', tmp + '/ios.log'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:' + port, KRAJOK_BT_LOG: blog, KRAJOK_USB: 'no', KRAJOK_CORE: path.join(__dirname, '../core/target/fake/release/krajok-core') } });
  const w = await app.firstWindow(), errs = [];
  w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const btn = t => w.click(`#bt button:has-text("${t}")`), title = t => w.waitForSelector(`#bt h2:has-text("${t}")`, { timeout: 15000 });
  const box = () => w.locator('#screen').boundingBox();
  const at = async (x, y) => { const b = await box(); return [b.x + x * b.width, b.y + y * b.height]; };
  await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);
  assert((await w.textContent('#toast')).includes('Bluetooth')); await w.click('#toast button');
  await title('จับคู่ iPhone'); await w.screenshot({ path: tmp + '/1.png' });
  await title('วงกลมจุดชี้อยู่กลางจอ'); await w.screenshot({ path: tmp + '/2.png' });
  let p = play(true); near([p.x, p.y], W / 2, H / 2, 8); assert.equal(p.ev.length, 0); ok('pairing panel; the test only moves, and never presses');
  await w.mouse.click(...await at(.3, .3)); await wait(300); assert.equal(play(true).ev.length, 0); await title('วงกลมจุดชี้อยู่กลางจอ'); ok('no input before the pointer is confirmed');
  await btn('อยู่กลางจอ'); await wait(300);
  let n = play(true).n; await w.mouse.click(...await at(.25, .8)); await wait(500);
  p = play(true, n); assert.deepEqual(p.ev.map(e => e[0]), ['down', 'up']); near(p.ev[0].slice(1), .25 * W, .8 * H, 6); assert(p.ev[1][3] - p.ev[0][3] >= 80); ok('absolute: a click is a tap in its place, held ' + (p.ev[1][3] - p.ev[0][3]) + ' ms');
  n = play(true).n; await w.mouse.move(...await at(.5, .8)); await w.mouse.down(); for (let i = 1; i <= 10; i++) { await w.mouse.move(...await at(.5, .8 - i * .05)); await wait(16); } await w.mouse.up(); await wait(500);
  p = play(true, n); assert.deepEqual(p.ev.map(e => e[0]), ['down', 'up']); near(p.ev[0].slice(1), .5 * W, .8 * H, 6); near(p.ev[1].slice(1), .5 * W, .3 * H, 6); ok('a drag is a swipe');
  n = play(true).n; await w.mouse.wheel(0, 240); await wait(500); p = play(true, n); assert(p.ev.length === 10 && p.ev.every(e => e[0] === 'wheel' && e[1] === -1)); ok('wheel');
  n = play(true).n; await w.keyboard.press('Shift+a'); await wait(250); p = play(true, n); assert.deepEqual(p.ev.filter(e => e[0] === 'key').map(e => e.slice(1, 5)), [[2, 0, 0, 0], [2, 0, 4, 0], [2, 0, 0, 0], [0, 0, 0, 0]]); ok('live keys');
  n = play(true).n; await w.click('#b-type'); await w.fill('#typeText', 'Hi!'); await w.click('#typing button.main'); await wait(500); p = play(true, n); assert.deepEqual(p.ev.filter(e => e[3]).map(e => [e[1], e[3]]), [[2, 11], [0, 12], [2, 0x1e]]); ok('text');
  await w.click('#b-type'); await w.fill('#typeText', 'สวัสดี'); await w.click('#typing button.main'); await wait(300); assert((await w.textContent('#toast')).includes('เฉพาะตัวอักษรอังกฤษ')); ok('Thai text is refused with the way to type it');
  n = play(true).n; await w.click('#b-home'); await wait(300); assert.deepEqual(play(true, n).ev, [['consumer', 0x223], ['consumer', 0]]); ok('Home');
  await w.click('#b-menu'); await w.click('#b-game'); await wait(100); assert((await w.textContent('#toast')).includes('Unsupported Feature')); ok('several fingers stay unsupported');

  // the same phone, now one that ignores absolute positions
  await w.click('#b-menu'); await w.click('#b-bt'); await title('ควบคุมผ่าน Bluetooth อยู่'); await w.screenshot({ path: tmp + '/3.png' }); await btn('ปรับจุดชี้ใหม่'); await title('วงกลมจุดชี้อยู่กลางจอ'); await btn('ไม่อยู่กลางจอ');
  for (let i = 1; i <= 3; i++) {
    await w.waitForSelector('#bt p:has-text("คลิกบนภาพ")', { timeout: 20000 }); assert((await w.textContent('#bt h2')).includes(`${i} จาก 3`));
    p = play(false); if (i === 1) await w.screenshot({ path: tmp + '/4.png' });
    await w.mouse.click(...await at(p.x / W + .002, p.y / H - .001)); await wait(100);
  }
  await title('วงกลมจุดชี้อยู่กลางจอ'); p = play(false); near([p.x, p.y], W / 2, H / 2, 16); await btn('อยู่กลางจอ'); await wait(200); ok('calibration in three clicks; the middle is off by ' + Math.hypot(p.x - W / 2, p.y - H / 2).toFixed(1) + ' px');
  let worst = 0, slow = 0;
  for (const [x, y] of [[.1, .1], [.9, .93], [.5, .5], [.12, .9], [.88, .12], [.3, .6]]) {
    n = play(false).n; const t0 = Date.now(); await w.mouse.click(...await at(x, y)); while (play(false, n).ev.length < 2) { await wait(10); assert(Date.now() - t0 < 4000, 'no tap'); }
    p = play(false, n); assert.deepEqual(p.ev.map(e => e[0]), ['down', 'up']); worst = Math.max(worst, Math.hypot(p.ev[0][1] - x * W, p.ev[0][2] - y * H)); slow = Math.max(slow, Date.now() - t0);
  }
  assert(worst < 30, worst); ok(`measured curve: taps land within ${worst.toFixed(1)} px of 750x1334, the slowest after ${slow} ms`);
  n = play(false).n; await w.mouse.move(...await at(.5, .8)); await wait(900); await w.mouse.down(); await wait(250); for (let i = 1; i <= 10; i++) { await w.mouse.move(...await at(.5, .8 - i * .05)); await wait(30); } await w.mouse.up(); await wait(1200);
  p = play(false, n); assert.deepEqual(p.ev.map(e => e[0]), ['down', 'up']); near(p.ev[0].slice(1), .5 * W, .8 * H, 30); near(p.ev[1].slice(1), .5 * W, .3 * H, 30); ok('a drag with the measured curve');
  await w.click('#b-out'); await wait(700); assert(fs.readFileSync(blog, 'utf8').trim().endsWith('stop')); await w.waitForSelector('.dev .go'); await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 });
  await w.waitForFunction(() => document.getElementById('b-bt').getAttribute('aria-pressed') === 'true', null, { timeout: 8000 });
  assert(fs.readFileSync(blog, 'utf8').includes('start FAKE-PHONE')); assert(await w.isHidden('#bt')); ok('Bluetooth ends with the session, and comes back by itself with the saved phone and curve');
  assert.deepEqual(errs, []); ok('no page errors'); await app.close(); fake.kill(); console.log(tmp); process.exit(0);
})().catch(e => { console.error('FAIL', e); console.log(tmp); process.exit(1); });
