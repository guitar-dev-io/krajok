// USB Companion (AOA) end to end without a phone or a window: the core, a program that plays the phone (fake_aoa.py),
// and this in the window's place on the websocket. Build first: cargo build --features fake-aoa (in core/).
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const CORE = process.env.KRAJOK_CORE || path.join(__dirname, '../core/target/debug/krajok-core' + (process.platform === 'win32' ? '.exe' : ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ok = t => console.log('ok  ' + t);
const kids = [];
let port = 46100 + (process.pid % 500);

async function run(flags, test) {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aoa-')), 'log');
  const phone = spawn('python3', [path.join(__dirname, 'fake_aoa.py'), String(++port), log, ...flags]);
  kids.push(phone);
  await new Promise(r => phone.stdout.once('data', r));
  // adb is left out: nothing of this way may need it
  const core = spawn(CORE, [], { env: { ...process.env, KRAJOK_AOA_FAKE: `127.0.0.1:${port}`, ANDROID_ADB_SERVER_PORT: '1', KRAJOK_ADB: '/nonexistent' } });
  kids.push(core);
  const at = JSON.parse(await new Promise(r => core.stdout.once('data', r)));
  const ws = new WebSocket(`ws://127.0.0.1:${at.port}/ws?token=${at.token}`);
  ws.binaryType = 'arraybuffer';
  const calls = new Map(), events = [], frames = [];
  let seq = 0;
  ws.onmessage = m => {
    if (typeof m.data !== 'string') return void frames.push(new Uint8Array(m.data));
    const d = JSON.parse(m.data);
    if (d.id) calls.get(d.id)(d); else events.push(d);
  };
  await new Promise(r => { ws.onopen = r; });
  const call = (op, more = {}) => new Promise((yes, no) => {
    const id = ++seq;
    calls.set(id, d => (d.ok ? yes(d.result) : no(Object.assign(new Error(d.error), { code: d.code }))));
    ws.send(JSON.stringify({ ...more, op, id }));
  });
  const send = (op, more) => ws.send(JSON.stringify({ ...more, op }));
  const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : []);
  const connect = (pointer = 'direct') => call('connect', { args: { udid: 'aoa:FAKE01', input: { mouse: 'sdk', keyboard: 'sdk', pointer }, stream: { audio: true, size: 720, fps: 60, mbps: 4 } } });
  try {
    await test({ call, send, told, events, frames, connect });
  } finally {
    ws.close(); core.stdin.end(); await sleep(200); core.kill(); phone.kill();
  }
}

const reports = (log, id) => log.filter(l => l.control === 57 && l.id === id).map(l => l.data);

(async () => {
  await run([], async ({ call, send, told, events, frames, connect }) => {
    const list = await call('devices', { text: 'aoa' });
    assert.deepEqual(list.filter(d => d.os === 'android').map(d => [d.udid, d.conn, d.mode]), [['aoa:FAKE01', 'AOA', 'aoa']]);
    assert(!(await call('devices', { text: 'adb' }).catch(() => [])).some(d => d.conn === 'AOA'));
    assert.equal(told().filter(l => l.control).length, 0, 'listing asks nothing of the phone');
    ok('the phone is listed as AOA, and not where ADB was chosen');

    const d = await connect();
    assert.deepEqual([d.mode, d.os, d.name, d.ios, d.stream.audio], ['aoa', 'android', 'Pixel Fake', '15', true]);
    assert.equal(d.caps.multi, false); assert.equal(d.caps.keys, true);
    const hello = JSON.parse(told().find(l => l.message === 1).data);
    assert.deepEqual([hello.version, hello.stream.size, hello.stream.fps, hello.stream.audio], [1, 720, 60, true]);
    ok('connected: the phone got the wanted stream, and said what it is');

    await sleep(300);
    const first = told().filter(l => l.control);
    assert.deepEqual(first.slice(0, 12).map(l => [l.control, l.id]), Array.from({ length: 12 }, (_, i) => [55, i + 1]), 'leftovers are taken away first');
    assert.deepEqual([...new Set(first.filter(l => l.control === 54).map(l => l.id))].sort((a, b) => a - b), [1, 11, 12], 'keyboard, buttons, touch screen');
    await sleep(900);
    assert(events.some(e => e.ev === 'input' && e.data.pointer === 'touch'), 'the phone listed the touch screen');
    ok('HID keyboard, buttons and touch screen are registered; touch is used once the phone lists it');

    for (let i = 0; i < 100 && frames.filter(f => f[0] === 1).length <= 5; i++) await sleep(100);
    const video = frames.filter(f => f[0] === 1), key = video.find(f => f[1] === 1);
    assert(video.length > 5, `${video.length} pictures`); assert.deepEqual([...key.slice(6, 12)], [0, 0, 0, 1, 0x67, 0x42]);
    assert(frames.some(f => f[0] === 5));
    ok('video arrives with its parameter sets on key frames, and sound');

    send('touch', { c: [{ id: 0, x: 0.25, y: 0.75, down: true }] });
    send('touch', { c: [{ id: 0, x: 0.25, y: 0.75, down: false }] });
    send('key', { u: 0x04, d: true });
    send('release', {});
    await call('button', { name: 'back' });
    await call('button', { name: 'switcher' });
    assert.equal((await call('text', { text: 'สวัสดี' })).pasted, true);
    await sleep(200);
    let l = told();
    const t = reports(l, 12);
    assert.equal(t[0].slice(0, 12), '01000020ff5f'); assert.equal(t[1].slice(0, 2), '00');
    const k = reports(l, 1);
    assert.equal(k[0], '0000040000000000'); assert.equal(k[1], '0000000000000000', 'release lets go of the key');
    assert(k.includes('08002b0000000000'), 'Meta+Tab opens the recent apps on Android 15');
    assert(k.includes('0100190000000000'), 'Ctrl+V pastes');
    assert.deepEqual(reports(l, 11).slice(0, 2), ['02', '00']);
    assert(l.some(x => x.message === 13 && x.data === 'สวัสดี'));
    ok('touch, keys, back, recent apps and Thai text reach the phone');

    send('key', { u: 0x05, d: true });
    await sleep(100);
    await call('disconnect');
    await sleep(400);
    l = told();
    const gone = l.filter(x => x.control === 55).slice(12).map(x => x.id).sort((a, b) => a - b);
    assert.deepEqual(gone, [1, 11, 12]);
    assert.equal(reports(l, 1).at(-1), '0000000000000000', 'the key that was held is let go');
    assert(l.some(x => x.message === 12), 'STOP');
    ok('disconnect lets go of the keys, takes the devices away and says STOP');
  });

  await run(['--view-only'], async ({ send, told, connect }) => {
    const d = await connect();
    assert.deepEqual([d.input.pointer, d.input.mouse, d.caps.keys, d.caps.buttons], ['none', 'none', false, false]);
    send('key', { u: 0x04, d: true });
    send('touch', { c: [{ id: 0, x: 0.5, y: 0.5, down: true }] });
    await sleep(300);
    assert.equal(told().filter(l => l.control === 54 || l.control === 57).length, 0);
    ok('without the permission on the phone: picture only, no HID device is made');
  });

  await run(['--no-touch'], async ({ events, told, connect }) => {
    const d = await connect();
    assert.equal(d.input.pointer, 'check');
    await sleep(5800);
    assert(events.some(e => e.ev === 'input' && e.data.pointer === 'steps'), JSON.stringify(events.filter(e => e.ev === 'input')));
    assert(told().some(l => l.control === 55 && l.id === 12) && told().some(l => l.control === 54 && l.id === 2));
    ok('a phone that does not take the touch screen gets a mouse that has to be measured');
  });

  await run([], async ({ connect }) => {
    const d = await connect('relative');
    assert.equal(d.input.pointer, 'capture');
    ok('Relative Pointer as chosen');
  });

  await run(['--decline'], async ({ connect, told }) => {
    await assert.rejects(connect(), e => e.code === 'aoacompanion');
    assert.equal(told().filter(l => l.control === 54).length, 0, 'no HID device without a session');
    ok('a screen capture that is declined is said, not waited for');
  });
})().catch(e => { console.log('FAIL', e.stack); process.exitCode = 1; }).finally(() => kids.forEach(k => k.kill()));
