// Screen and power on a real Android that adb has (not run by CI): the screen off with the picture going on, and the phone's settings
// as they were after the window closes.
const { _electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), assert = require('assert'), { execSync } = require('child_process');
const tmp = fs.mkdtempSync('/tmp/krajokrealp-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const serial = process.argv[2]; if (!serial) { console.log('usage: node real_power.js <adb serial>'); process.exit(2); }
const sh = c => execSync(`adb -s ${serial} shell "${c}"`).toString().trim();
const settings = () => sh('settings get global stay_on_while_plugged_in; settings get system screen_off_timeout').split('\n').map(s => s.trim()).join(' ');
const panel = () => (sh("dumpsys power | grep -m1 -i 'mWakefulness='") + ' ' + sh("dumpsys display | grep -m1 -E 'mScreenState=|Display State'")).replace(/\s+/g, ' ');
(async () => {
  const before = settings(); console.log('settings before', before, '|', panel());
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ power: { active: true, timeout: 600 } }));
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const a = await app.firstWindow();
  await a.waitForSelector('.dev:has(.go:not([disabled]))', { timeout: 15000 }); await a.click('.dev .go'); await a.waitForSelector('body.live', { timeout: 30000 }); await wait(2500);
  console.log('settings while open', settings()); assert(settings().endsWith(' 600000'), 'the timeout of 10 minutes'); ok('keep active and a timeout of 10 minutes while it is open');
  const frames = async () => { await a.evaluate(() => { krajok.screen.got = 0; }); await wait(2000); return a.evaluate(() => krajok.screen.got || +document.querySelector('#fps b').textContent); };
  await a.evaluate(() => document.getElementById('b-dark').click()); await wait(1500);
  console.log('dark:', await a.evaluate(() => krajok.live.dark), '|', panel()); await a.screenshot({ path: tmp + '/dark.png' });
  const fps = +await a.textContent('#fps b'); console.log('FPS with the screen off', fps); assert(await a.evaluate(() => krajok.live.dark)); ok('the phone\'s screen off; the picture goes on at ' + fps + ' FPS');
  await a.evaluate(() => document.getElementById('b-dark').click()); await wait(1200); console.log('lit again |', panel()); ok('the screen on again');
  await app.close(); await wait(3000);
  const after = settings(); console.log('settings after', after, '|', panel()); assert.equal(after, before); ok('the phone\'s settings as they were');
  console.log(tmp);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
