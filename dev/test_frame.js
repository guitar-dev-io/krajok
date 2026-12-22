// The device frame: which phone, its shape, where a click lands, buttons, captures. No window and no phone.
const assert = require('assert'), ok = t => console.log('ok  ' + t);
const near = (a, b, e = 1e-6) => assert(Math.abs(a - b) <= e, `${a} != ${b}`);
const at = (p, q, e = 1e-9) => { assert(p, 'no place'); near(p[0], q[0], e); near(p[1], q[1], e); };
(async () => {
  const D = await import('../app/ui/devices.js'), F = await import('../app/ui/frame.js'), { place, lies, turned } = await import('../app/ui/map.js');
  const { matchProfile, CATALOG, compatible, genericOf, profileById, railOf } = D;
  const { layoutOf, layoutCustom, roomOf, hit, turnRect, findScreen, findRadius, fits, choiceOf } = F;

  // ---- profiles ----
  const FIELDS = ['manufacturer', 'model', 'modelIdentifiers', 'platform', 'screenAspectRatio', 'screenBounds', 'cornerRadius', 'bezelThickness', 'cameraCutout', 'hardwareButtons', 'supportedFinishes', 'orientation'];
  for (const p of CATALOG) {
    for (const k of FIELDS) assert(k in p, p.id + ' has no ' + k);
    assert(p.supportedFinishes.length && p.supportedFinishes.every(f => f in D.FINISHES), p.id);
    assert(['phone', 'tablet', 'foldable'].includes(p.family));
  }
  assert.equal(new Set(CATALOG.map(p => p.id)).size, CATALOG.length);
  const fam = new Set(CATALOG.map(p => p.platform + ':' + p.family));
  for (const f of ['ios:phone', 'ios:tablet', 'android:phone', 'android:tablet', 'android:foldable']) assert(fam.has(f), f);
  ok(`${CATALOG.length} profiles, each with every field, iPhone, iPad, Android phone, tablet and foldable`);

  const m = o => { const r = matchProfile(o); return [r.profile.id, r.how]; };
  assert.deepEqual(m({ platform: 'ios', model: 'iPhone15,2', w: 1179, h: 2556 }), ['iphone-14-pro', 'model']);
  assert.deepEqual(m({ platform: 'ios', model: 'iPhone15,2', w: 590, h: 1278 }), ['iphone-14-pro', 'model'], 'a smaller picture is still that phone');
  assert.deepEqual(m({ platform: 'ios', model: 'iPhone10,1', w: 750, h: 1334 }), ['iphone-se', 'model']);
  assert.deepEqual(m({ platform: 'ios', model: 'iPad13,4', w: 1668, h: 2388 }), ['ipad-pro-11', 'model']);
  assert.deepEqual(m({ platform: 'android', model: 'SM-S918B', name: 'Galaxy S23 Ultra', w: 1080, h: 2316 }), ['galaxy-s23-ultra', 'model'], 'a region letter after the model');
  assert.deepEqual(m({ platform: 'android', model: 'Pixel 8', w: 1080, h: 2400 }), ['pixel-8', 'model']);
  ok('the model the provider tells goes first');
  assert.deepEqual(m({ platform: 'android', model: 'SM-F946B', w: 1812, h: 2176 }), ['galaxy-z-fold5', 'model']);
  assert.deepEqual(m({ platform: 'android', model: 'SM-F946B', w: 904, h: 2316 }), ['galaxy-z-fold5-cover', 'model']);
  assert.deepEqual(m({ platform: 'android', model: 'SM-F946B', w: 2316, h: 904 }), ['galaxy-z-fold5-cover', 'model'], 'turned');
  ok('a foldable\'s two screens, by the shape of the picture');
  assert.deepEqual(m({ platform: 'ios', model: 'iPhone99,9', w: 1206, h: 2622 }), ['iphone-18-pro', 'resolution']);
  assert.deepEqual(m({ platform: 'ios', w: 2622, h: 1206 }), ['iphone-18-pro', 'resolution'], 'either way up');
  assert.deepEqual(m({ platform: 'android', maker: 'Xiaomi', model: '25128PNA1G', w: 1080, h: 2400 }), ['generic', 'generic'], 'a Xiaomi of a Pixel\'s size is no Pixel');
  assert.deepEqual(m({ platform: 'android', maker: 'Google', model: 'X-1', w: 720, h: 1600, native: [1080, 2424] }), ['pixel-9', 'resolution'], 'the phone\'s own screen, not the smaller picture');
  assert.deepEqual(m({ platform: 'android', model: 'X-1', w: 1080, h: 2424 }), ['pixel-9', 'resolution'], 'no maker told');
  assert.deepEqual(m({ platform: 'android', model: 'Nokia 1', w: 720, h: 1440 }), ['generic', 'generic']);
  assert.deepEqual(m({ platform: 'ios', model: 'iPhone15,2', w: 1179, h: 2556 })[0], 'iphone-14-pro');
  assert.equal(matchProfile({ platform: 'android', name: 'Pixel 9 Pro Fold', w: 1080, h: 2424 }).how, 'model', 'by its market name');
  ok('only then the screen\'s size, and else a frame of its own shape');

  const g = (w, h, os) => { const p = genericOf(w, h, os); return [p.family, p.cameraCutout.type, p.homeButton]; };
  assert.deepEqual(g(1920, 1200, 'android'), ['tablet', 'none', false], 'a 16:10 tablet has no camera hole');
  assert.deepEqual(g(1200, 1920, 'android'), ['tablet', 'none', false]);
  assert.deepEqual(g(1080, 1920, 'android'), ['phone', 'hole', false], 'a 16:9 phone is a phone');
  assert.deepEqual(g(1080, 2400, 'android'), ['phone', 'hole', false]);
  assert.deepEqual(g(750, 1334, 'ios'), ['phone', 'none', true]);
  assert.deepEqual(g(1170, 2532, 'ios'), ['phone', 'island', false]);
  assert.deepEqual(g(2048, 2732, 'ios'), ['tablet', 'none', false]);
  ok('generic frames: 16:10 tablets, 16:9 phones, Home buttons');

  assert(compatible(1179, 2556, 'ios').every(p => p.family === 'phone') && compatible(1179, 2556, 'ios').length > 10);
  assert(!compatible(1179, 2556, 'ios').some(p => p.id === 'iphone-se'), 'an SE frame would squeeze a newer picture');
  assert.equal(railOf(profileById('iphone-15'), 'black'), 0x3C4142, 'the color of that model');
  assert.equal(railOf(profileById('iphone-15'), 'coral'), 0x3C4142, 'one it never came in: its first, in its own color');
  ok('compatible models and finishes');

  // ---- layout ----
  for (const p of CATALOG) for (const [w, h, rot] of [[p.screenBounds.w, p.screenBounds.h, 0], [p.screenBounds.h, p.screenBounds.w, 90], [p.screenBounds.h, p.screenBounds.w, 270], [540, 1170, 0]]) {
    for (const mode of ['auto', 'minimal']) {
      const L = layoutOf(p, w, h, { mode, rot }), s = L.screen;
      near(s.w, w); near(s.h, h); // the screen is the picture: nothing squeezed
      assert(s.x >= 0 && s.y >= 0 && s.x + s.w <= L.W + 1e-6 && s.y + s.h <= L.H + 1e-6, p.id);
      for (const b of L.buttons) assert(b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= L.W + 1e-6 && b.y + b.h <= L.H + 1e-6, `${p.id} ${b.name} ${mode} ${w}x${h}`);
      if (L.cut) assert(L.cut.x >= s.x - 1 && L.cut.x + L.cut.w <= s.x + s.w + 1, p.id + ' camera on the screen');
    }
  }
  ok('every profile, both ways up, any picture size: the screen is the picture, all inside the frame');

  const pro = profileById('iphone-16-pro'), up = layoutOf(pro, 1206, 2622), side = layoutOf(pro, 2622, 1206, { rot: 90 });
  assert.equal(up.quarter, 0); assert.equal(side.quarter, 1); near(side.W, up.H); near(side.H, up.W);
  assert(up.cut.y < up.screen.y + 200 && Math.abs(up.cut.x + up.cut.w / 2 - (up.screen.x + up.screen.w / 2)) < 1, 'portrait: island at the top middle');
  assert(side.cut.x > side.screen.x + side.screen.w - 200, 'turned clockwise: at the right');
  assert(layoutOf(pro, 2622, 1206, { rot: 270 }).cut.x < 1206, 'turned the other way: at the left');
  const lock = up.buttons.find(b => b.name === 'lock'), lockSide = side.buttons.find(b => b.name === 'lock');
  near(lockSide.x, up.H - lock.y - lock.h); near(lockSide.y, lock.x); near(lockSide.w, lock.h);
  const tab = profileById('pixel-tablet'), tl = layoutOf(tab, 1600, 2560);
  assert.equal(tl.quarter, -1, 'a tablet held upright turns its landscape frame'); near(tl.screen.w, 1600);
  for (const [w, h, os] of [[864, 1920, 'android'], [1920, 864, 'android'], [1170, 2532, 'ios'], [2532, 1170, 'ios']]) { // a generic phone turned is still a phone
    const p = genericOf(w, h, os), L = layoutOf(p, w, h, { rot: 90 });
    assert.equal(p.orientation, 'portrait'); assert.equal(L.quarter, w > h ? 1 : 0);
    if (w > h) assert(L.cut.x > L.screen.x + L.screen.w * .8 && L.cut.w < L.screen.h * .4, 'its camera on the short side');
  }
  assert.equal(genericOf(1200, 1920, 'android').orientation, 'landscape'); assert.equal(genericOf(1920, 1200, 'ios').orientation, 'portrait');
  ok('orientation: portrait, landscape both ways, phones that stand on their side, generic ones turned');

  const T = turnRect(1, 100, 200, { x: 10, y: 20, w: 30, h: 40 });
  assert.deepEqual(T, { x: 140, y: 10, w: 40, h: 30 });
  assert.deepEqual(turnRect(-1, 200, 100, T), { x: 10, y: 20, w: 30, h: 40 }, 'and back');
  ok('a quarter turn of a rect and back (FrameGeometry.rotated)');

  // ---- where a click lands ----
  // the window: the screen canvas alone is measured, as map.place does, whatever is drawn around it
  for (const [L, boxW, boxH, dpr] of [[up, 900, 700, 1], [up, 900, 700, 2], [side, 1400, 600, 1.5], [layoutOf(profileById('iphone-se'), 750, 1334), 500, 900, 2]]) {
    const r = roomOf(L), w = L.screen.w, h = L.screen.h;
    const k = Math.min((boxW - 2 * r.m) / (w * (1 + r.ax)), (boxH - 2 * r.m) / (h + r.ay * w)); // layoutView's fit
    const d = k, frameW = L.W * d, frameH = L.H * d;
    assert(frameW <= boxW - 2 * r.m + 1e-6 && frameH <= boxH - 2 * r.m + 1e-6, 'the whole frame fits in the window');
    const left = (boxW - w * k) / 2 + r.dx * w * k, top = (boxH - h * k) / 2 + r.dy * w * k, rect = { left, top, width: w * k, height: h * k }; // the canvas, CSS px: the display's density is not in it
    const fx = left - L.screen.x * d, fy = top - L.screen.y * d; // where the frame starts
    at(place(rect, w, h, left + w * k / 2, top + h * k / 2), [.5, .5]);
    at(place(rect, w, h, left, top), [0, 0]); at(place(rect, w, h, left + w * k, top + h * k), [1, 1]);
    for (const b of L.buttons) { // a button beside the screen is never a touch
      const x = fx + (b.x + b.w / 2) * d, y = fy + (b.y + b.h / 2) * d;
      assert.equal(place(rect, w, h, x, y), null, b.name);
      assert.notEqual(hit(L, b.x + b.w / 2, b.y + b.h / 2), 'screen');
    }
    assert.equal(place(rect, w, h, fx + 2, fy + L.H * d / 2), null, 'the bezel');
    at(place(rect, w, h, fx + 2, fy + L.H * d / 2, true), [0, place(rect, w, h, left + 1, fy + L.H * d / 2)[1]]); // a finger that is down stays at the edge
    void dpr;
  }
  ok('the screen\'s own bounds: resized windows, any density, letterboxing, bezels, buttons beside it');

  assert.equal(hit(up, up.screen.x + up.screen.w / 2, up.screen.y + up.screen.h / 2), 'screen');
  assert.equal(hit(up, up.screen.x + 1, up.screen.y + 1), 'frame', 'the rounded corner is not the screen');
  assert.equal(hit(up, up.screen.x + up.screen.r, up.screen.y + 1), 'screen');
  assert.deepEqual(hit(up, lock.x + lock.w / 2, lock.y + lock.h / 2), { button: 'lock' });
  const act = up.buttons.find(b => b.name === 'action');
  assert.equal(hit(up, act.x + act.w / 2, act.y + act.h / 2), 'frame', 'the Action button does nothing here');
  assert.equal(hit(up, -1, 5), null);
  const se = layoutOf(profileById('iphone-se'), 750, 1334), home = se.buttons.find(b => b.name === 'home');
  assert.deepEqual(hit(se, home.x + home.w / 2, home.y + home.h / 2), { button: 'home' });
  assert.equal(hit(se, home.x + 1, home.y + 1), 'frame', 'beside the round button');
  assert.equal(hit(layoutOf(pro, 1206, 2622, { mode: 'minimal' }), 2, 2), 'frame');
  ok('hit testing: the screen, its round corners, the buttons, the frame, outside');

  // a picture turned to be shown: the same place goes to the phone turned back
  assert.deepEqual(turned(90, ...place({ left: 0, top: 0, width: 200, height: 100 }, 200, 100, 150, 25)), [.25, .25]);
  ok('turned pictures still go through map.turned');

  // ---- buttons ----
  const CORE = ['lock', 'volumeUp', 'volumeDown', 'home', 'back', 'switcher']; // what the core's 'button' call takes
  for (const p of [...CATALOG, genericOf(1080, 2400, 'android'), genericOf(720, 1280, 'android', true), genericOf(750, 1334, 'ios')])
    for (const b of p.hardwareButtons) assert(!b.press || CORE.includes(b.name), `${p.id}: ${b.name}`);
  assert.deepEqual(genericOf(720, 1280, 'android', true).hardwareButtons.filter(b => b.edge === 'chin').map(b => b.name), ['back', 'home', 'switcher']);
  assert(profileById('iphone-se').hardwareButtons.some(b => b.name === 'home') && !pro.hardwareButtons.some(b => b.name === 'home'));
  assert(!CATALOG.some(p => p.platform === 'ios' && p.hardwareButtons.some(b => b.name === 'back')), 'no Back on an iPhone');
  ok('every button that can be clicked is one the core takes, by its name');

  // ---- choices, for each phone ----
  assert.deepEqual(choiceOf({}, 'a'), F.FRAME0, 'no frame unless chosen');
  assert.equal(choiceOf({}, '').mode, 'none');
  const two = { frames: { a: { mode: 'auto', finish: 'silver' }, b: { mode: 'presentation', back: 'dusk', export: 'back' } } };
  assert.equal(choiceOf(two, 'a').mode, 'auto'); assert.equal(choiceOf(two, 'b').mode, 'presentation'); assert.equal(choiceOf(two, 'c').mode, 'none');
  assert.equal(choiceOf(two, 'a').keys, true, 'what was not chosen has its default');
  assert.deepEqual([choiceOf({ bezel: 'gold', shotBg: 'sun' }, 'x')].map(f => [f.mode, f.finish, f.export, f.back])[0], ['auto', 'sand', 'back', 'sun'], 'what the first frame saved');
  assert.equal(choiceOf({ bezel: 'gold', frames: { x: { mode: 'none' } } }, 'x').mode, 'none', 'a phone\'s own choice goes first');
  ok('one choice per phone, several phones side by side, and the first frame\'s settings');

  // frame switching: none -> minimal -> auto -> custom keeps the screen the picture, so input never changes
  const cust = { W: 1400, H: 2800, screen: { x: 100, y: 120, w: 1200, h: 2560 }, r: 120, image: null };
  const modes = [null, layoutOf(pro, 1206, 2622, { mode: 'minimal' }), up, layoutCustom(cust, 1206, 2622)];
  for (const L of modes.filter(Boolean)) { near(L.screen.w, 1206, 1e-6); near(L.screen.h, 2622, 1e-6); }
  ok('switching frames leaves the screen as it is');

  // ---- custom frames ----
  const img = (W, H, holes) => { const data = new Uint8ClampedArray(W * H * 4).fill(255); for (const [x0, y0, w, h, round] of holes) for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    if (round) { const cx = Math.min(Math.max(x, x0 + round), x0 + w - 1 - round), cy = Math.min(Math.max(y, y0 + round), y0 + h - 1 - round); if ((x - cx) ** 2 + (y - cy) ** 2 > round * round) continue; }
    data[(y * W + x) * 4 + 3] = 0; } return { data, width: W, height: H }; };
  const pic = img(200, 400, [[0, 0, 200, 3], [20, 30, 160, 340, 24], [60, 34, 10, 6]]); // clear above the frame, its screen, and a small clear spot
  assert.deepEqual(findScreen(pic), { x: 20, y: 30, w: 160, h: 340 });
  near(findRadius(pic, findScreen(pic)), 24, 3);
  assert.equal(findScreen(img(200, 400, [[90, 190, 20, 20]])), null, 'too small to be a screen');
  assert.equal(findScreen(img(200, 400, [[0, 0, 200, 400]])), null, 'clear to the edge is no screen');
  ok('the screen of a PNG frame, found and its corners measured (CustomFrameDetector)');
  assert(fits({ w: 1179, h: 2556 }, 2556, 1179)); assert(!fits({ w: 750, h: 1334 }, 1179, 2556));
  const lc = layoutCustom(cust, 1080, 2400); // narrower than its screen: bars in it
  near(lc.screen.h, 2400); near(lc.screen.w, 1080); assert(lc.hole.w > lc.screen.w + 1 && Math.abs(lc.hole.h - lc.screen.h) < 1e-6);
  near(lc.screen.x - lc.hole.x, lc.hole.x + lc.hole.w - lc.screen.x - lc.screen.w, 1e-6);
  const ls = layoutCustom(cust, 2622, 1206, { rot: 90 }); assert.equal(ls.quarter, 1); near(ls.screen.w, 2622, 1e-6);
  ok('a custom frame: aspect checked, letterboxed in its screen, turned with the picture');

  // ---- captures ----
  const ops = [];
  const ctx = new Proxy({}, { get: (_, k) => k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : typeof k === 'string' ? (...a) => { ops.push([k, ...a]); } : undefined, set: () => true });
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  const src = { width: 1206, height: 2622 };
  const c1 = new F.Composer(up, 'silver', { back: null, shadow: false });
  assert.equal(c1.canvas.width, Math.ceil(up.W)); assert.equal(c1.canvas.height, Math.ceil(up.H));
  ops.length = 0; c1.draw(src);
  const di = ops.filter(o => o[0] === 'drawImage');
  assert.deepEqual(di[1].slice(1), [src, up.screen.x, up.screen.y, up.screen.w, up.screen.h], 'the picture at full size in the screen');
  const c2 = new F.Composer(side, 'silver', { back: 'mint', shadow: true, even: true, clearAs: '#000' });
  assert(c2.canvas.width % 16 === 0 && c2.canvas.height % 16 === 0, 'whole macroblocks for the video encoder');
  assert(c2.canvas.width > side.W && c2.canvas.height > side.H, 'room for the background');
  ops.length = 0; c2.draw(src); assert.equal(ops.filter(o => o[0] === 'drawImage').length, 2, 'the frame is not drawn again for each picture');
  const c3 = new F.Composer(up, '', { back: 'clear', shadow: true });
  assert(c3.canvas.width > up.W, 'room for the shadow on a clear PNG');
  ok('screenshots and recordings: screen and frame, with a background, even for video, drawn once');

  console.log('all frame tests passed');
})().catch(e => { console.error(e); process.exit(1); });
