// THIRD_PARTY.txt and release notes, as the window takes them apart. No window.
const assert = require('assert'), fs = require('fs'), path = require('path'), ok = t => console.log('ok  ' + t);
(async () => {
  const { notices, blocks, spans } = await import('../app/ui/notices.js');
  assert.deepEqual(notices('x\n==== a 1 (MIT) https://a.b/c -- changed\n==== b 2 (MIT OR Zlib) https://d\nText\n=====\nmore\n\n==== only words\nZ'), [
    { name: 'a 1', licence: 'MIT', url: 'https://a.b/c', text: 'Text\n=====\nmore' }, { name: 'b 2', licence: 'MIT OR Zlib', url: 'https://d', text: 'Text\n=====\nmore' }, { name: 'only words', licence: '', url: '', text: 'Z' }]);
  const all = notices(fs.readFileSync(path.join(__dirname, '../THIRD_PARTY.txt'), 'utf8'));
  assert(all.length > 400, all.length); assert.deepEqual(all.filter(n => n.text.length < 100).map(n => n.name), [], 'each has its text');
  for (const n of ['idevice', 'tauri', 'scrcpy-server', 'adb', 'xterm.js', 'BezelCast', 'cssparser']) assert(all.find(x => x.name.split(' ')[0] === n)?.url, n);
  assert(all.every(n => !n.url || n.url.startsWith('https://'))); ok(all.length + ' notices, each with its text');

  assert.deepEqual(blocks("## What's Changed\r\n* AI by @x in https://github.com/a/b/pull/11\r\n  * deeper\r\n\r\n**Full Changelog**: https://github.com/a/b/compare/v1...v2"), [{ type: 'head', text: "What's Changed" }, { type: 'item', deep: 0, text: 'AI by @x in #11' }, { type: 'item', deep: 1, text: 'deeper' }]);
  assert.deepEqual(blocks('one\ntwo\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n[site](javascript:x) <img src=x onerror=y>done\n```\n# not a head\n```'), [{ type: 'text', text: 'one two' }, { type: 'table', rows: [['a', 'b'], ['1', '2']] }, { type: 'text', text: 'site done' }, { type: 'code', text: '# not a head' }]);
  assert.deepEqual(blocks(undefined), []); assert.deepEqual(spans('a **b** `c`'), [['', 'a '], ['b', 'b'], ['', ' '], ['code', 'c']]); ok('release notes as plain blocks');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
