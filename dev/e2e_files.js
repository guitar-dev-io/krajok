// Files dropped on the window and the phone's notifications on this computer, against the fake Android phone.
const { _electron, tauri } = require('./driver');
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
  let outbox = '';
  const toast = () => w.textContent('#toast');
  const until = async (f, what, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(150)) if (await f()) return; throw new Error('not in time: ' + what); };
  try {
    await tell('test:authorize'); await w.waitForSelector('.dev .go:not([disabled])', { timeout: 9000 });
    await w.click('.dev .go'); await w.waitForSelector('body.live', { timeout: 20000 }); await wait(1500);

    // a file: into Download, named safely, and the gallery told
    const doc = path.join(tmp, "รูป 'ทดสอบ'.jpg"); fs.writeFileSync(doc, Buffer.alloc(150000, 7)); fs.utimesSync(doc, 1600000000, 1600000000);
    let n = log().length; await w.evaluate(f => krajok.sendFile(f, f.split('/').pop()), doc);
    await until(async () => (await toast()).includes('ไปที่ /sdcard/Download ในมือถือแล้ว'), 'sent');
    const push = log().slice(n).find(l => l[0] === 'push'); assert.deepEqual(push.slice(1), ['/sdcard/Download/รูป _ทดสอบ_.jpg,33188', 150000]);
    assert.deepEqual(log().slice(n).find(l => l[0] === 'time'), ['time', 1600000000]);
    assert(log().slice(n).some(l => l[0] === 'exec' && l[1].includes("MEDIA_SCANNER_SCAN_FILE -d 'file:///sdcard/Download/รูป _ทดสอบ_.jpg'")));
    ok('a file goes to Download, its name made safe for the shell, and the gallery is told');
    // where things go, as chosen in the settings: a folder on the phone, and one for the captures
    await w.click('#b-menu'); await w.click('#b-gear'); await w.waitForSelector('#settings[open]'); await w.click('#tab-files');
    await until(async () => (await w.textContent('#pShot')).endsWith('Krajok'), 'the folder for captures'); assert(await w.isHidden('#pShotBack'));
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
    // a large one tells how much of it went; it is read as it goes
    const big = path.join(tmp, 'big.bin'); fs.closeSync(fs.openSync(big, 'w')); fs.truncateSync(big, 3e9);
    await w.evaluate(() => { window.said = []; new MutationObserver(() => said.push(document.querySelector('#toast span')?.textContent)).observe(document.getElementById('toast'), { childList: true, subtree: true }); });
    n = log().length; await w.evaluate(f => krajok.sendFile(f, 'big.bin'), big); await until(async () => (await toast()).includes('ส่ง big.bin ไปที่'), 'the large one', 60000);
    const pc = (await w.evaluate(() => said)).map(t => +/กำลังส่ง big\.bin (\d+)%/.exec(t)?.[1]).filter(x => x >= 0); assert(pc.length > 1 && pc.every((x, i) => !i || x >= pc[i - 1]), JSON.stringify(pc)); assert.equal(log().slice(n).find(l => l[0] === 'push')[2], 3e9); fs.rmSync(big);
    ok(`a file of 3 GB goes too, and the window tells how much of it went (${pc.length} times)`);
    // commands that the user types
    const slow = w.evaluate(() => krajok.call('shell', { text: 'forever' }));
    await w.click('#b-menu'); await w.click('#b-cmd'); await w.waitForSelector('#shell[open]'); const type = async c => { await w.fill('#shCmd', c); await w.click('#shRun'); await until(() => w.evaluate(() => !document.getElementById('shRun').disabled), c); return [await w.evaluate(() => document.getElementById('shOut').value), await w.textContent('#shEnd')]; };
    assert.deepEqual(await type('adb shell wm size'), ['Physical size: 1080x2400', 'เสร็จแล้ว']); assert.deepEqual(await type("echo 'a b'; exit 3"), ['a b', 'จบด้วยรหัส 3']); assert((await type('adb install x.apk'))[1].includes('adb shell'));
    { const [o, e] = await type('flood'); assert(o.length === 256 << 10 && e.includes('256 KB')); } assert.deepEqual(log().filter(l => l[0] === 'typed' && l[2] !== 'forever').map(l => l[2]), ['wm size', "echo 'a b'; exit 3", 'flood']);
    await w.fill('#shCmd', 'wm size'); await w.click('#shSave'); await w.click('#shSave'); assert.equal(await w.evaluate(() => document.querySelectorAll('#shSaved span').length), 1); assert.deepEqual(JSON.parse(fs.readFileSync(tmp + '/settings.json', 'utf8')).cmds, ['wm size']);
    await w.click('#shSaved span .quiet'); assert.equal(await w.evaluate(() => document.querySelectorAll('#shSaved span').length), 0); await w.click('#shell menu button[value=ok]'); ok('a typed command: its answer, its code, what is too long, and what is not for the phone');
    { const r = await slow; assert.deepEqual(r, { out: 'first', code: null, cut: 'time' }); await until(() => log().some(l => l[0] === 'hung up'), 'hung up'); } ok('one that does not end is left after 30 seconds, with what it said');
    // a folder is not sent
    await w.evaluate(f => krajok.sendFile(f, 'x'), tmp); await until(async () => (await toast()).includes('ส่งได้เฉพาะไฟล์'), 'folder'); ok('a folder is refused');
    // held over the window: it says where it goes. An app has two places, to be installed or to be kept
    const hold = (type, files, at, mime = '') => w.evaluate(([type, files, at, mime]) => {
      const e = new Event(type, { bubbles: true, cancelable: true }), box = document.getElementById('stageBox').getBoundingClientRect(), l = files.map(p => ({ path: p, name: p.split('/').pop() }));
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], items: mime ? [{ kind: 'file', type: mime }] : [], files: l, dropEffect: 'none' } });
      e.clientX = box.left + 20; e.clientY = box.top + box.height * at; document.getElementById('screen').dispatchEvent(e);
      return [...document.querySelectorAll('.dropping #drops .zone')].map(z => z.firstChild.textContent + (z.classList.contains('hot') ? ' *' : ''));
    }, [type, files, at, mime]);
    assert.deepEqual(await hold('dragover', ['/x/a.txt'], .5), ['วางเพื่อเก็บไว้ในมือถือ']);
    assert.deepEqual(await hold('dragover', ['/x/game.apk'], .2), ['วางตรงนี้เพื่อติดตั้ง *', 'วางตรงนี้เพื่อเก็บเป็นไฟล์']);
    assert.deepEqual(await hold('dragover', [], .8, 'application/vnd.android.package-archive'), ['วางตรงนี้เพื่อติดตั้ง', 'วางตรงนี้เพื่อเก็บเป็นไฟล์ *']); // Electron tells the kind, not the name
    await w.screenshot({ path: tmp + '/zones.png' });
    assert.deepEqual(await hold('dragleave', [], 0), []); ok('a file held over the window shows where it goes; an app has two places');
    if (tauri) { // the page of Electron cannot be told a path: there the drop itself is for the hand
      n = log().length; await hold('dragover', [apk], .2); await hold('drop', [apk], .2); await until(() => log().slice(n).some(l => l[0] === 'apk'), 'installed from its place');
      await until(async () => (await toast()).includes('ติดตั้ง game.apk แล้ว'), 'said'); n = log().length;
      await hold('dragover', [apk], .8); await hold('drop', [apk], .8); await until(() => log().slice(n).some(l => l[0] === 'push' && l[1].includes('/game.apk,')), 'kept'); assert(!log().slice(n).some(l => l[0] === 'apk'));
      await until(async () => (await toast()).includes('ส่ง game.apk ไปที่'), 'said'); n = log().length;
      await hold('drop', [apk], .2); await w.waitForSelector('#dropAsk[open]'); assert.equal(await w.textContent('#dropWhat'), 'game.apk'); await w.click('#dropAsk button[value=""]'); await wait(300); assert(!log().slice(n).some(l => ['apk', 'push'].includes(l[0])));
      await hold('drop', [apk], .2); await w.waitForSelector('#dropAsk[open]'); await w.click('#dropAsk button[value=keep]'); await until(() => log().slice(n).some(l => l[0] === 'push'), 'kept after the question'); await until(async () => (await toast()).includes('ส่ง game.apk ไปที่'), 'said');
      ok('an .apk dropped on “install” is installed, on “keep” it is a file; where the place was not shown it is asked');
    } else {
      n = log().length; await w.evaluate(f => krajok.sendFile(f, 'game.apk', true), apk); await until(() => log().slice(n).some(l => l[0] === 'push' && l[1].includes('game.apk')), 'kept'); ok('an .apk kept as a file');
    }

    // picked in the list of apps: asked the same
    if (tauri) await w.evaluate(f => { host.pick = async () => f; }, apk); else await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, apk);
    for (const [way, got] of [['install', 'apk'], ['keep', 'push'], ['', '']]) {
      n = log().length; await w.click('#b-list'); await w.waitForSelector('#appRows .tile'); await w.click('#appInstall'); await w.waitForSelector('#dropAsk[open]'); assert.equal(await w.textContent('#dropWhat'), 'game.apk');
      await w.click(`#dropAsk button[value="${way}"]`); if (got) await until(() => log().slice(n).some(l => l[0] === got && (got === 'apk' || l[1].includes('/game.apk,'))), way); else await wait(400);
      assert(!log().slice(n).some(l => ['apk', 'push'].includes(l[0]) && l[0] !== got && !String(l[1]).includes('/data/local/tmp')), way + ': nothing else'); assert.equal(await w.evaluate(() => document.getElementById('apps').open), !way);
      if (!way) await w.keyboard.press('Escape'); else await until(async () => (await toast()).includes(way === 'keep' ? 'ส่ง game.apk ไปที่' : 'ติดตั้ง game.apk แล้ว'), 'said');
    }
    ok('an .apk picked in the list of apps: installed, kept as a file, or neither');

    // the phone's files: seen by folder, dragged out, saved, dropped into
    for (const f of ['/sdcard/Download/old.pdf|1234|1500000000', '/sdcard/Download/new pic.jpg|300000|1700000000', '/sdcard/Download/a:b?.txt|5|1600000000', '/sdcard/Download/film.mp4|6000000000|1650000000', '/sdcard/Download/งาน/x.txt|3|1600000000', '/sdcard/Download/slow.bin|60000000|1400000000']) await tell('test:file:' + f);
    await w.click('#b-menu'); await w.click('#b-files'); await w.waitForSelector('#phoneFiles[open]');
    const names = () => w.evaluate(() => [...document.querySelectorAll('#fRows .file span')].map(e => e.textContent));
    await until(async () => (await names()).length === 6, 'listed'); assert.deepEqual(await names(), ['งาน', 'new pic.jpg', 'film.mp4', 'a:b?.txt', 'old.pdf', 'slow.bin']);
    assert((await w.textContent('#fRows [data-name="film.mp4"]')).includes('6.00 GB')); assert.deepEqual(log().filter(l => l[0] === 'list').pop(), ['list', '/sdcard/Download/', 'v2']); await w.screenshot({ path: tmp + '/files.png' });
    await w.click('#fRows [data-name="งาน"]'); await until(async () => (await names())[0] === 'x.txt', 'into a folder'); await w.click('#fUp'); await until(async () => (await names()).length === 6, 'and back');
    await tell('test:may ls 0'); await w.click('#fAgain'); await until(() => log().some(l => l[0] === 'list' && l[2] === 'v1'), 'the older way'); await until(async () => (await names()).length === 6, 'listed the older way'); await tell('test:may ls 1');
    ok('the files on the phone: folders first, then the newest; also as an older Android lists them');
    if (!tauri) await app.evaluate(({ BrowserWindow }) => { const c = BrowserWindow.getAllWindows()[0].webContents; globalThis.drags = []; c.startDrag = d => globalThis.drags.push([d.files || d.file, d.icon.getSize().height]); });
    const drags = () => (tauri ? app.ask({ do: 'drags' }) : app.evaluate(() => globalThis.drags)), drag = name => w.evaluate(n => document.querySelector(`#fRows [data-name="${n}"]`).dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true })), name);
    await drag('new pic.jpg'); await until(async () => (await drags()).length === 1, 'dragged'); const out = (await drags())[0][0];
    assert.equal(path.basename(out), 'new pic.jpg'); assert(out.includes('Krajok-files-')); assert.equal(fs.readFileSync(out, 'latin1'), '300000'.repeat(60000).slice(0, 300000)); assert.equal(Math.round(fs.statSync(out).mtimeMs / 1000), 1700000000);
    n = log().length; await drag('new pic.jpg'); await until(async () => (await drags()).length === 2, 'again'); assert(!log().slice(n).some(l => l[0] === 'take'), 'taken once');
    await w.click('#fRows [data-name="a:b?.txt"]'); await w.evaluate(() => document.querySelector('#fRows [data-name="old.pdf"]').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })));
    await drag('old.pdf'); await until(async () => (await drags()).length === 3, 'two at once'); assert.deepEqual((await drags())[2][0].map(f => path.basename(f)), ['a_b_.txt', 'old.pdf']);
    await w.evaluate(() => host.drag('/etc/passwd', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')); await wait(150); assert.equal((await drags()).length, 3, 'nothing else of the computer');
    ok('a file, or several, dragged out: taken from the phone first, once, with its name and time');
    await w.evaluate(() => { document.querySelector('#fRows [data-name="slow.bin"]').dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true })); dispatchEvent(new Event('pointerup')); });
    await until(async () => /กำลังนำ slow\.bin มาที่คอม [1-9]\d*%/.test(await w.textContent('#fSay')), 'its progress'); await w.click('#fSay button'); await until(async () => (await w.textContent('#fSay')).includes('ยกเลิกแล้ว'), 'stopped');
    const box = outbox = path.dirname(path.dirname(out)); assert(!fs.readdirSync(box, { recursive: true }).some(f => String(f).endsWith('.part')), 'nothing left of it');
    await w.click('#fRows [data-name="slow.bin"]'); await w.evaluate(() => { document.querySelector('#fRows [data-name="a:b?.txt"]').dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true })); });
    await until(async () => (await drags()).length === 4, 'one that waited');
    ok('one on its way tells how much came, and can be stopped');
    const saved = path.join(tmp, 'saved'); for (let i = 0; i < 2; i++) { await w.click('#fRows [data-name="old.pdf"]'); await w.evaluate(d => krajok.saveFiles(d), saved); }
    assert.deepEqual(fs.readdirSync(saved).sort(), ['old 2.pdf', 'old.pdf']); assert((await w.textContent('#fSay')).includes('บันทึก old.pdf แล้ว')); ok('saved in a folder; a file that is there stays');
    await tell('test:file:/sdcard/Download/gone.txt|0|1'); // an empty one comes too
    await w.click('#fAgain'); await until(async () => (await names()).includes('gone.txt'), 'read again'); await w.click('#fRows [data-name="gone.txt"]'); await w.evaluate(d => krajok.saveFiles(d), saved); assert.equal(fs.statSync(saved + '/gone.txt').size, 0);
    if (tauri) { await w.click('#fPlaces [data-dir="/sdcard/Pictures"]'); n = log().length; await hold('dragover', [doc], .5); assert(await w.evaluate(() => document.getElementById('phoneFiles').classList.contains('takes') && !document.documentElement.classList.contains('dropping'))); await wait(100);
      await w.evaluate(() => { const real = Date.now; Date.now = () => real() + 61000; }); await hold('drop', [doc], .5); await until(() => log().slice(n).some(l => l[0] === 'push' && l[1].startsWith('/sdcard/Pictures/')), 'into the folder that is open'); ok('a file dropped on it goes into the folder that is open'); }
    await w.click('#phoneFiles header button[value=cancel]'); assert(!await w.evaluate(() => document.getElementById('phoneFiles').open));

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
  console.log(tmp); await app.close(); if (outbox) try { await until(() => !fs.existsSync(outbox), 'what waited is thrown away at the end'); ok('what was taken to be dragged is gone when the app ends'); } catch (e) { console.log('FAIL', e.message); process.exitCode = 1; } fake.kill();
})();
