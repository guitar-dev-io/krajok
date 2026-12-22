// App Mode on a real Android phone that adb has (not run by CI): opens Settings in a window of its own, looks at what
// arrives, and at Android's displays while it is open and after it is closed. Settings is used because every phone has it.
const { _electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), assert = require('assert'), { execSync } = require('child_process');
const tmp = fs.mkdtempSync('/tmp/krajokreal-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const serial = process.argv[2]; if (!serial) { console.log('usage: node real_appwindow.js <adb serial>'); process.exit(2); }
const displays = () => execSync(`adb -s ${serial} shell dumpsys display | grep -c 'mDisplayId=' || true`).toString().trim();
const vds = () => execSync(`adb -s ${serial} shell "dumpsys display | grep -i 'scrcpy' | head -3" || true`).toString().trim();
(async () => {
  const before = displays();
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const a = await app.firstWindow();
  const row = await a.waitForSelector(`.dev:has(.go:not([disabled]))`, { timeout: 15000 }); console.log('phone:', (await row.textContent()).slice(0, 80));
  await a.click('.dev .go'); await a.waitForSelector('body.live', { timeout: 30000 }); await wait(2500);
  const m = await a.evaluate(() => ({ udid: krajok.live.udid, w: krajok.screen.w, h: krajok.screen.h, window: krajok.live.caps.window, android: krajok.live.ios }));
  console.log('mirror', JSON.stringify(m)); assert(m.window, 'this phone says it cannot'); await a.screenshot({ path: tmp + '/mirror.png' });
  const opened = app.waitForEvent('window');
  await a.evaluate(u => host.openApp(u, 'com.android.settings', 'Settings'), m.udid);
  const b = await opened; await b.waitForSelector('body.live', { timeout: 30000 }); await wait(4000);
  const s = await b.evaluate(() => ({ app: krajok.live.app, w: krajok.screen.w, h: krajok.screen.h, input: krajok.live.input.mouse, first: !!krajok.screen.first }));
  console.log('app window', JSON.stringify(s)); await b.screenshot({ path: tmp + '/app.png' });
  console.log('displays before', before, 'with the app window', displays()); console.log(vds());
  assert(s.app === 'com.android.settings' && s.first && s.w > 0, 'pictures from the app display'); ok('Settings in a window of its own, with pictures');
  // a wider window: the app lays itself out on a wider display
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => w.getTitle().startsWith('Settings · ')); const [x, y] = w.getSize(); w.setSize(Math.round(x * 1.9), y); });
  await wait(4000);
  const wide = await b.evaluate(() => [krajok.screen.w, krajok.screen.h]); console.log('after widening', JSON.stringify(wide)); await b.screenshot({ path: tmp + '/wide.png' });
  assert(s.h > s.w && wide[0] / wide[1] > 1.4 * s.w / s.h, 'upright at first, then wider'); ok('a wider window, a wider app: ' + wide.join('×'));
  // Back until the app ends on its display: the window offers to start it again
  for (let i = 0; i < 8 && !await b.isVisible('#toast.on button:has-text("เปิดอีกครั้ง")'); i++) { await b.evaluate(() => krajok.call('button', { name: 'back' })).catch(() => {}); await wait(1200); }
  await b.waitForSelector('#toast.on button:has-text("เปิดอีกครั้ง")', { timeout: 8000 }); await b.screenshot({ path: tmp + '/gone.png' }); ok('the app ended on its display, and the window says so');
  await b.click('#toast button:has-text("เปิดอีกครั้ง")'); await wait(3500); await b.screenshot({ path: tmp + '/again.png' });
  assert(!await b.isVisible('#toast.on:has-text("ปิดไปแล้ว")')); ok('open again: it is back');
  await b.close(); await wait(2500);
  console.log('displays after closing it', displays()); console.log(vds() || '(no scrcpy display)');
  assert(await a.evaluate(() => document.body.classList.contains('live'))); ok('the phone\'s own window goes on');
  await app.close(); await wait(1500); console.log('displays at the end', displays()); console.log(tmp);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
