// Who has the mouse, and the command line. No window and no phone.
const { parse } = require('../app/args.js'), assert = require('assert'), ok = t => console.log('ok  ' + t);
const p = (...a) => { const { bad, ...r } = parse(a); return [r, bad]; };
assert.deepEqual(p('/app', '--mouse=uhid', '--keyboard=uhid'), [{ mouse: 'uhid', keyboard: 'uhid' }, []]);
assert.deepEqual(p('--mouse=sdk', '--keyboard', 'sdk'), [{ mouse: 'sdk', keyboard: 'sdk' }, []]);
assert.deepEqual([p('-M'), p('-K'), p('-MK'), p('-M', '-K')].map(r => r[0]), [{ mouse: 'uhid' }, { keyboard: 'uhid' }, { mouse: 'uhid', keyboard: 'uhid' }, { mouse: 'uhid', keyboard: 'uhid' }]);
assert.deepEqual(p('--mouse=aoa', '--mouse', '--keyboard=uhid', '--mousetrap=uhid', '-Mx', '-psn_0_1'), [{ keyboard: 'uhid' }, ['--mouse=aoa', '--mouse=']]);
assert.deepEqual(p('--mouse=uhid', '--keyboard=uhid', '--pointer-mode=direct'), [{ mouse: 'uhid', keyboard: 'uhid', pointer: 'direct' }, []]);
assert.deepEqual(p('--pointer-mode', 'relative', '--pointer-mode=uhid', '--mouse=direct'), [{ pointer: 'relative' }, ['--pointer-mode=uhid', '--mouse=direct']]);
ok('command line');
(async () => {
  const { Capture } = await import('../app/ui/capture.js'), tick = () => new Promise(r => setImmediate(r));
  const make = (o = {}) => {
    const log = [], t = { now: 0, may: true, lock: async () => c.locked(true) };
    const c = new Capture({ take: async on => { log.push(on ? 'take' : 'give'); return t.may; }, lock: () => t.lock(), unlock: () => log.push('unlock'), clean: () => log.push('clean'), changed: (on, e) => log.push(on ? 'held' : e ? 'failed' : 'free') }, { now: () => t.now, ...o });
    return { c, t, log };
  };
  const RELEASED = ['unlock', 'clean', 'give', 'free'];
  { const { c, log } = make(); await c.take(); await c.take(); assert.equal(c.state, 'held'); c.release(); c.release(); assert.deepEqual(log, ['take', 'held', ...RELEASED]); ok('taken and given back once, with everything lifted'); }
  { const { c, t, log } = make(); await c.take(); assert.equal(c.key('Escape', true), 'host'); assert.equal(c.state, 'free'); assert.equal(c.key('Escape', false), null);
    t.now = 200; assert.equal(c.key('Escape', true), 'host'); t.now = 900; assert.equal(c.key('Escape', true, true), 'host'); assert.equal(c.key('Escape', true), null); assert.deepEqual(log.slice(2), RELEASED); ok('Esc gives it back and does not reach the phone'); }
  { const { c, t, log } = make(); await c.take(); c.locked(false); assert.equal(c.state, 'free'); assert.equal(c.key('Escape', true), 'host'); assert.deepEqual(log.slice(2), RELEASED); ok('the browser ends the lock by itself'); }
  { const { c } = make(); c.key('AltLeft', true); c.key('AltLeft', true, true); assert.equal(c.state, 'free'); assert.equal(c.key('AltLeft', false), 'host'); await tick(); assert.equal(c.state, 'held'); c.key('MetaLeft', true); c.key('MetaLeft', false); assert.equal(c.state, 'free'); ok('Alt or Command alone toggles'); }
  { const { c } = make(); c.key('AltLeft', true); assert.equal(c.key('KeyA', true), 'host'); c.key('AltLeft', false); c.key('AltLeft', true); c.key('MetaLeft', true); c.key('MetaLeft', false); c.key('AltLeft', false); await tick(); assert.equal(c.state, 'free');
    assert.equal(c.key('KeyA', true), null); assert.equal(c.key('AltRight', true), null); ok('with another key it does not, and AltGr is a key for letters'); }
  { const { c } = make({ mac: true }); await c.take(); c.key('MetaLeft', true); assert.equal(c.key('KeyC', true), 'ctrl'); c.key('MetaLeft', false); assert.equal(c.state, 'held'); c.key('AltRight', true); c.key('AltRight', false); assert.equal(c.state, 'free'); ok('Command and a letter on a Mac'); }
  { const { c } = make(); c.key('AltLeft', true); c.release(); c.key('AltLeft', false); await tick(); assert.equal(c.state, 'free'); assert.equal(c.key('KeyA', true), null); ok('Alt+Tab to another window'); }
  { const { c, t, log } = make(); t.may = false; await c.take(); assert.equal(c.state, 'free'); t.may = true; t.lock = async () => { throw new Error('no'); }; await c.take(); assert.equal(c.state, 'free'); assert.equal(log.filter(l => l === 'failed').length, 2); t.lock = async () => c.locked(true); await c.take(); assert(c.held); ok('a refusal leaves it free, and it can be tried again'); }
  { const { c, t, log } = make(); let go; t.lock = () => new Promise(r => { go = r; }); const w = c.take(); await tick(); c.release(); const n = log.length; c.locked(true); go(); await w; assert.equal(c.state, 'free'); assert(log.slice(n).includes('unlock') && !log.includes('held')); ok('a lock that comes too late is given up'); }
  { const { c, t } = make(); let go; t.lock = () => new Promise(r => { go = r; }); const w = c.take(); await tick(); c.release(); t.lock = async () => c.locked(true); await c.take(); go(); await w; assert(c.held); ok('an old answer does not end a new lock'); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
