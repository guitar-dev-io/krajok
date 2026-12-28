// AI control and the settings: the real `krajok-core mcp` against the whole app and the fake Android phone.
const { _electron } = require('./driver');
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path'), assert = require('assert'), rl = require('readline');
const tmp = fs.mkdtempSync('/tmp/krajokmcp-'), wait = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok  ' + t), core = path.join(__dirname, '../core/target/release/krajok-core');
const log = () => fs.readFileSync(tmp + '/adb.log', 'utf8').split('\n').slice(0, -1).map(JSON.parse);
const kiro = '{\n  // mine\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n';
(async () => {
  const start = (f, l) => { const p = spawn('python3', [__dirname + '/' + f, l], { stdio: ['ignore', 'pipe', 'inherit'] }); return new Promise(r => p.stdout.once('data', d => r([p, String(d).trim()]))); };
  const [adb, port] = await start('fake_adb.py', tmp + '/adb.log'), [ios, iport] = await start('fake_ios16.py', tmp + '/ios.log');
  await new Promise(r => { const s = net.connect(+port, '127.0.0.1', () => s.write('000etest:authorize')); s.on('data', () => { s.destroy(); r(); }); });
  fs.mkdirSync(tmp + '/.codex'); fs.mkdirSync(tmp + '/.kiro/settings', { recursive: true }); fs.writeFileSync(tmp + '/.kiro/settings/mcp.json', kiro); fs.mkdirSync(tmp + '/data'); fs.writeFileSync(tmp + '/data/settings.json', '{"lang":"th"}'); fs.writeFileSync(tmp + '/.claude.json', '{"keep":1}');
  const app = await _electron.launch({ executablePath: __dirname + '/node_modules/electron/dist/electron', args: ['--no-sandbox', path.join(__dirname, '../app')],
    env: { ...process.env, HOME: tmp, KRAJOK_HOME: tmp, CODEX_HOME: '', KIRO_HOME: '', KRAJOK_USERDATA: tmp + '/data', USBMUXD_SOCKET_ADDRESS: '127.0.0.1:' + iport, ANDROID_ADB_SERVER_PORT: port, KRAJOK_CORE: core } });
  const w = await app.firstWindow(), errs = []; for (const x of [w]) { x.on('pageerror', e => errs.push(e.message)); x.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); }
  const ai = spawn(core, ['mcp', tmp + '/data/mcp.json']), wants = new Map(); let n = 0;
  rl.createInterface({ input: ai.stdout }).on('line', l => { const m = JSON.parse(l); wants.get(m.id)(m.result ?? m); });
  const say = (method, params) => new Promise(r => { wants.set(++n, r); ai.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  const use = async (name, args = {}) => { const r = await say('tools/call', { name, arguments: args }); return { bad: r.isError, text: r.content[0].text, image: r.content[1]?.data }; };
  assert.equal((await say('initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'krajok'); assert.equal((await say('tools/list')).tools.length, 10);
  let r = await use('list_phones'); assert(r.bad && r.text.includes('not open')); ok('nothing gets in before the user allows it');

  await w.waitForSelector('.dev:has-text("Xiaomi")', { timeout: 9000 }); await w.click('#openSettings'); await w.click('#tab-ai'); await w.waitForSelector('#aiSays:has-text("ยังไม่ได้ติดตั้งใน Claude Code, Codex, Kiro")'); await wait(400);
  assert((await w.textContent('#droidFacts')).includes('5.2')); assert.equal(await w.textContent('#sVerText'), 'Kajok ' + require('../app/package.json').version); await w.screenshot({ path: tmp + '/1.png' });
  await w.click('#aiIn'); await w.waitForSelector('#aiSays:has-text("ติดตั้งแล้วใน Claude Code, Codex, Kiro")'); assert(await w.isChecked('#sAi')); await w.locator('#aiSays').scrollIntoViewIfNeeded(); await w.screenshot({ path: tmp + '/2.png' });
  assert.deepEqual(JSON.parse(fs.readFileSync(tmp + '/.claude.json')), { keep: 1, mcpServers: { krajok: { command: core, args: ['mcp', tmp + '/data/mcp.json'] } } }); assert(fs.readFileSync(tmp + '/.codex/config.toml', 'utf8').includes('[mcp_servers.krajok]')); const kt = fs.readFileSync(tmp + '/.kiro/settings/mcp.json', 'utf8'); assert(kt.includes('// mine') && kt.includes('"krajok"') && kt.includes('"other"'), kt); ok('settings, and one press adds it to the AI programs');
  await w.click('#tab-control'); await w.fill('#sScroll', '2'); await w.dispatchEvent('#sScroll', 'change'); assert.equal(await w.textContent('#oScroll'), '2×'); await w.click('#settings button.main');

  r = await use('list_phones'); let l = JSON.parse(r.text).filter(p => p.name.includes('จำลอง')); /* not a real phone that is plugged in */ assert.equal(l.length, 2); const droid = l.find(p => p.system.startsWith('Android')).id, phone = l.find(p => p.system.startsWith('iOS')).id;
  assert((await use('screenshot')).text.includes('No phone is open')); r = await use('connect_phone', { phone: droid }); assert(!r.bad && r.text.includes('can be tapped'), r.text); await wait(500);
  r = await use('screenshot'); assert.equal(r.text, '495x1100'); const jpg = Buffer.from(r.image, 'base64'); assert(jpg[0] === 0xff && jpg.length > 5000); fs.writeFileSync(tmp + '/shot.jpg', jpg); ok('list, connect, screenshot');
  let k = log().length; const since = t => log().slice(k).filter(x => x[0] === t);
  r = await use('read_screen'); assert(r.text.includes('248,550 Button [tap] "ส่ง & ปิด"'), r.text);
  assert(!(await use('tap', { x: 247.5, y: 550 })).bad); await wait(150); assert.deepEqual(since('touch').map(t => [t[1], t[3], t[4]]), [[0, 432, 960], [1, 432, 960]]); assert(await w.isVisible('#ai')); await w.screenshot({ path: tmp + '/3.png' }); ok('a tap lands where the AI saw it, and the window says so');
  assert((await use('tap', { x: 900, y: 1 })).bad); assert((await use('tap', { x: 'a' })).bad);
  k = log().length; await use('swipe', { x1: 250, y1: 900, x2: 250, y2: 200, ms: 200 }); await wait(150); let t = since('touch'); assert(t.length > 6 && t[0][1] === 0 && t.at(-1)[1] === 1 && t.at(-1)[4] < 360, JSON.stringify(t));
  k = log().length; await use('type_text', { text: 'สวัสดี' }); await use('press_button', { button: 'back' }); await use('press_button', { button: 'enter' }); await wait(150); assert.equal(since('text')[0][2], 'สวัสดี'); assert.deepEqual(since('key').map(x => x[2]), [4, 4, 66, 66]);
  k = log().length; assert((await use('list_apps', { find: 'line' })).text.startsWith('jp.naver.line.android LINE')); assert(!(await use('open_app', { id: 'jp.naver.line.android' })).bad); await wait(150); assert.equal(since('start')[0][1], 'jp.naver.line.android'); ok('swipe, text, buttons, apps');
  // the speed of the wheel
  const wheel = async () => { k = log().length; const b = await w.locator('#screen').boundingBox(); await w.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await w.mouse.wheel(0, 40); await wait(300); const t = since('touch'); return t[0][4] - t.at(-1)[4]; };
  const two = await wheel(); await w.click('#b-menu'); await w.click('#b-gear'); await w.waitForSelector('#settings[open]'); await w.click('#tab-control'); await w.fill('#sScroll', '1'); await w.dispatchEvent('#sScroll', 'change'); await w.screenshot({ path: tmp + '/4.png' }); await w.click('#settings button.main'); const one = await wheel(); assert(one > 20 && Math.abs(two / one - 2) < .1, `${two} ${one}`); ok('scroll speed');
  r = await use('connect_phone', { phone }); assert(!r.bad && r.text.includes('not tapped yet'), r.text); assert.equal(app.windows().length, 2); assert((await use('tap', { x: 5, y: 5 })).text.includes('Several phones'));
  r = await use('tap', { phone, x: 5, y: 5 }); assert(r.bad && r.text.includes('Bluetooth')); assert((await use('screenshot', { phone })).image); assert((await use('read_screen', { phone })).text.includes('Unsupported')); ok('a second phone in a window of its own; an iPhone without Bluetooth says why');
  k = log().length; await use('press_button', { phone: droid, button: 'home' }); await w.click('#aiStop'); await wait(300); r = await use('tap', { phone: droid, x: 5, y: 5 }); assert(r.bad && r.text.includes('AI control is off'), r.text); assert(!fs.existsSync(tmp + '/data/mcp.json')); await w.screenshot({ path: tmp + '/5.png' }); ok('Stop shuts the door');
  await w.click('#b-menu'); await w.click('#b-gear'); await w.click('#tab-ai'); await w.waitForSelector('#aiSays:has-text("ยังไม่ได้อนุญาต")'); await w.click('#aiOut'); await w.waitForSelector('#aiSays:has-text("ยังไม่ได้ติดตั้งใน Claude Code, Codex, Kiro")'); assert(!fs.readFileSync(tmp + '/.claude.json', 'utf8').includes('krajok')); assert.equal(fs.readFileSync(tmp + '/.kiro/settings/mcp.json', 'utf8'), kiro); ok('uninstall');
  // Kajok was moved: the entry of one program starts nothing, the other program has none and gets none
  fs.writeFileSync(tmp + '/.claude.json', JSON.stringify({ keep: 1, mcpServers: { krajok: { command: tmp + '/gone/krajok-core', args: [] } } }));
  await w.evaluate(() => host.set('ai', true)); await w.reload();
  await w.waitForSelector('#toast.on:has-text("ถูกย้ายหรือลบไปแล้ว")', { timeout: 9000 }); await w.screenshot({ path: tmp + '/6.png' }); await w.click('#toast button:has-text("แก้ให้")'); await w.waitForSelector('#toast.on:has-text("แก้แล้ว")');
  assert.equal(JSON.parse(fs.readFileSync(tmp + '/.claude.json')).mcpServers.krajok.command, core); assert(!fs.readFileSync(tmp + '/.codex/config.toml', 'utf8').includes('krajok')); ok('an AI program that lost its Kajok is told about and mended');
  assert.deepEqual(errs, []); ok('no page errors'); await app.close(); adb.kill(); ios.kill(); ai.kill(); console.log(tmp); process.exit(0);
})().catch(e => { console.error('FAIL', e); console.log(tmp); process.exit(1); });
