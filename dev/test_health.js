// Why the picture is not fluent, from what is counted each second. No window.
const assert = require('assert'), ok = t => console.log('ok  ' + t);
(async () => {
  const { judge, Health } = await import('../app/ui/health.js');
  const good = { sent: 60, came: 60, out: 60, shown: 60, lag: 20, kbps: 8000, queue: 0, skips: 0, gap: 17, sys: false, asleep: false }, is = (o, w) => assert.equal(judge({ ...good, ...o }), w, JSON.stringify(o));
  is({}, 'ok'); is({ sent: 0, came: 0, out: 0, shown: 0 }, 'still'); is({ sent: 3, came: 3, out: 3, shown: 2, lag: 5 }, 'ok');
  is({ lag: 900, shown: 5 }, 'way'); is({ lag: 900, queue: 9 }, 'way');
  is({ queue: 6 }, 'computer'); is({ skips: 1 }, 'computer'); is({ came: 30 }, 'computer'); is({ out: 30 }, 'computer'); is({ shown: 20 }, 'computer');
  is({ sent: 120, came: 120, out: 120, shown: 60 }, 'ok'); // a display of 60 Hz
  is({ sys: true, out: 0 }, 'ok'); is({ asleep: true, shown: 4, queue: 6 }, 'ok'); is({ asleep: true, lag: 900 }, 'way');
  is({ sent: null, lag: null, came: 30, out: 30, shown: 30 }, 'ok'); is({ sent: null, lag: null, out: 10, shown: 10 }, 'computer'); ok('one second');

  const h = new Health(), go = (n, o = {}) => { let r; while (n--) r = h.add({ ...good, ...o }); return r; };
  assert.equal(go(5), 'ok'); assert.equal(go(2, { lag: 900 }), 'ok', 'two bad seconds are no fault'); assert.equal(go(1, { lag: 900 }), 'way'); assert.equal(go(2), 'way'); assert.equal(go(1), 'ok');
  go(5); go(2, { lag: 900 }); assert.equal(go(1, { queue: 9 }), 'way', 'the heap after a delay'); go(5); assert.equal(go(3, { queue: 9 }), 'computer');
  go(5); assert.equal(go(1, { sent: 0, came: 0, out: 0, shown: 0 }), 'still'); ok('a cause is named once it holds');

  h.reset(); assert.equal(h.sum('lag'), null); go(3); go(1, { lag: 900, shown: 7 }); go(4, { sent: 0, came: 0, out: 0, shown: 0, lag: 0 });
  assert.deepEqual(h.sum('lag'), [20, 900]); assert.deepEqual(h.sum('shown', Math.min), [60, 7]); go(300); assert.equal(h.past.length, 120);
  h.event('usb lost', 'สายหลุด'); const t = h.log({ Kajok: '1', phone: undefined });
  assert(/^Kajok: 1\nphone: -\n/.test(t) && /\d\d:\d\d:\d\d usb lost\n/.test(t) && !/[ก-๙]/.test(t)); assert.equal(t.trim().split('\n').at(-1).split('\t').length, 11);
  for (let i = 0; i < 99; i++) h.event('x', 'x'); assert.equal(h.events.length, 40); ok('the last minute, and the log');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
