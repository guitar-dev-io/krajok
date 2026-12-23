// Connect iPhone / iPad: AirPlay alone, over the network and peer-to-peer, against a stand-in for UxPlay: the PIN, phones
// that are known, the picture in the window, what is said of the way it comes, and a receiver that ends. No iPhone here.
const { _electron } = require('./driver');
const { execSync } = require('child_process'), fs = require('fs'), path = require('path'), assert = require('assert');
const wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const tmp = fs.mkdtempSync('/tmp/krajokair-'), lsof = tmp + '/lsof', uxplay = path.join(__dirname, 'fake_receiver.py');
const tell = t => fs.appendFileSync(tmp + '/do', t + '\n'), args = () => fs.readFileSync(tmp + '/args', 'utf8').trim().split('\n').map(l => l.split('\t'));
const running = () => +execSync(`pgrep -f "[f]ake_receiver.py -n Kajok" | wc -l`);
fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ uxplay, airMode: 'auto' })); fs.writeFileSync(lsof, ''); fs.writeFileSync(tmp + '/do', '');
const open = receiver => _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
  env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, KAJOK_AIR: tmp, KRAJOK_AIRPLAY_RECEIVER: receiver, KRAJOK_AIRPLAY_LSOF: lsof, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: '1', KRAJOK_CORE: process.env.KRAJOK_CORE || path.join(__dirname, '../core/target/release/krajok-core') } });
(async () => {
  let app = await open('1'), w = await app.firstWindow(); const errs = [], watch = () => { w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); }; watch();
  const says = (t, id = 'iState') => w.waitForFunction(([t, id]) => document.getElementById(id).textContent.includes(t), [t, id], { timeout: 12000 }).catch(async () => assert.fail(`${t} / ${await w.textContent('#' + id)} / ${await w.textContent('#iWhyNot')}`));
  try {
    await w.waitForFunction(() => globalThis.krajok); await w.click('#openIos'); await w.waitForFunction(() => !document.getElementById('iGo').disabled); assert.equal(running(), 0, 'nothing listens before it is asked to');
    assert(await w.isChecked('#iPin') && await w.isDisabled('#iPin')); await w.click('#iGo'); await says('กำลังรอ iPhone'); await w.screenshot({ path: tmp + '/air1.png' });
    const a = args()[0]; assert(a.includes('-p2p') && a.includes('-reg') && a.includes('-key') && !a.some(x => x.startsWith('-pin')) || a.includes('-pin'), a.join(' ')); assert.equal(running(), 1); ok('Automatic, where this Mac can: peer-to-peer, with a register of known phones');
    await says('Bonjour', 'iWhyNot').then(() => ok('not seen in Bonjour (the stand-in does not announce itself): it says so'));

    tell('pin'); await says('ใส่รหัสนี้'); assert.equal(await w.textContent('#iCode'), '4821'); await w.screenshot({ path: tmp + '/air2.png' });
    tell('wrong'); await says('รหัสไม่ถูกต้อง').catch(() => says('ตัดการเชื่อมต่อแล้ว')); assert(await w.isHidden('#iCode')); assert.equal(await w.evaluate(() => krajok.live), null); ok('a PIN is shown; a wrong one lets nobody in');
    tell('pin'); await says('ใส่รหัสนี้'); tell('right'); await w.waitForSelector('#iPhones .app:has-text("Ann")'); ok('the right one: the phone is in the list');

    tell('play'); await w.waitForFunction(() => krajok.live?.mode === 'air' && krajok.screen.first, null, { timeout: 15000 }); await wait(600);
    assert(await w.isHidden('#ios')); assert.equal(await w.textContent('#b-way'), 'AirPlay'); assert((await w.getAttribute('#b-way', 'title')).includes('ยังยืนยันเส้นทางไม่ได้')); assert.equal(await w.evaluate(() => krajok.live.name), 'Ann');
    assert.deepEqual(await w.evaluate(() => [krajok.screen.w, krajok.screen.h]), [498, 1080]); await w.click('#screen'); await wait(200); ok('its picture in the window; the way is not claimed while the system does not show it');
    fs.writeFileSync(lsof, 'COMMAND PID\nuxplay 1 me 17u IPv4 0xb 0t0 TCP 192.168.1.5:7000->192.168.1.9:51582 (ESTABLISHED)\n');
    tell('stop'); await w.waitForSelector('body.home'); await w.waitForSelector('#ios[open]'); await says('กำลังรอเครื่องถัดไป'); assert.equal(running(), 1);
    tell('play'); await w.waitForFunction(() => krajok.live?.transport === 'lan', null, { timeout: 15000 }); assert.equal(await w.textContent('#b-way'), 'AirPlay'); assert((await w.getAttribute('#b-way', 'title')).includes('ทางเครือข่าย'));
    ok('it stops and comes back by itself; over the network is not called peer-to-peer, though that is on'); await w.screenshot({ path: tmp + '/air3.png' });
    await w.click('#b-out'); await w.waitForSelector('body.home'); await wait(900); assert.equal(running(), 0); ok('disconnected by hand: the receiver is off');

    await w.click('#openIos'); await w.click('#iPhones button'); await w.waitForSelector('#iKnown', { state: 'hidden' }); ok('a phone is forgotten');
    await w.click('#iGo'); await says('กำลังรอ iPhone'); const n = args().length; tell('crash'); await says('กำลังลองใหม่'); await says('กำลังรอ iPhone'); assert(args().length > n && running() === 1); ok('it broke: started again');
    await w.click('#iGo'); await wait(700); assert.equal(running(), 0); await w.click('#ios [value=lan]'); await w.waitForFunction(() => !document.getElementById('iGo').disabled); assert(!await w.isDisabled('#iPin'));
    await w.click('#iGo'); await says('กำลังรอ iPhone'); { const a = args().at(-1); assert(!a.includes('-p2p') && a.includes('-pin'), a.join(' ')); } await w.click('#ios menu button'); await wait(700); assert.equal(running(), 0); ok('AirPlay over the network, with a PIN; closing the dialog ends it');
    const log = JSON.stringify(await w.evaluate(() => document.body.innerText)) + execSync(`cat ${tmp}/*.log 2>/dev/null || true`); assert(!log.includes('4821')); assert.equal(fs.statSync(tmp + '/airplay').mode & 0o777, 0o700); ok('no PIN is left behind; the folder of the key is private');
    await app.close();

    app = await open('0'); w = await app.firstWindow(); watch(); await w.click('#openIos'); await w.click('#ios [value=p2p]'); await says('ยังใช้ทางนี้ไม่ได้'); assert(await w.isDisabled('#iGo') && await w.isVisible('#iFix')); assert((await w.textContent('#iWhyNot')).includes('AirPlay Receiver')); await w.screenshot({ path: tmp + '/air4.png' });
    await w.click('#ios [value=auto]'); await says('ใช้ได้เฉพาะ', 'iWhyNot'); await w.click('#iGo'); await says('กำลังรอ iPhone'); assert(!args().at(-1).includes('-p2p')); ok('macOS\'s AirPlay Receiver off: peer-to-peer is not offered, Automatic takes the network');
    assert.deepEqual(errs, []); ok('no errors in the window');
  } catch (e) { console.log('FAIL', e, await w.evaluate(() => JSON.stringify([krajok.live, krajok.screen.first, document.getElementById('iState').textContent, document.getElementById('iWhyNot').textContent])).catch(() => '')); await w.screenshot({ path: tmp + '/fail.png' }).catch(() => {}); process.exitCode = 1; }
  await app.close(); await wait(500); if (running()) { console.log('FAIL a receiver is left'); process.exitCode = 1; }
})();
