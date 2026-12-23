// Several Android phones controlled at once (group.js): a window each, against the fake phones.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokgroup-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l));
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] }); process.on('exit', () => fake.kill());
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(Buffer.byteLength(q).toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  await tell('test:authorize'); for (const n of ['SER5', 'SER6']) await tell(`test:phone:${n}|${n}`);
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const errs = [], until = async (f, what, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(120)) if (await f()) return; throw new Error('not in time: ' + what); };
  const w = [await app.firstWindow()], open = async (p, s) => { p.on('pageerror', e => errs.push(e.message)); await p.waitForSelector('.dev .go', { timeout: 9000 }); await p.evaluate(s => krajok.connect({ udid: 'adb:' + s }, s), s); await p.waitForSelector('body.live', { timeout: 20000 }); await until(() => p.evaluate(() => krajok.screen.first), 'a picture on ' + s); };
  try {
    await open(w[0], 'SER1');
    for (const s of ['SER5', 'SER6']) { const n = app.waitForEvent('window'); await w[0].evaluate(() => host.newWindow()); const p = await n; w.push(p); await open(p, s); }
    const [a, b, c] = w, menu = async (p, id) => { if (await p.evaluate(i => document.getElementById('moreMenu').contains(document.getElementById(i)), 'b-' + id)) await p.click('#b-menu'); await p.click('#b-' + id); }, pill = p => p.evaluate(() => (document.getElementById('group').hidden ? '' : document.getElementById('groupSays').textContent));
    // the server's id -> its phone
    const who = Object.fromEntries(log().filter(l => l[0] === 'via').map(l => [l[1], l[2]])), taps = from => { const n = {}; for (const l of log().slice(from)) if (l[0] === 'touch@' && l[2] === 0) n[who[l[1]]] = (n[who[l[1]]] || 0) + 1; return n; };
    const tap = async (p, x, y) => { const r = await p.locator('#screen').boundingBox(); await p.mouse.click(r.x + x * r.width, r.y + y * r.height); await wait(500); };

    let n = log().length; await tap(a, .5, .5); assert.deepEqual(taps(n), { SER1: 1 }); ok('off until asked for: a tap goes to its own phone');
    for (const p of w) assert(await p.evaluate(() => document.getElementById('bar').contains(document.getElementById('b-group'))), 'in the bar'); ok('with several phones open, the button is in the bar');
    await menu(a, 'group'); await until(async () => (await pill(a)).includes('อีก 2 เครื่อง'), 'two follow'); assert((await pill(b)).startsWith('ทำตาม') && (await pill(c)).startsWith('ทำตาม'));
    n = log().length; await tap(a, .25, .5); assert.deepEqual(taps(n), { SER1: 1, SER5: 1, SER6: 1 });
    { const at = log().slice(n).filter(l => l[0] === 'touch' && l[1] === 0).map(l => l.slice(3, 5).join()); assert.equal(at.length, 3); assert.equal(new Set(at).size, 1, at); } ok('one tap reaches three phones, at the same place');
    n = log().length; await tap(b, .5, .5); assert.deepEqual(taps(n), { SER5: 1 }); ok('a tap in a window that follows stays there');
    const count = (k, from) => log().slice(from).filter(l => l[0] === k).length;
    n = log().length; await a.click('#b-home'); await until(() => count('key', n) >= 6, 'Home on all three, down and up'); await wait(300); assert.equal(count('key', n), 6); n = log().length; await a.click('#b-lock'); await wait(500); { const k = count('key', n); assert(k > 0 && k < 3, 'lock ' + k); } ok('Home goes to all, the lock button only to its own');
    n = log().length; await a.evaluate(() => { document.getElementById('screen').focus(); for (const t of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(t, { code: 'KeyA', key: 'a', bubbles: true })); }); await until(() => count('key', n) >= 6, 'the key on all three'); await wait(300); assert.equal(count('key', n) % 3, 0); assert(count('key', n) >= 6); ok('keys go to all, down and up');
    await menu(b, 'still'); await until(async () => (await pill(a)).includes('อีก 1 เครื่อง'), 'one left'); n = log().length; await tap(a, .5, .5); assert.deepEqual(taps(n), { SER1: 1, SER6: 1 }); await menu(b, 'still'); await until(async () => (await pill(a)).includes('อีก 2 เครื่อง'), 'back'); ok('one that is set to view only stays out, and comes back');
    // held on all of them when the leader goes: every finger is lifted
    n = log().length; await a.evaluate(() => krajok.input.touch([[0, .5, .5, true]])); await wait(300); await a.evaluate(() => krajok.input.release()); await wait(400); { const t = log().slice(n).filter(l => l[0] === 'touch@'); assert.equal(t.filter(l => l[2] === 1).length, 3, JSON.stringify(t)); }
    n = log().length; await a.evaluate(() => krajok.input.touch([[0, .5, .5, true]])); await wait(300); await a.click('#groupOff'); await until(async () => { const l = [await pill(a), await pill(b), await pill(c)]; if (process.env.V) console.log(l); return !l.join(''); }, 'nobody follows'); await wait(300); { const t = log().slice(n).filter(l => l[0] === 'touch@'); assert.equal(t.filter(l => l[2] === 1).length, 3, JSON.stringify(t)); } ok('turned off with a finger down: it is lifted on every phone');
    n = log().length; await tap(a, .5, .5); assert.deepEqual(taps(n), { SER1: 1 });
    await menu(c, 'group'); await until(async () => (await pill(c)).includes('อีก 2 เครื่อง'), 'the third leads'); await menu(a, 'group'); await until(async () => (await pill(a)).includes('อีก 2 เครื่อง') && (await pill(c)).startsWith('ทำตาม'), 'the first takes over'); ok('one leads at a time: the last to ask');
    await a.evaluate(() => document.getElementById('b-out').click()); await until(async () => (await pill(b)) + (await pill(c)) === '', 'the end'); assert.equal(await a.evaluate(async () => (await host.settings()).group), undefined); ok('it ends with the phone that leads, and is not remembered');
    assert.deepEqual(errs, []); ok('no page errors');
  } finally { await app.close().catch(() => {}); fake.kill(); }
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
