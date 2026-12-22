// Files dropped on the window and the phone's notifications on this computer, against the fake Android phone.
const { _electron } = require('playwright-core');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokfiles-'), logf = tmp + '/adb.log', wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
const log = () => fs.readFileSync(logf, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
(async () => {
  fs.writeFileSync(tmp + '/settings.json', '{"lang":"th"}');
  const fake = spawn('python3', [__dirname + '/fake_adb.py', logf], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = String(await new Promise(r => fake.stdout.once('data', r))).trim();
  const tell = q => new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write(Buffer.byteLength(q).toString(16).padStart(4, '0') + q)); s.on('data', () => { s.destroy(); r(); }); });
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const toast = () => w.textContent('#toast');
  const until = async (f, what, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(150)) if (await f()) return; throw new Error('not in time: ' + what); };
  try {
    await tell('test:authorize'); await w.waitForSelector('.dev .go:not([disabled])', { timeout: 9000 });
    await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);

    // a file: into Download, named safely, and the gallery told
    const doc = path.join(tmp, "รูป 'ทดสอบ'.jpg"); fs.writeFileSync(doc, Buffer.alloc(150000, 7));
    let n = log().length; await w.evaluate(f => krajok.sendFile(f, f.split('/').pop()), doc);
    await until(async () => (await toast()).includes('ไปที่ /sdcard/Download ในมือถือแล้ว'), 'sent');
    const push = log().slice(n).find(l => l[0] === 'push'); assert.deepEqual(push.slice(1), ['/sdcard/Download/รูป _ทดสอบ_.jpg,33188', 150000]);
    assert(log().slice(n).some(l => l[0] === 'exec' && l[1].includes("MEDIA_SCANNER_SCAN_FILE -d 'file:///sdcard/Download/รูป _ทดสอบ_.jpg'")));
    ok('a file goes to Download, its name made safe for the shell, and the gallery is told');
    // where things go, as chosen in the settings: a folder on the phone, and one for the captures
    await w.click('#b-menu'); await w.click('#b-gear'); await w.waitForSelector('#settings[open]'); await w.click('#tab-files');
    assert((await w.textContent('#pShot')).endsWith('Krajok')); assert(await w.isHidden('#pShotBack'));
    await w.fill('#pDroid', 'DCIM'); await w.dispatchEvent('#pDroid', 'change'); await until(async () => (await toast()).includes('ต้องขึ้นต้นด้วย /'), 'refused');
    await w.fill('#pDroid', '/sdcard/DCIM/Krajok/'); await w.dispatchEvent('#pDroid', 'change');
    const shots = path.join(tmp, 'my shots'); await w.evaluate(d => host.set('shotDir', d), shots); await w.click('#settings menu .main');
    n = log().length; await w.evaluate(f => krajok.sendFile(f, f.split('/').pop()), doc);
    await until(async () => (await toast()).includes('ไปที่ /sdcard/DCIM/Krajok ในมือถือแล้ว'), 'sent there');
    assert.equal(log().slice(n).find(l => l[0] === 'push')[1], '/sdcard/DCIM/Krajok/รูป _ทดสอบ_.jpg,33188');
    await w.click('#b-shot'); await until(() => fs.existsSync(shots) && fs.readdirSync(shots).some(f => f.endsWith('.png')), 'a capture in the chosen folder');
    await w.evaluate(() => { host.set('shotDir', ''); host.set('droidDir', ''); }); await wait(200);
    ok('the folder on the phone and the one for captures, as chosen; a folder that is not a path is refused');
    // an app is installed
    const apk = path.join(tmp, 'game.apk'); fs.writeFileSync(apk, Buffer.alloc(4000, 1));
    n = log().length; await w.evaluate(f => krajok.sendFile(f, 'game.apk'), apk);
    await until(async () => (await toast()).includes('ติดตั้ง game.apk แล้ว'), 'installed');
    assert.deepEqual(log().slice(n).find(l => l[0] === 'apk'), ['apk', 4000]); ok('an .apk is installed');
    // a folder is not sent
    await w.evaluate(f => krajok.sendFile(f, 'x'), tmp); await until(async () => (await toast()).includes('ส่งได้เฉพาะไฟล์'), 'folder'); ok('a folder is refused');
    // held over the window: it says where it goes
    await w.evaluate(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'a.txt')); document.getElementById('screen').dispatchEvent(new DragEvent('dragover', { dataTransfer: d, bubbles: true, cancelable: true })); });
    assert(await w.evaluate(() => document.documentElement.classList.contains('dropping')));
    await w.evaluate(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'a.txt')); document.getElementById('screen').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); });
    assert(!await w.evaluate(() => document.documentElement.classList.contains('dropping'))); ok('a file held over the window shows where it goes');

    // notifications: none unless asked; what was there is not new; a new one shows, and a click opens its app
    await w.evaluate(() => { window.shown = []; window.Notification = class { constructor(t, o) { window.shown.push([t, o.body, o.subtitle]); window.lastNote = this; } }; });
    await tell('test:notify:com.android.settings|เก่า|มีอยู่ก่อน'); await wait(1500);
    assert(!log().some(l => l[0] === 'exec' && l[1].startsWith('dumpsys notification')), 'not read unless asked');
    await w.click('#b-menu'); await w.click('#b-notify'); assert.equal(await w.getAttribute('#b-notify', 'aria-pressed'), 'true');
    await until(() => log().some(l => l[0] === 'exec' && l[1].startsWith('dumpsys notification')), 'read'); await wait(500);
    await tell('test:notify:jp.naver.line.android|Alice|มาถึงแล้ว (7 โมง)');
    await until(() => w.evaluate(() => window.shown.length > 0), 'shown', 9000);
    assert.deepEqual(await w.evaluate(() => window.shown), [['Alice', 'มาถึงแล้ว (7 โมง)', 'LINE']]);
    n = log().length; await w.evaluate(() => window.lastNote.onclick()); await wait(600);
    assert(log().slice(n).some(l => l[0] === 'start' && l[1].includes('jp.naver.line.android')) || log().slice(n).some(l => JSON.stringify(l).includes('jp.naver.line.android')), 'opens LINE');
    await wait(4500); assert.equal(await w.evaluate(() => window.shown.length), 1, 'shown once');
    ok('notifications: only when turned on, only new ones, with the app name; a click opens the app');
    await w.click('#b-menu'); await w.click('#b-notify'); n = log().length; await wait(5000);
    assert(!log().slice(n).some(l => l[0] === 'exec' && l[1].startsWith('dumpsys notification'))); ok('turned off: not read');

    // in English: the page, what comes on it later, and the core's messages; and back to Thai
    await w.click('#b-menu'); await w.click('#b-gear'); await w.click('#tab-general'); await w.click('label:has(#sLang) .pick [data-v="en"]'); await wait(300);
    for (const d of ['settings']) assert(await w.evaluate(id => { const e = document.getElementById(id); return e.scrollHeight <= e.clientHeight + 1; }, d), d + ': only its form scrolls');
    assert.equal(await w.textContent('#settings h2'), 'Settings'); assert.equal(await w.getAttribute('#b-shot', 'aria-label'), 'Screenshot');
    await w.click('#settings menu .main');
    await w.evaluate(f => krajok.sendFile(f, 'x'), tmp); await until(async () => (await toast()).includes('Sending x failed: Only files can be sent, not folders'), 'English toast');
    await w.click('#b-menu'); assert(await w.isVisible('text=Notifications on the computer')); const mb = await w.locator('#moreMenu').boundingBox(); assert(mb.x >= 0, 'the menu stays in the window'); await w.keyboard.press('Escape');
    await w.click('#b-menu'); await w.click('#b-gear'); await w.click('#tab-general'); await w.click('label:has(#sLang) .pick [data-v="th"]'); await wait(300);
    assert.equal(await w.textContent('#settings h2'), 'ตั้งค่า'); assert.equal(await w.getAttribute('#b-shot', 'aria-label'), 'จับภาพหน้าจอ'); await w.click('#settings menu .main');
    ok('English: the page, toasts with the core\'s messages, the menu in the window; and back to Thai');

    // the toolbar on each side: the picture beside it, its menu inside the window, the window made room for it
    for (const side of ['left', 'top', 'bottom', 'right']) {
      await w.click('#b-view'); await w.click(`label:has(#vSide) .pick [data-v="${side}"]`); await w.click('#view menu .main'); await wait(700);
      const [b, s, W, H] = await w.evaluate(() => [document.getElementById('bar').getBoundingClientRect().toJSON(), document.getElementById('screen').getBoundingClientRect().toJSON(), innerWidth, innerHeight]);
      const at = { left: b.left <= 1 && s.left >= b.right - 1, right: b.right >= W - 1 && s.right <= b.left + 1, top: b.height <= 120 && b.width > W - 2 && s.top >= b.bottom - 1, bottom: b.height <= 120 && b.bottom >= H - 1 && s.bottom <= b.top + 1 }[side];
      assert(at, side + ' ' + JSON.stringify([b, s, W, H]));
      if (process.platform === 'darwin') assert.equal(await w.evaluate(() => document.elementFromPoint(innerWidth / 2, 10)?.id), 'drag', // the strip is drawn on a Mac only
        side + ': the top of the window moves it');
      await w.click('#b-menu'); await wait(200);
      const m = await w.locator('#moreMenu').boundingBox(); assert(m.x >= 0 && m.y >= 0 && m.x + m.width <= W + 1 && m.y + m.height <= H + 1, side + ' menu ' + JSON.stringify(m));
      if (side === 'top') await w.screenshot({ path: tmp + '/top.png' });
      await w.keyboard.press('Escape');
      n = log().length; const [x, y] = await (async () => { await w.mouse.click(s.x + s.width / 2, s.y + s.height / 2); await wait(200); const t = log().slice(n).filter(l => l[0] === 'touch'); return [t[0][3], t[0][4]]; })();
      assert(Math.abs(x - 432) < 6 && Math.abs(y - 960) < 8, side + ' tap ' + [x, y]);
    }
    ok('the toolbar on the left, at the top, at the bottom and on the right: the picture beside it, taps in place, its menu in the window; the top of the window still moves it');

    assert.deepEqual(errs, []); ok('no errors in the window');
  } catch (e) { console.log('FAIL', e); await w.screenshot({ path: tmp + '/fail.png' }).catch(() => {}); process.exitCode = 1; }
  console.log(tmp); await app.close(); fake.kill();
})();
