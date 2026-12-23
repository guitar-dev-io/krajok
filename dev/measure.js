// What Kajok costs: memory, CPU, pictures. The same phones, page and core for whichever program is measured.
//   KAJOK_APP=desktop/target/release/kajok node dev/measure.js        Kajok on Tauri (built with the feature `driver`)
//   NATIVE=1 with the first: the picture shown by macOS itself (desktop/src/picture.rs); its delay cannot be told from here
//   ELECTRON_APP=/Applications/Krajok.app node dev/measure.js         a packed Kajok on Electron
//   REC=1 with any of them: also while the window records
// The phones are the fake ones: Android 864x1920 H.264 with Opus, and an iPhone 750x1334 H.264 over the cable, both of
// about 60 pictures a second. So nothing here speaks of a real phone, cable or display. One program at a time, on a computer left alone.
const { _electron, tauri } = require('./driver');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), os = require('os');
const wait = ms => new Promise(r => setTimeout(r, ms)), CORE = process.env.KRAJOK_CORE || path.join(__dirname, '../core/target/release/krajok-core'); // features fake-bt,fake-aoa
const SECS = +process.env.SECS || 8;
const ps = () => execFileSync('ps', ['-axo', 'pid=,ppid=,time=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n').map(l => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/); return { pid: +m[1], ppid: +m[2], cpu: m[3].split(/[:-]/).reduce((a, x) => a * 60 + +x, 0), cmd: m[4] }; });
const web = p => p.cmd.includes('com.apple.WebKit.');
const mb = pid => { try { const m = execFileSync('footprint', ['-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/Footprint: ([\d.]+) (KB|MB|GB)/); return m ? m[1] * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]] : 0; } catch { return 0; } };
const kind = c => (/krajok-core/.test(c) ? 'core' : /WebContent|Renderer/.test(c) ? 'page' : /WebKit\.GPU|gpu-process/.test(c) ? 'gpu' : /Networking|utility/.test(c) ? 'network' : /crashpad|caffeinate/.test(c) ? 'other' : 'main');
/** Of the whole computer, other programs too: only worth something while those are quiet. */
const gpu = () => { try { const l = [...execFileSync('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'], { encoding: 'utf8' }).matchAll(/"Device Utilization %"=(\d+)/g)].map(m => +m[1]); return l.length ? Math.max(...l) : null; } catch { return null; } };
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kajok-measure-')), out = { app: tauri ? (process.env.NATIVE ? 'tauri, native' : 'tauri') : 'electron', seconds: SECS, load: os.loadavg()[0].toFixed(1) };
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: 'th', volume: .02, native: !!process.env.NATIVE }));
  const start = (f, l) => { const p = spawn('python3', [path.join(__dirname, f), l], { stdio: ['ignore', 'pipe', 'ignore'] }); return new Promise(r => p.stdout.once('data', d => r([p, String(d).trim()]))); };
  const [[ios, iport], [adb, aport]] = await Promise.all([start('fake_ios16.py', tmp + '/ios.log'), start('fake_adb.py', tmp + '/adb.log')]);
  process.on('exit', () => { ios.kill(); adb.kill(); });
  await new Promise(r => { const s = net.connect(+aport, '127.0.0.1', () => s.write('000etest:authorize')); s.on('data', () => { s.destroy(); r(); }); });
  const old = new Set(ps().filter(web).map(p => p.pid)), t0 = Date.now();
  const app = await _electron.launch({ executablePath: process.env.ELECTRON_APP ? process.env.ELECTRON_APP + '/Contents/MacOS/Krajok' : undefined,
    env: { ...process.env, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:' + iport, ANDROID_ADB_SERVER_PORT: aport, KRAJOK_BT_LOG: tmp + '/bt.log', KRAJOK_CORE: CORE } });
  const a = await app.firstWindow(); await a.waitForSelector('.dev'); out.startMs = Date.now() - t0; // with the driver's own time, so only roughly
  const root = app.process().pid;
  const mine = () => { const all = ps(), ids = new Set([root]); for (let n = 0; n !== ids.size;) { n = ids.size; for (const p of all) if (ids.has(p.ppid)) ids.add(p.pid); } return all.filter(p => !/ffmpeg/.test(p.cmd) /* the fake iPhone's own */ && (ids.has(p.pid) || (tauri && web(p) && !old.has(p.pid)))); };
  const HOOK = async () => { window.__drawAlways = false; if (krajok.screen.sys) { window.__n = { t: performance.now(), n: await host.picture('shown') }; return; } const s = krajok.screen, m = window.__m = { came: new Map(), lat: [], gaps: [], pushed: 0, last: 0, sound: krajok.sound.played, holes: krajok.sound.gaps, t: performance.now() }, p = s.push;
    s.push = function (c, k, ts, d) { m.pushed++; m.came.set(ts, performance.now()); return p.call(this, c, k, ts, d); };
    s.onPaint = () => { const n = performance.now(), at = m.came.get(s.shownPts); if (at !== undefined) { m.lat.push(n - at); m.came.delete(s.shownPts); } if (m.last) m.gaps.push(n - m.last); m.last = n; }; };
  const READ = async () => { if (krajok.screen.sys) { const n = await host.picture('shown') - __n.n; return { size: krajok.screen.w + 'x' + krajok.screen.h, fps: +(n / (performance.now() - __n.t) * 1000).toFixed(1), native: true, visible: document.visibilityState }; } const s = krajok.screen, m = window.__m, dt = (performance.now() - m.t) / 1000, q = (l, p) => { l = [...l].sort((x, y) => x - y); return l.length ? +l[Math.min(l.length - 1, Math.floor(l.length * p))].toFixed(1) : null; }; delete s.push; s.onPaint = null;
    return { size: `${s.w}x${s.h}`, codec: s.str, came: +(m.pushed / dt).toFixed(1), fps: +((m.gaps.length + 1) / dt).toFixed(1), dropped: Math.max(0, m.pushed - m.gaps.length - 1), latencyMs: [q(m.lat, .5), q(m.lat, .95), q(m.lat, .99)], gapMaxMs: q(m.gaps, 1), soundHoles: krajok.sound.gaps - m.holes, visible: document.visibilityState }; };
  // macOS decodes for programs in a service of its own: counted beside them, for every program of the computer that uses it
  const vt = () => ps().filter(p => p.cmd.includes('VTDecoderXPCService')).reduce((n, p) => n + p.cpu, 0);
  const take = async (name, pages = []) => {
    await wait(3000); for (const p of pages) await p.evaluate(HOOK);
    const x = mine(), v0 = vt(), at = Date.now(), g = []; for (let i = 0; i < SECS; i++) { await wait(1000); g.push(gpu()); }
    const y = mine(), dt = (Date.now() - at) / 1000, decoderService = +((vt() - v0) / dt * 100).toFixed(1), r = { cpu: 0, mem: 0, by: {} };
    const pics = []; for (const p of pages) pics.push(await p.evaluate(READ));
    for (const p of y) { const c = (p.cpu - (x.find(o => o.pid === p.pid)?.cpu ?? 0)) / dt * 100, m = mb(p.pid), k = kind(p.cmd), b = r.by[k] ??= { n: 0, cpu: 0, mem: 0 }; b.n++; b.cpu += c; b.mem += m; r.cpu += c; r.mem += m; }
    for (const o of [r, ...Object.values(r.by)]) { o.cpu = +o.cpu.toFixed(1); o.mem = Math.round(o.mem); }
    out[name] = { ...r, decoderService, gpuWholeComputer: g.sort((p, q) => p - q)[g.length >> 1], ...(pages.length && { pictures: pics }) };
  };
  await take('idle');
  const go = async (w, n) => { await w.click(`.dev:has-text("${n}") .go`); await w.waitForSelector('body.live', { timeout: 20000 }); await w.waitForFunction(() => krajok.screen.first); if (process.env.NATIVE) await w.waitForFunction(() => krajok.screen.sys); };
  await go(a, 'Xiaomi'); await take('one', [a]);
  if (process.env.REC) { await a.click('#b-rec'); await take('recording', [a]); await a.click('#b-rec'); await wait(2500); }
  const opened = app.waitForEvent('window'); await a.evaluate(() => host.newWindow()); const b = await opened; await b.waitForSelector('.dev:has-text("iPhone 8")'); await go(b, 'iPhone 8'); await take('two', [a, b]);
  await b.close(); await wait(4000); await take('oneAgain', [a]);
  await a.click('#b-out'); await a.waitForSelector('body.home', { timeout: 8000 }).catch(async e => { throw new Error(e.message + await a.evaluate(() => JSON.stringify([document.body.className, !!krajok.live, krajok.screen.first, document.activeElement.id, document.visibilityState, [...document.querySelectorAll('dialog[open], :popover-open')].map(d => d.id)]))); }); await take('idleAgain');
  const ids = mine().map(p => p.pid); await app.close(); await wait(5000); out.leftRunning = ps().filter(p => ids.includes(p.pid)).map(p => p.cmd.slice(0, 60)); out.loadEnd = os.loadavg()[0].toFixed(1);
  console.log(JSON.stringify(out)); process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
