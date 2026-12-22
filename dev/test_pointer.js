// Where a click lands, and what a click is on each phone. No window and no phone: the numbers only.
const assert = require('assert'), ok = t => console.log('ok  ' + t), near = (a, b, d = 1e-9) => assert(a && a.every((v, i) => Math.abs(v - b[i]) <= d), `${a} is not ${b}`);
(async () => {
  const { lies, place, turned } = await import('../app/ui/map.js'), { pointerOf, stateOf } = await import('../app/ui/pointer.js');
  const box = (left, top, width, height) => ({ left, top, width, height });
  const FIVE = [[.5, .5], [0, 0], [1, 0], [0, 1], [1, 1]];
  // the same place on the phone, whatever the size of the window, its place on the desktop, the density and the zoom
  for (const [w, h] of [[1080, 2400], [2400, 1080], [750, 1334], [864, 1920]]) for (const k of [.11, .25, .5, 1 / 3, 1.7]) for (const [l, t] of [[0, 0], [13.5, 7.25], [-400, 31]])
    for (const [x, y] of FIVE) near(place(box(l, t, w * k, h * k), w, h, l + x * w * k, t + y * h * k), [x, y]);
  ok('middle and corners, for any size, place and density, upright and wide');
  // a box of another shape has bars, and nothing is sent from them
  assert.deepEqual(lies(box(0, 0, 1000, 500), 500, 1000), box(375, 0, 250, 500));
  assert.equal(place(box(0, 0, 1000, 500), 500, 1000, 100, 250), null); near(place(box(0, 0, 1000, 500), 500, 1000, 375, 500), [0, 1]); near(place(box(0, 0, 1000, 500), 500, 1000, 500, 250), [.5, .5]);
  assert.equal(place(box(0, 0, 500, 1000), 1000, 500, 250, 100), null); near(place(box(0, 0, 500, 1000), 1000, 500, 250, 500), [.5, .5]);
  near(place(box(0, 0, 1000, 500), 500, 1000, 100, 250, true), [0, .5]); near(place(box(0, 0, 1000, 500), 500, 1000, 900, 900, true), [1, 1]);
  ok('black bars: no press starts there, and a finger that is down stays at the edge');
  assert.equal(place(box(0, 0, 0, 0), 100, 100, 0, 0), null); assert.equal(place(box(0, 0, 10, 10), 100, 100, NaN, 0), null); near(place(box(0, 0, 100, 200), 100, 200, 100.6, 10), [1, .05]);
  ok('no picture, no number, and the last pixel at the edge');
  // turned by the window: the corner that the user sees is the right corner of what was sent
  assert.deepEqual([0, 90, 180, 270].map(r => turned(r, 0, 0)), [[0, 0], [0, 1], [1, 1], [1, 0]]);
  for (const r of [90, 180, 270]) near(turned(360 - r, ...turned(r, .2, .7)), [.2, .7]);
  ok('a turned picture');

  const droid = pointer => ({ os: 'android', caps: { touch: true }, input: { pointer } }), ios = touch => ({ os: undefined, caps: { touch } });
  const p = (...a) => { const q = pointerOf(...a); return [q.provider, q.mode, q.coordinates, q.state, q.capture, q.gestures.includes('multi')]; };
  assert.deepEqual(p(droid('inject')), ['sdk', 'direct', 'absolute-touch', 'active', false, true]);
  assert.deepEqual(p(droid('touch')), ['uhid-touch', 'direct', 'absolute-hid', 'active', false, true]); assert(pointerOf(droid('touch')).experimental);
  assert.deepEqual(p(droid('check')), ['uhid-touch', 'direct', 'absolute-hid', 'check', false, false]);
  assert.deepEqual(p(droid('steps')), ['uhid-mouse', 'direct', 'relative-hid', 'calibrate', false, false]); assert.deepEqual(pointerOf(droid('steps')).gestures, []);
  assert.deepEqual(p(droid('steps'), { on: true, curve: {} }), ['uhid-mouse', 'direct', 'relative-hid', 'active', false, false]);
  assert.deepEqual(p(droid('capture')), ['uhid-mouse', 'relative', 'relative-hid', 'active', true, false]);
  assert.deepEqual(p(ios(true)), ['coredevice', 'direct', 'native', 'active', false, true]);
  assert.deepEqual(p(ios(false)), ['bluetooth', 'direct', 'relative-hid', 'calibrate', false, false]); assert.equal(pointerOf(ios(false), { on: true, curve: {} }).precision, 'calibrated');
  assert.deepEqual(p(ios(false), {}, false), ['none', 'direct', 'none', 'unsupported', false, false]); assert.equal(pointerOf(null), null);
  assert.deepEqual([droid('touch'), droid('capture'), droid('steps'), ios(true)].map(l => stateOf(pointerOf(l))), ['Direct Pointer Active', 'Relative Pointer Active', 'Calibration Required', 'Direct Pointer Active']);
  ok('what each way in can do: only the relative one takes the mouse');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
