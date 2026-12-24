// A recording without a window (`krajok-core record`) from the fake Android phone: what ffmpeg reads back, a turn of the phone,
// the end by Ctrl+C and by the time limit, a program that is killed, and what is refused.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokrec-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const CORE = process.env.KRAJOK_CORE || path.join(__dirname, '../core/target/release/krajok-core'), log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l));
(async () => {
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] }); process.on('exit', () => fake.kill());
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(Buffer.byteLength(q).toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  await tell('test:authorize');
  const rec = (...a) => { const p = spawn(CORE, ['record', ...a], { env: { ...process.env, ANDROID_ADB_SERVER_PORT: port, KRAJOK_ADB_START: 'no' }, stdio: ['ignore', 'pipe', 'pipe'] }); p.said = ''; p.stderr.on('data', d => { p.said += d; }); p.end = new Promise(r => p.on('exit', (c, s) => r(c ?? s))); return p; };
  const probe = f => { const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', f], { encoding: 'utf8' })), v = j.streams.find(s => s.codec_type === 'video'), a = j.streams.find(s => s.codec_type === 'audio'); return { v, a, frames: +v.nb_read_frames, secs: +j.format.duration }; };
  const errors = f => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  let p = rec(tmp + '/a.mp4', '--time-limit', '5'); assert.equal(await p.end, 0, p.said); let r = probe(tmp + '/a.mp4');
  assert.deepEqual([r.v.codec_name, r.v.width, r.v.height, r.a?.codec_name], ['h264', 864, 1920, 'opus']); assert(Math.abs(r.secs - 5) < .8 && r.frames > 100, JSON.stringify([r.secs, r.frames])); assert.equal(errors(tmp + '/a.mp4'), '');
  assert(Math.abs(+r.a.duration - +r.v.duration) < .5 || !r.a.duration); ok(`five seconds: ${r.frames} pictures in ${r.secs.toFixed(2)} s, with sound`);
  const n = log().filter(l => l[0] === 'ended').length; assert(n >= 1); ok('the program on the phone has ended');

  p = rec(tmp + '/a.mp4'); assert.equal(await p.end, 1); assert(p.said.includes('a.mp4')); ok('a file that is there is not written over');

  p = rec(tmp + '/t.mp4', '--no-audio'); await wait(4000); await tell('test:turn'); await wait(3000); p.kill('SIGINT'); assert.equal(await p.end, 0, p.said);
  const [one, two] = [probe(tmp + '/t.mp4'), probe(tmp + '/t-2.mp4')]; assert(!one.a && one.v.width === 864 && two.v.width === 1920 && two.v.height === 864, p.said); assert.equal(errors(tmp + '/t.mp4') + errors(tmp + '/t-2.mp4'), ''); ok('the phone turns: a second file goes on, and Ctrl+C ends both well');

  p = rec(tmp + '/k.mp4'); await wait(5000); p.kill('SIGKILL'); await p.end; r = probe(tmp + '/k.mp4'); assert(r.secs > 2 && r.frames > 60, JSON.stringify([r.secs, r.frames])); ok(`killed in the middle: ${r.secs.toFixed(1)} s are good`);

  p = rec(tmp + '/x.mkv'); assert.equal(await p.end, 2); p = rec(tmp + '/y.mp4', '-s', 'NONE'); assert.equal(await p.end, 1); assert(!fs.existsSync(tmp + '/y.mp4')); ok('another kind of file and a phone that is not there are refused');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
