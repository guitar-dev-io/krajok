// The same phone, page and core in both: Tauri (WebKit) and Electron (Chromium), one after the other.
// usage: node measure.mjs <Kajok Tauri Spike.app> <Krajok.app> <folder with playwright-core> [seconds] [tauri|covered|electron ...]
// covered: Tauri without staying on top; out of sight only when another window or Space is over it, see `visible`.
// The phone is dev/fake_adb.py: 864x1920 H.264 at about 60 FPS, and Opus. Latency is from the encoded frame reaching
// the page to its painting on the canvas: not the phone, the cable, nor the display.
import { spawn, execFileSync } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs'; import net from 'net'; import path from 'path'; import os from 'os';
const [tauriApp, electronApp, modules, secs = '12', ...kinds] = process.argv.slice(2);
const here = import.meta.dirname, sleep = ms => new Promise(r => setTimeout(r, ms));
const page = `(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms)), until = async (f, ms, what) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('waited for ' + what + '; toast: ' + (document.querySelector('#toast')?.innerText || '') + '; body: ' + document.body.className); await wait(50); } };
  const errs = []; addEventListener('error', e => errs.push(e.message)); addEventListener('unhandledrejection', e => errs.push(String(e.reason?.message || e.reason)));
  const out = { errs, secure: isSecureContext, video: typeof VideoDecoder, audio: typeof AudioDecoder };
  const ask = async (d, c) => { try { return (await d.isConfigSupported(c)).supported; } catch (e) { return String(e.message || e); } };
  if (typeof VideoDecoder === 'function') { out.h264 = await ask(VideoDecoder, { codec: 'avc1.640033', codedWidth: 1080, codedHeight: 1920 }); out.hevc = await ask(VideoDecoder, { codec: 'hev1.1.6.L153.B0', codedWidth: 1920, codedHeight: 1080 }); }
  if (typeof AudioDecoder === 'function') out.opus = await ask(AudioDecoder, { codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
  out.recTypes = ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1.640033,opus', 'video/webm;codecs=vp9,opus'].filter(t => MediaRecorder.isTypeSupported(t));
  try {
    await until(() => globalThis.krajok, 10000, 'the page');
    await until(() => document.querySelector('.dev .go:not([disabled])'), 15000, 'the phone');
    const t0 = performance.now(); document.querySelector('.dev .go').click();
    await until(() => document.body.className === 'live' && krajok.screen.first, 20000, 'the picture');
    out.connectMs = Math.round(performance.now() - t0);
    await wait(3000);
    const { screen: s, sound } = krajok, came = new Map(), lat = [], gaps = [], drift = []; let last = 0;
    const push = s.push; s.push = function (c, k, ts, d) { came.set(ts, performance.now()); return push.call(this, c, k, ts, d); };
    s.onPaint = () => { const n = performance.now(), a = came.get(s.shownPts); if (a !== undefined) { lat.push(n - a); came.delete(s.shownPts); } if (last) gaps.push(n - last); last = n; };
    const b = { t: performance.now(), shown: s.shown, played: sound.played, gaps: sound.gaps, fails: s.fails };
    const poll = setInterval(() => { const d = sound.drift(); if (d !== null) drift.push(d * 1000); }, 250);
    console.log('MEASURING'); await wait(${+secs * 1000}); clearInterval(poll);
    const dt = (performance.now() - b.t) / 1000, q = (a, p) => { a = [...a].sort((x, y) => x - y); return a.length ? +a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1) : null; };
    delete s.push; s.onPaint = null;
    Object.assign(out, { seconds: +dt.toFixed(1), size: [s.w, s.h], codec: s.str, fps: +((gaps.length + 1) / dt).toFixed(1), latencyMs: { p50: q(lat, .5), p95: q(lat, .95), p99: q(lat, .99) }, frameGapMs: { p50: q(gaps, .5), p99: q(gaps, .99), max: q(gaps, 1) },
      sound: { packetsPerSec: +((sound.played - b.played) / dt).toFixed(1), gaps: sound.gaps - b.gaps, state: sound.ctx?.state, driftP50Ms: q(drift, .5), holdMs: Math.round(sound.hold * 1000) },
      visible: document.visibilityState, pixel: [...document.getElementById('screen').getContext('2d').getImageData(60, 1800, 1, 1).data] });
    document.getElementById('b-rec').click(); await wait(4000); out.recording = !!krajok.rec; document.getElementById('b-rec').click(); await wait(2500);
    out.toast = document.querySelector('#toast')?.innerText;
  } catch (e) { out.failed = String(e.message || e); }
  return out;
})()`;
const ps = () => execFileSync('ps', ['-axo', 'pid=,ppid=,time=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n').map(l => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/); const cpu = m[3].split(/[:-]/).reduce((a, x) => a * 60 + +x, 0); return { pid: +m[1], ppid: +m[2], cpu, cmd: m[4] }; });
const isWeb = p => p.cmd.includes('com.apple.WebKit.');
async function run(what) {
  const kind = what === 'electron' ? what : 'tauri';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `kajok-${kind}-`)), log = tmp + '/adb.log';
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th","audio":true,"volume":0.02}');
  const fake = spawn('python3', [here + '/../dev/fake_adb.py', log], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const q = 'test:authorize'; await new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(q.length.toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const env = { ...process.env, ...(what === 'tauri' && { KAJOK_SPIKE_TOP: '1' }), KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port };
  const old = new Set(ps().filter(isWeb).map(p => p.pid)); let root, result, stop;
  if (kind === 'tauri') {
    fs.writeFileSync(tmp + '/page.js', page + '.then(r => window.__hostReport(r))');
    const app = spawn(tauriApp + '/Contents/MacOS/kajok-tauri-spike', [], { env: { ...env, KAJOK_SPIKE_SCRIPT: tmp + '/page.js' }, stdio: ['ignore', 'pipe', 'inherit'] });
    root = app.pid; stop = async () => { app.kill(); };
    result = new Promise((ok, no) => { let b = ''; app.stdout.on('data', d => { b += d; const m = b.match(/^REPORT (.*)\n/m); if (m) ok(JSON.parse(m[1])); }); app.on('exit', c => no(new Error('the app ended: ' + c))); });
  } else {
    const { _electron } = createRequire(path.resolve(modules) + '/x.js')('playwright-core');
    const app = await _electron.launch({ executablePath: electronApp + '/Contents/MacOS/Krajok', env });
    root = app.process().pid; stop = () => app.close(); result = (await app.firstWindow()).evaluate(page);
  }
  result.catch(() => {});
  const mine = () => { const all = ps(), ids = new Set([root]); for (let n = 0; n !== ids.size;) { n = ids.size; for (const p of all) if (ids.has(p.ppid)) ids.add(p.pid); } return all.filter(p => ids.has(p.pid) || (kind === 'tauri' && isWeb(p) && !old.has(p.pid))); };
  await sleep(8000); const a = mine(), at = Date.now(); await sleep(6000); const b = mine(), dt = (Date.now() - at) / 1000; // while it plays
  const cpu = b.reduce((s, p) => s + p.cpu - (a.find(o => o.pid === p.pid)?.cpu ?? 0), 0) / dt * 100;
  let mem = null; try { mem = b.reduce((s, p) => { const o = execFileSync('footprint', ['-p', String(p.pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }), m = o.match(/Footprint: ([\d.]+) (KB|MB|GB)/); return s + (m ? m[1] * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]] : 0); }, 0); } catch (e) { mem = 'not measured: ' + e.message.split('\n')[0]; }
  let r; try { r = await Promise.race([result, sleep(70000).then(() => { throw new Error('no answer in 70 s'); })]); } catch (e) { r = { failed: e.message }; }
  r.cpuPercent = +cpu.toFixed(1); r.memoryMB = typeof mem === 'number' ? Math.round(mem) : mem; r.processes = b.map(p => path.basename(p.cmd.split(' --')[0]).slice(0, 50));
  const mov = tmp + '/Movies/Krajok'; r.recorded = !fs.existsSync(mov) ? null : fs.readdirSync(mov).map(f => { try { return [path.extname(f), fs.statSync(mov + '/' + f).size, execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_name,width,height,nb_read_packets', '-of', 'csv=p=0', mov + '/' + f], { encoding: 'utf8' }).trim().split('\n')]; } catch (e) { return [f, 'unreadable']; } });
  await stop().catch(() => {}); fake.kill();
  const ours = new Set(b.map(p => p.pid)); let left; for (let i = 0; i < 14 && (left = ps().filter(p => ours.has(p.pid))).length; i++) await sleep(500);
  if (left.length) r.leftRunning = left.map(p => p.cmd.slice(0, 80));
  return r;
}
for (const k of kinds.length ? kinds : ['tauri', 'covered', 'electron']) console.log(k, JSON.stringify(await run(k).catch(e => ({ failed: e.message }))));
process.exit(0);
