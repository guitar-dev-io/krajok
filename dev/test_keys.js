// Sets of game controls: how they are kept, shared and chosen, and what a key does with each way to press. No window and no phone.
const assert = require('assert'), ok = t => console.log('ok  ' + t), wait = ms => new Promise(r => setTimeout(r, ms));
const quiet = { addEventListener() {} };
Object.assign(globalThis, { window: quiet, document: { ...quiet, pointerLockElement: null } });
(async () => {
  const K = await import('../app/ui/keys.js'), { Input } = await import('../app/ui/input.js');
  const jump = { type: 'tap', x: .8, y: .7, key: 'Space' };

  assert.deepEqual(K.read({}), []); assert.deepEqual(K.read({ layout: [] }), []);
  assert.deepEqual(K.read({ layout: [jump] }), [{ id: 'first', name: 'ชุดปุ่ม', apps: [], keys: [jump] }]);
  assert.deepEqual(K.read({ layout: [jump], layouts: [] }), [], 'deleted: the old one does not come back'); ok('the one layout of 1.6.4 becomes the first set');

  const bad = K.read({ layouts: [null, { id: 'a', name: '  x  y ', apps: ['a.b', 3], keys: [jump, { ...jump, x: 'left' }, { ...jump, x: 9, press: 'evil', key: '<b>' }, { type: 'stick', x: 0, y: 0, keys: ['KeyW'] }, { type: 'bomb', x: 0, y: 0 }] }, { id: 'a', name: 'again' }] });
  assert.deepEqual(bad, [{ id: 'a', name: 'x y', apps: ['a.b'], keys: [jump, { type: 'tap', x: 1, y: .7, key: null }] }]); ok('what makes no sense in the settings is left out');

  const l = []; for (const n of ['A', 'A', 'A']) l.push(K.make(l, n, [jump]));
  assert.deepEqual(l.map(s => s.name), ['A', 'A 2', 'A 3']); assert.equal(new Set(l.map(s => s.id)).size, 3);
  l[1].keys[0].x = .1; assert.equal(l[0].keys[0].x, .8); ok('names differ, and a copy is its own');
  K.give(l, l[0], 'com.game', true); K.give(l, l[2], 'com.game', true);
  assert.equal(K.forApp(l, 'com.game'), l[2]); assert.deepEqual(l[0].apps, []); assert.equal(K.forApp(l, ''), undefined);
  K.give(l, l[2], 'com.game', false); assert.equal(K.forApp(l, 'com.game'), undefined); ok('an app has one set');

  for (const p of Object.values(K.PRESETS)) { const s = K.make([], p.name, p.keys()); assert.deepEqual(s.keys, p.keys()); assert.deepEqual(K.parse(K.write(s)), { name: p.name, keys: p.keys() }); }
  l[2].apps = ['com.secret']; assert(!K.write(l[2]).includes('secret'));
  for (const t of ['', 'hello', '[]', 'null', '{"kajok":"keys","v":1}', '{"kajok":"keys","v":2,"keys":[]}', undefined]) assert.equal(K.parse(t), null); ok('shared as text and read again; other texts are refused');

  const make = keys => {
    const log = [], held = [], cv = { ...quiet };
    const i = new Input(cv, { w: 1000, h: 500 }, m => m.op === 'touch' && log.push(...m.c.map(c => [c.id, c.down])), { asShown: () => true, uhid: () => ({}), pointer: () => null, relative: () => false, onCapture() {}, onLock() {}, onHeld: () => held.push(1) });
    i.setGame(keys); return { i, log, held };
  };
  const tap = press => ({ ...jump, ...(press ? { press } : {}) });
  { const { i, log } = make([tap()]); i.control('Space', true); i.control('Space', true); assert.deepEqual(log, [[1, true]]); i.control('Space', false); i.control('Space', false); assert.deepEqual(log, [[1, true], [1, false]]); ok('hold: as long as the key is down'); }
  { const { i, log, held } = make([tap('toggle')]); i.control('Space', true); i.control('Space', false); assert.deepEqual(log, [[1, true]]); i.control('Space', true); i.control('Space', false); assert.deepEqual(log, [[1, true], [1, false]]); assert.equal(held.length, 2);
    i.control('Space', true); i.release(); assert.deepEqual(log.at(-1), [1, false]); assert.equal(i.held.size, 0); assert.equal(held.length, 4); i.control('Space', true); assert.deepEqual(log.at(-1), [1, true]); ok('toggle: down at one press, up at the next, and up when the window stops listening'); i.release(); }
  { const { i, log } = make([tap('once')]); i.control('Space', true); await wait(90); assert.deepEqual(log, [[1, true], [1, false]]); i.control('Space', false); assert.equal(log.length, 2);
    i.control('Space', true); i.control('Space', false); assert.equal(log.length, 3, 'a quick press is a whole tap too'); await wait(90); assert.equal(log.length, 4);
    i.control('Space', true); i.release(); i.control('Space', false); const n = log.length; i.control('Space', true); await wait(20); assert.equal(log.length, n + 1, 'the old timer does not lift the new finger'); await wait(70); assert.equal(log.length, n + 2); ok('once: one short tap, however long the key is down'); }
  { const { i, log } = make(['A', 'B', 'C', 'D', 'E'].map(k => ({ ...tap('toggle'), key: 'Key' + k }))); for (const k of 'ABCDE') i.control('Key' + k, true); assert.deepEqual(log.map(l => l[0]), [1, 2, 3, 4]); i.release(); assert.equal(log.filter(l => !l[1]).length, 4); ok('no more fingers than there are'); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
