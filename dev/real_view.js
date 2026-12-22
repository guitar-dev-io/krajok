// scrcpy 5.2's picture options on a real Android that adb has (not run by CI): show touches set while open and put back after,
// the sound on the phone too, and the picture kept upright while the phone is landscape.
const { _electron } = require('playwright-core');
const fs = require('fs'), path = require('path'), assert = require('assert'), { execSync } = require('child_process');
const tmp = fs.mkdtempSync('/tmp/krajokrealv-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const serial = process.argv[2]; if (!serial) { console.log('usage: node real_view.js <adb serial>'); process.exit(2); }
const sh = c => execSync(`adb -s ${serial} shell "${c}"`).toString().trim();
(async () => {
  const before = sh('settings get system show_touches'), turn = sh('settings get system accelerometer_rotation'), rot = sh('settings get system user_rotation');
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ audio: true, audioDup: true, lock: 2, power: { touches: true } }));
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const a = await app.firstWindow();
  try {
    await a.waitForSelector('.dev:has(.go:not([disabled]))', { timeout: 15000 }); await a.click('.dev .go'); await a.waitForSelector('body.live', { timeout: 30000 }); await wait(2500);
    assert.equal(sh('settings get system show_touches'), '1'); ok('show touches on while it is open (it was ' + before + ')');
    const st = await a.evaluate(() => krajok.live.stream); console.log('stream', JSON.stringify(st)); assert(st.audio, 'the sound comes'); ok('the sound comes with audio_dup asked for');
    const up = () => a.evaluate(() => [krajok.screen.w, krajok.screen.h]);
    const [w0, h0] = await up(); assert(h0 > w0, 'upright');
    sh('settings put system accelerometer_rotation 0; settings put system user_rotation 1'); await wait(2500);
    const [w1, h1] = await up(); console.log('picture', w0 + 'x' + h0, 'with the phone landscape', w1 + 'x' + h1); await a.screenshot({ path: tmp + '/locked.png' });
    assert(h1 > w1, 'still upright'); ok('the phone turned landscape: the picture stays upright');
  } finally {
    sh(`settings put system user_rotation ${rot}; settings put system accelerometer_rotation ${turn}`);
    await app.close(); await wait(3000);
  }
  assert.equal(sh('settings get system show_touches'), before); ok('show touches as it was after the window closes');
  console.log(tmp);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
