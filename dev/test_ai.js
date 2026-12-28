// The entries in other programs' settings: nothing else in those files may change.
const { clients, status, gone, install, remove, door } = require('../app/ai.js');
const fs = require('fs'), path = require('path'), net = require('net'), assert = require('assert');
const h = fs.mkdtempSync('/tmp/krajokai-'), p = (...a) => path.join(h, ...a);
assert.deepEqual(clients(h, {}, 'darwin'), []);
fs.mkdirSync(p('Library/Application Support/Claude'), { recursive: true }); fs.mkdirSync(p('.codex'));
const claude = { big: [1, { a: 'ก' }], mcpServers: { other: { command: 'x' } } }, code = 'model = "x"\n\n[mcp_servers.other]\ncommand = "y"\n\n[mcp_servers.krajok]\ncommand = "/old"\n[mcp_servers.krajok.env]\nA = "[1]"\n\n[tui]\na = 1 # keep\n';
fs.writeFileSync(p('real.json'), JSON.stringify(claude), { mode: 0o600 }); fs.symlinkSync(p('real.json'), p('.claude.json')); fs.writeFileSync(p('.codex/config.toml'), code);
const l = clients(h, {}, 'darwin'), cmd = '/Applications/Kra"jok.app/core', args = ['mcp', '/a b/mcp.json'], st = () => status(l, cmd, args).map(s => s.state);
assert.deepEqual(st(), ['off', 'off', 'old']); assert.deepEqual(l.map(gone), [false, false, true]);
for (const c of l) { assert.equal(c.as.command(c.as.put('', cmd, args)), cmd); assert.equal(c.as.command(c.as.put('', process.execPath, args)), process.execPath); }
assert.deepEqual(install(l, cmd, args), []); assert.deepEqual(st(), ['on', 'on', 'on']);
assert(fs.lstatSync(p('.claude.json')).isSymbolicLink()); assert.equal(fs.statSync(p('real.json')).mode & 0o777, 0o600);
let j = JSON.parse(fs.readFileSync(p('.claude.json'))); assert.deepEqual(j.mcpServers.krajok, { command: cmd, args }); delete j.mcpServers.krajok; assert.deepEqual(j, claude);
const t = fs.readFileSync(p('.codex/config.toml'), 'utf8'); fs.writeFileSync(p('t.toml'), t);
const o = JSON.parse(require('child_process').execFileSync('python3', ['-c', 'import tomllib,json,sys;print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))))', p('t.toml')]));
assert.deepEqual(o, { model: 'x', mcp_servers: { other: { command: 'y' }, krajok: { command: cmd, args } }, tui: { a: 1 } }); assert(t.includes('# keep'));
assert.deepEqual(remove(l), []); assert.deepEqual(st(), ['off', 'off', 'off']); assert.deepEqual(JSON.parse(fs.readFileSync(p('.claude.json'))), claude); assert(!fs.readFileSync(p('.codex/config.toml'), 'utf8').includes('krajok'));
fs.writeFileSync(p('.claude.json'), '{ broken'); assert.equal(install(l, cmd, args).length, 1); assert.equal(fs.readFileSync(p('.claude.json'), 'utf8'), '{ broken'); assert.equal(st()[1], 'bad');
// Kiro: comments and every other character stay (dev/jsonc.json is also read by the test in desktop/src/ai.rs)
fs.mkdirSync(p('.kiro')); const k = clients(h, {}, 'darwin').filter(c => c.name === 'Kiro'), as = k[0].as, cases = require('./jsonc.json'), seen = s => (s.match(/keep/g) || []).length;
assert.deepEqual(install(k, cmd, args), []); assert.deepEqual(JSON.parse(fs.readFileSync(p('.kiro/settings/mcp.json'))), { mcpServers: { krajok: { command: cmd, args } } }); // no folder `settings` before
const rest = s => { const o = as.get(s); if (o.mcpServers) { delete o.mcpServers.krajok; if (!Object.keys(o.mcpServers).length) delete o.mcpServers; } return o; };
for (const c of cases) {
  const on = as.put(c, cmd, args), off = as.drop(on);
  assert.equal(as.state(on, cmd, args), 'on', on); assert.equal(as.command(on), cmd); assert.equal(as.state(off), 'off', off);
  assert.deepEqual(rest(on), rest(c)); assert.deepEqual(rest(off), rest(c)); assert.equal(seen(on), seen(c), on); assert.equal(seen(off), seen(c), off);
}
assert.equal(as.drop(as.put(cases[0], cmd, args)), cases[0]); assert.deepEqual(as.get(as.put(cases[1], cmd, args)).mcpServers.krajok.autoApprove, ['screenshot']);
for (const bad of ['{ broken', '{"mcpServers": []}', '[]', '{} /* open']) assert.throws(() => as.put(bad, cmd, args), bad);
assert.equal(clients(h, { KIRO_HOME: p('.codex') }, 'darwin').find(c => c.name === 'Kiro').file, p('.codex/settings/mcp.json'));
(async () => {
  const d = door(p('u/mcp.json'), async (t, a) => ({ text: t + a.x })); await d.open(); const at = JSON.parse(fs.readFileSync(p('u/mcp.json'))); assert.equal(fs.statSync(p('u/mcp.json')).mode & 0o777, 0o600);
  const say = s => new Promise(r => { let b = ''; const c = net.connect(at.port, '127.0.0.1', () => c.write(s)); c.on('data', x => { b += x; }); c.on('close', () => r(b)); });
  assert.equal(await say(JSON.stringify({ token: at.token, tool: 'a', args: { x: 1 } }) + '\n'), '{"text":"a1"}\n'); assert.equal(await say('{"token":"no","tool":"a"}\n'), ''); assert.equal(await say('GET / HTTP/1.1\r\n\r\n'), '');
  d.close(); assert(!fs.existsSync(p('u/mcp.json'))); console.log('ok  settings of other programs, and the door');
})();
