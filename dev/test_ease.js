// When the quality goes down and up again. Seconds are made up; no window and no phone.
const assert = require('assert'), ok = t => console.log('ok  ' + t);
(async () => {
  const { Ease } = await import('../app/ui/ease.js');
  const high = { size: 1440, mbps: 16 }, SLOW = { fps: 20, lag: 900 }, GOOD = { fps: 60, lag: 10 }, STILL = { fps: 0, lag: 0 }, SO = { fps: 60, lag: 400 };
  const make = (base = high) => { const e = new Ease(); return { e, run: (net, n, may) => { const l = []; for (let i = 1; i <= n; i++) { const r = e.tick(net, { ...base, ...e.now }, may); if (r) { l.push(r + i); e.again(); } } return l; } }; };

  { const { e, run } = make(); assert.deepEqual(run(SLOW, 3), []); run(GOOD, 1); assert.deepEqual(run(SLOW, 4), ['down4']); assert.deepEqual(e.now, { size: 1080, mbps: 8 }); assert.deepEqual(run(SLOW, 4), ['down4']); assert.deepEqual(e.now, { size: 720, mbps: 4 });
    assert.deepEqual(run(GOOD, 40), ['up20', 'up40']); assert.equal(e.now, null); assert.deepEqual(run(GOOD, 500), []); ok('down by steps, up by the same, and never over what was chosen'); }
  { const { e, run } = make(); run(SLOW, 40); assert.deepEqual(e.now, { size: 480, mbps: 1.5 }); assert.equal(e.steps.length, 4); ok('not below the last step'); }
  { const { e, run } = make({ size: 0, mbps: 0 }); run(SLOW, 4); assert.deepEqual(e.now, { size: 1080, mbps: 8 }); run(GOOD, 20); assert.equal(e.now, null); ok('without a profile too'); }
  { const { run } = make(); run(SLOW, 4); assert.deepEqual(run(STILL, 300), []); assert.deepEqual(run(GOOD, 10), []); run(STILL, 5); assert.deepEqual(run(GOOD, 10), ['up10']); ok('a still picture proves nothing and forgets nothing'); }
  { const { run } = make(); run(SLOW, 4); run(GOOD, 19); assert.deepEqual(run(SO, 60), []); assert.deepEqual(run(GOOD, 20), ['up20']); ok('a little behind: neither'); }
  { const { run } = make(); run(SLOW, 4); assert.deepEqual(run(GOOD, 60, false), []); assert.deepEqual(run(GOOD, 1), ['up1']); assert.deepEqual(run(SLOW, 4, false), ['down4']); ok('up waits for a quiet moment, down does not'); }
  { const { e, run } = make(); run(SLOW, 4); for (const wait of [20, 40, 80, 160, 320, 600, 600]) { assert.deepEqual(run(GOOD, wait), ['up' + wait]); run(SLOW, 4); }
    run(GOOD, 600); run(GOOD, 121); run(SLOW, 4); assert.deepEqual(run(GOOD, 20), ['up20']); run(SLOW, 4); e.fresh(); assert.deepEqual(run(GOOD, 20), ['up20']); ok('too early: the next time takes twice as long, until one step up holds'); }
  { const { e, run } = make(); run(SLOW, 4); e.reset(); assert.equal(e.now, null); assert.deepEqual(run(GOOD, 100), []); ok('another choice starts over'); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
