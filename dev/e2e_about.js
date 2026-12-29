// The pages about Kajok: its version and licence, credits, all licences, and the dialog about a newer version. GitHub's answer is made up.
const kajok = require('./driver');
const fs = require('fs'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync('/tmp/krajokabout-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t);
(async () => {
  fs.writeFileSync(tmp + '/settings.json', JSON.stringify({ lang: process.env.KAJOK_LANG || 'th' })); const th = !process.env.KAJOK_LANG;
  const app = await kajok.launch({ env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, KRAJOK_USERDATA: tmp, USBMUXD_SOCKET_ADDRESS: '127.0.0.1:1', ANDROID_ADB_SERVER_PORT: '1', KRAJOK_CORE: path.join(__dirname, '../core/target/release/krajok-core') } });
  const w = await app.firstWindow(), errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  try {
    await w.waitForSelector('#openSettings'); await w.click('#openSettings'); await w.click('#tab-about'); await w.waitForFunction(() => /\d\.\d/.test(document.getElementById('abVer').textContent));
    assert(await w.locator('.credit').count() >= 10); await w.screenshot({ path: tmp + '/about.png' });
    await w.click('#abOwn summary'); await w.waitForFunction(() => /^MIT License/.test(document.getElementById('abLicence').textContent)); await w.click('#abOwn summary'); ok('version, credits, and the licence of Kajok');
    await w.click('#abLibs > summary'); await w.waitForFunction(() => document.querySelectorAll('#abList details').length > 400); await w.fill('#abFind', 'tauri 2'); await w.waitForFunction(() => document.querySelectorAll('#abList details').length === 1);
    await w.press('#abFind', 'Enter'); assert(await w.isVisible('#abList summary'), 'Enter does not close the settings'); await w.click('#abList summary'); await w.waitForFunction(() => /Permission is hereby granted|MIT/.test(document.querySelector('#abList pre')?.textContent)); await w.locator('#abList').scrollIntoViewIfNeeded(); await w.screenshot({ path: tmp + '/libs.png' }); ok('every licence, found by name');

    await w.evaluate(() => { window.asked = []; window.reply = { current: '1.6.4', version: '1.6.4', newer: false, devName: 'dev', notes: "## What's Changed\n* AI control can be added to **Kiro** by @x in https://github.com/a/b/pull/11\n* <img src=x onerror=\"window.bad=1\">ไทย\n\n| a | b |\n|---|---|\n| 1 | 2 |" }; const h = window.host, own = { update: async () => { if (window.reply instanceof Error) throw window.reply; return window.reply; }, getUpdate: async () => { asked.push('get'); }, link: async k => { asked.push(k); } }; for (const [k, f] of Object.entries(own)) h[k] = f; });
    await w.click('#abUpdate'); await w.waitForSelector('#update[open]'); await w.waitForFunction(() => document.querySelectorAll('#upNotes .item').length === 2);
    assert.equal(await w.textContent('#upTitle'), th ? 'ใช้รุ่นล่าสุดอยู่แล้ว' : 'No updates are available'); assert.equal(await w.textContent('#upNotes .item'), '•AI control can be added to Kiro by @x in #11'.slice(1)); assert.equal(await w.evaluate(() => document.querySelectorAll('#upNotes img').length + (window.bad || 0)), 0); assert((await w.textContent('#upNotes')).includes('ไทย'), 'notes stay as they were written');
    await w.click('#upAll'); assert.deepEqual(await w.evaluate(() => asked), ['releases']); await w.screenshot({ path: tmp + '/latest.png' }); ok('nothing newer: said so, with the notes of the latest');
    await w.evaluate(() => { window.reply = new Error('GitHub ตอบ 500'); }); await w.click('#upGo'); await w.waitForFunction(t => document.getElementById('upTitle').textContent === t, th ? 'ตรวจหาอัปเดตไม่ได้' : 'Could not check for updates'); assert(await w.isHidden('#upNotes')); ok('GitHub cannot be asked');
    await w.evaluate(() => { window.reply = { current: '1.6.4', version: '1.7.0', newer: true, devName: 'dev', notes: '' }; }); await w.click('#upGo'); await w.waitForFunction(t => document.getElementById('upGo').textContent === t, th ? 'ดาวน์โหลด' : 'Download'); await w.screenshot({ path: tmp + '/newer.png' });
    await w.click('#upGo'); await wait(100); assert.deepEqual(await w.evaluate(() => asked), ['releases', 'get']); assert(!await w.evaluate(() => document.getElementById('update').open)); ok('a newer one is downloaded only when asked');
    // where updates come from: written before GitHub is asked, the same in both places
    await w.evaluate(() => { window.order = []; const set = window.host.set; window.host.set = async (k, v) => { await set(k, v); order.push(k + '=' + v); }; window.host.update = async () => { order.push('asked'); return { ...window.reply, channel: 'dev', current: '1.7.0-rc.1 (build 50)', version: 'dev 49', newer: false, ahead: true, notes: '* one' }; }; });
    await w.click('#abUpdate'); await w.click('#upFrom .pick [data-v=dev]'); await w.waitForFunction(() => order.at(-1) === 'asked' && order.includes('channel=dev')); await w.waitForFunction(t => document.getElementById('upTitle').textContent === t, th ? 'รุ่นที่ใช้อยู่ใหม่กว่าในช่องทางนี้' : 'You have a newer version than this channel');
    assert.deepEqual((await w.evaluate(() => order)).slice(-2), ['channel=dev', 'asked']); assert(await w.isVisible('#upWhich')); await w.screenshot({ path: tmp + '/channel.png' });
    await w.click('#update menu button[value=""]'); await w.click('#tab-general'); assert.equal(await w.inputValue('#sChannel'), 'dev'); await w.screenshot({ path: tmp + '/general.png' });
    await w.click('label:has(#sChannel) .pick [data-v=beta]'); await wait(200); assert.equal(JSON.parse(fs.readFileSync(tmp + '/settings.json')).channel, 'beta'); ok('updates from Releases, Beta or Dev');
    assert.deepEqual(errs, []); ok('no errors on the page');
  } finally { console.log('    ' + tmp); await app.close(); }
})().then(() => process.exit(0), e => { console.error('FAIL', e); process.exit(1); });
