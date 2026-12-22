// A device frame around the phone's picture, drawn here: no pictures of real devices (Apple's may not be put in a program).
// One layout serves the window, screenshots and recordings. It is in the px of the picture: its screen is always the
// picture itself, w×h, so a frame never squeezes the picture and a place on the screen is a place on the picture.
//
// Ported from BezelCast (MIT, Copyright (c) 2026 Vignesh Iyer, https://github.com/vgnshiyer/BezelCast): the drawing of
// Sources/BezelCast/Bezel/BezelLibrary.swift, the notch of DisplayCutout.swift, the screen detection and rotation of
// CustomFrame.swift, and the background, padding and shadow of BezelRenderer.swift and Background/CapturePresentation.swift.
// Core Graphics and Core Image became the canvas of the window.
import { railOf, OLD_FINISH } from './devices.js';

export const BACKS = {
  clear: { name: 'พื้นใส' },
  mint: { name: 'พื้นเขียว', stops: ['#c7f0e6', '#3f9488'] },
  dusk: { name: 'พื้นม่วงชมพู', stops: ['#ffc1d6', '#6f7cf2'] },
  sun: { name: 'พื้นส้ม', stops: ['#ffe2a8', '#ff7a66'] },
  light: { name: 'พื้นขาว', fill: '#f2f4f6' },
  dark: { name: 'พื้นดำ', fill: '#121416' },
};
export const MODES = { none: 'ไม่มีกรอบ', minimal: 'กรอบบาง', auto: 'อัตโนมัติ', custom: 'กรอบของฉัน', presentation: 'นำเสนอ' };
export const EXPORTS = { screen: 'ภาพจอล้วน', frame: 'จอและกรอบ', back: 'จอ กรอบ และพื้นหลัง' };

/** A phone's frame choice in the settings `set`, by its key. A phone not chosen for yet takes what the first frame
 *  saved for every phone (set.bezel, set.shotBg), and else no frame at all. */
export const FRAME0 = { mode: 'none', model: '', finish: '', back: 'mint', shadow: true, keys: true, export: 'screen', custom: null };
export function choiceOf(set, key) {
  const f = key && set.frames?.[key];
  if (f) return { ...FRAME0, ...f };
  const old = OLD_FINISH[set.bezel];
  return { ...FRAME0, ...(old && { mode: 'auto', finish: old }), ...(BACKS[set.shotBg] && { export: 'back', back: set.shotBg }) };
}

// ---- geometry ----

const R = (x, y, w, h, r = 0) => ({ x, y, w, h, r });

/** A rect of a W×H canvas turned a quarter: 1 clockwise, -1 the other way (FrameGeometry.rotated). */
export function turnRect(q, W, H, r) {
  if (q === 1) return { ...r, x: H - r.y - r.h, y: r.x, w: r.h, h: r.w };
  if (q === -1) return { ...r, x: r.y, y: W - r.x - r.w, w: r.h, h: r.w };
  return { ...r };
}

/** Which way the frame turns to stand like the picture: the phone's own way is its profile's; `rot` is how the picture was turned to be shown. */
const quarterOf = (natLandscape, w, h, rot) => (natLandscape === w > h ? 0 : (natLandscape ? -1 : 1) * (rot === 270 ? -1 : 1));

/**
 * The frame of `profile` around a w×h picture. mode: 'auto' (the full frame) or 'minimal' (a thin rim).
 * Everything is in px of the picture; `natural` is drawn in the profile's own orientation and turned by `quarter`.
 */
export function layoutOf(profile, w, h, { mode = 'auto', rot = 0 } = {}) {
  const natL = profile.screenBounds.w > profile.screenBounds.h, q = quarterOf(natL, w, h, rot);
  const [sw, sh] = q ? [h, w] : [w, h], s = Math.min(sw, sh) / Math.min(profile.screenBounds.w, profile.screenBounds.h), u = profile.unit * s;
  const radius = profile.cornerRadius * s, minimal = mode === 'minimal';
  const side = minimal ? Math.max(2, Math.min(sw, sh) * .014) : profile.bezelThickness.side * s, top = minimal ? side : profile.bezelThickness.top * s;
  const M = minimal ? 0 : 6 * u, W = sw + 2 * side + 2 * M, H = sh + 2 * top + 2 * M;
  const screen = R(M + side, M + top, sw, sh, radius);
  const body = R(M, M, W - 2 * M, H - 2 * M, radius > 0 ? radius + side : (minimal ? side : 96 * u));
  const buttons = minimal ? [] : profile.hardwareButtons.map(b => {
    if (b.edge === 'left') return { ...b, ...R(0, H * b.at, 12 * u, b.len * u, 5 * u) };
    if (b.edge === 'right') return { ...b, ...R(W - 12 * u, H * b.at, 12 * u, b.len * u, 5 * u) };
    if (b.edge === 'top') return { ...b, ...R(W * b.at, 0, b.len * u, 12 * u, 5 * u) };
    const cy = screen.y + sh + top / 2; // on the chin
    if (b.name === 'home' && profile.homeButton) { const d = (profile.family === 'tablet' ? 84 : 100) * u; return { ...b, round: true, ...R(W / 2 - d / 2, cy - d / 2, d, d, d / 2) }; }
    const x = { back: .25, home: .5, switcher: .75 }[b.name] ?? .5, bw = 150 * u, bh = 70 * u;
    return { ...b, key: true, ...R(W * x - bw / 2, cy - bh / 2, bw, bh, bh / 2) };
  });
  const c = profile.cameraCutout, cut = minimal || !c || c.type === 'none' ? null
    : c.type === 'hole' ? (c.d ? { type: 'hole', ...R(screen.x + c.x * sw - c.d * sw / 2, screen.y + c.y * sw - c.d * sw / 2, c.d * sw, c.d * sw) } : null)
      : { type: c.type, ...R(screen.x + sw / 2 - c.w * s / 2, screen.y + c.y * s, c.w * s, c.h * s), shoulder: c.shoulder * s, corner: c.corner * s };
  const natural = { W, H, screen, body, buttons, cut, u, hinge: minimal ? null : profile.hinge };
  const T = r => turnRect(q, W, H, r);
  return {
    kind: minimal ? 'minimal' : 'drawn', profile, quarter: q, natural, W: q ? H : W, H: q ? W : H,
    screen: T(screen), hole: T(screen), buttons: buttons.map(b => ({ ...b, ...T(b) })), cut: cut && T(cut),
  };
}

/**
 * The frame of a picture of a frame, `custom` = { image, W, H, screen: {x,y,w,h}, r } in the picture's px, around a w×h
 * picture. It is turned to stand like the picture (CustomFrame.oriented) and the picture fits in its screen; what is
 * left of that screen stays black.
 */
export function layoutCustom(custom, w, h, { rot = 0 } = {}) {
  const natL = custom.screen.w > custom.screen.h, q = quarterOf(natL, w, h, rot);
  const T = r => turnRect(q, custom.W, custom.H, r), hole = T(custom.screen);
  const c = Math.min(hole.w / w, hole.h / h), k = 1 / c; // image px per picture px
  const fw = w * c, fh = h * c, sx = hole.x + (hole.w - fw) / 2, sy = hole.y + (hole.h - fh) / 2;
  const scale = r => ({ ...r, x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k, r: (r.r || 0) * k });
  return {
    kind: 'custom', custom, quarter: q, k, W: (q ? custom.H : custom.W) * k, H: (q ? custom.W : custom.H) * k,
    hole: scale(hole), screen: scale(R(sx, sy, fw, fh, Math.min(custom.r || 0, fw / 2, fh / 2))), buttons: [], cut: scale(hole),
  };
}

/** Room the frame takes around the picture, for fitting the window: shares of the picture's width, and a margin in px. */
export function roomOf(L) {
  if (!L) return null;
  const s = L.screen;
  return { ax: (L.W - s.w) / s.w, ay: (L.H - s.h) / s.w, m: 22, dx: (L.W / 2 - (s.x + s.w / 2)) / s.w, dy: (L.H / 2 - (s.y + s.h / 2)) / s.w };
}

const inRound = (r, x, y) => {
  if (x < r.x || y < r.y || x > r.x + r.w || y > r.y + r.h) return false;
  const rr = Math.min(r.r || 0, r.w / 2, r.h / 2), cx = Math.min(Math.max(x, r.x + rr), r.x + r.w - rr), cy = Math.min(Math.max(y, r.y + rr), r.y + r.h - rr);
  return (x - cx) ** 2 + (y - cy) ** 2 <= rr * rr + 1e-9;
};
/** What is at x, y of the frame: 'screen', a button { button }, 'frame' or null. A touch is only for 'screen'. */
export function hit(L, x, y) {
  if (inRound(L.screen, x, y)) return 'screen';
  const b = L.buttons.find(b => b.press && inRound({ ...b, r: b.round ? b.w / 2 : 0 }, x, y));
  if (b) return { button: b.name };
  return x >= 0 && y >= 0 && x <= L.W && y <= L.H ? 'frame' : null;
}

// ---- drawing ----

const rgb = (n, f = 1) => `rgb(${[16, 8, 0].map(s => Math.round(Math.min(255, ((n >> s) & 255) * f))).join(',')})`;
const rounded = (g, r, rr = r.r) => { g.beginPath(); g.roundRect(r.x, r.y, r.w, r.h, Math.max(0, Math.min(rr, r.w / 2, r.h / 2))); };
/** The profile's way to the layout's: g draws in the natural orientation afterwards. */
function orient(g, L) {
  if (L.quarter === 1) { g.translate(L.W, 0); g.rotate(Math.PI / 2); }
  if (L.quarter === -1) { g.translate(0, L.H); g.rotate(-Math.PI / 2); }
}

/** The frame on g, in px of the picture (scale g first), with the screen left clear. finish: a key of FINISHES. */
export function drawFrame(g, L, finish, { thumbnail = false } = {}) {
  g.save();
  if (L.kind === 'custom') {
    const { custom } = L;
    rounded(g, L.hole, 0); g.fillStyle = '#000'; g.fill();
    g.scale(L.k, L.k); orient(g, { ...L, W: L.W / L.k, H: L.H / L.k });
    g.drawImage(custom.image, 0, 0, custom.W, custom.H);
    return g.restore();
  }
  orient(g, L);
  const N = L.natural, { u, screen, body } = N;
  if (L.kind === 'minimal') {
    rounded(g, body); g.fillStyle = '#0b0c0e'; g.fill();
    g.lineWidth = Math.max(1, body.r * .12); g.strokeStyle = 'rgba(255,255,255,.14)'; rounded(g, { ...body, x: body.x + g.lineWidth / 2, y: body.y + g.lineWidth / 2, w: body.w - g.lineWidth, h: body.h - g.lineWidth }); g.stroke();
  } else { // BezelLibrary.draw
    const rail = railOf(L.profile, finish), front = L.profile.lightFront && finish !== 'space-gray' ? '#f0f0f0' : '#060606';
    g.fillStyle = rgb(rail, .9);
    for (const b of N.buttons) if (!b.round && !b.key) { rounded(g, b); g.fill(); }
    g.save(); rounded(g, body); g.clip();
    const gr = g.createLinearGradient(0, 0, N.W, N.H);
    [[0, 1.45], [.35, .72], [.65, 1.1], [1, .6]].forEach(([at, f]) => gr.addColorStop(at, rgb(rail, f)));
    g.fillStyle = gr; g.fillRect(0, 0, N.W, N.H); g.restore();
    g.strokeStyle = rgb(rail, 1.65); g.lineWidth = 3 * u;
    rounded(g, inset(body, 3 * u)); g.stroke();
    g.fillStyle = front; rounded(g, inset(body, 11 * u)); g.fill();
    if (N.hinge) { // where it folds, a line across the rails
      g.fillStyle = rgb(rail, .55);
      if (N.hinge === 'across') { g.fillRect(body.x, N.H / 2 - 2 * u, 11 * u, 4 * u); g.fillRect(body.x + body.w - 11 * u, N.H / 2 - 2 * u, 11 * u, 4 * u); }
      else { g.fillRect(N.W / 2 - 2 * u, body.y, 4 * u, 11 * u); g.fillRect(N.W / 2 - 2 * u, body.y + body.h - 11 * u, 4 * u, 11 * u); }
    }
    for (const b of N.buttons) {
      if (b.round) { g.beginPath(); g.arc(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, 0, Math.PI * 2); g.fillStyle = front; g.fill(); g.lineWidth = 4 * u; g.strokeStyle = rgb(rail, .95); g.stroke(); }
      if (b.key) keyGlyph(g, b, u, L.profile.lightFront);
    }
  }
  g.globalCompositeOperation = 'destination-out';
  rounded(g, screen); g.fillStyle = '#000'; g.fill();
  g.globalCompositeOperation = 'source-over';
  if (thumbnail) { rounded(g, screen); g.fillStyle = '#17202e'; g.fill(); }
  g.restore();
}
const inset = (r, d) => ({ x: r.x + d, y: r.y + d, w: r.w - 2 * d, h: r.h - 2 * d, r: Math.max(0, r.r - d) });
function keyGlyph(g, b, u, light) { // the keys under the screen of an older Android
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, s = b.h * .28;
  g.strokeStyle = light ? '#555' : '#8a8a8a'; g.lineWidth = 3 * u; g.beginPath();
  if (b.name === 'back') { g.moveTo(cx + s, cy - s); g.lineTo(cx - s, cy); g.lineTo(cx + s, cy + s); g.closePath(); }
  else if (b.name === 'home') g.arc(cx, cy, s, 0, Math.PI * 2);
  else g.rect(cx - s, cy - s, 2 * s, 2 * s);
  g.stroke();
}

/** What lies on the screen: the camera (DisplayCutout.path), or what a picture of a frame covers of its screen. */
export function drawCut(g, L) {
  if (!L.cut) return;
  g.save();
  if (L.kind === 'custom') {
    rounded(g, L.hole, 0); g.clip();
    g.scale(L.k, L.k); orient(g, { ...L, W: L.W / L.k, H: L.H / L.k });
    g.drawImage(L.custom.image, 0, 0, L.custom.W, L.custom.H);
    return g.restore();
  }
  orient(g, L);
  const c = L.natural.cut;
  g.fillStyle = '#040404';
  if (c.type === 'notch') notch(g, c); else { rounded(g, c, Math.min(c.w, c.h) / 2); g.fill(); }
  g.restore();
}
function notch(g, c) {
  const l = c.x, r = c.x + c.w, top = c.y, bottom = c.y + c.h, sh = c.shoulder, co = c.corner, k = .5522847498;
  g.beginPath();
  g.moveTo(l - sh, top - 2); g.lineTo(r + sh, top - 2); g.lineTo(r + sh, top); // into the rail: no hairline at the edge
  g.bezierCurveTo(r + sh * (1 - k), top, r, top + sh * (1 - k), r, top + sh);
  g.lineTo(r, bottom - co); g.bezierCurveTo(r, bottom - co * (1 - k), r - co * (1 - k), bottom, r - co, bottom);
  g.lineTo(l + co, bottom); g.bezierCurveTo(l + co * (1 - k), bottom, l, bottom - co * (1 - k), l, bottom - co);
  g.lineTo(l, top + sh); g.bezierCurveTo(l, top + sh * (1 - k), l - sh * (1 - k), top, l - sh, top);
  g.closePath(); g.fill();
}

// ---- in the window ----

/**
 * Puts the frame around the shown canvas `c`: `bezel` (a canvas behind it), `cut` (a canvas over the camera only) and
 * `keys` (the buttons that can be clicked). None of them lies over the rest of the screen, so every click there is the
 * canvas's, and input keeps measuring the canvas alone. L null takes it away.
 */
export function dress(c, { bezel, cut, keys }, L, finish, { shadow = false, buttons = [], onButton } = {}) {
  const W = c.clientWidth, on = !!L && W > 0;
  bezel.hidden = cut.hidden = keys.hidden = !on;
  if (!on) { c.style.borderRadius = ''; keys.replaceChildren(); return; }
  const d = W / L.screen.w, dpr = window.devicePixelRatio || 1, x0 = c.offsetLeft - L.screen.x * d, y0 = c.offsetTop - L.screen.y * d;
  c.style.borderRadius = L.screen.r * d + 'px';
  const pad = shadow ? 22 : 2, key = JSON.stringify([L.W, L.H, d, dpr, finish, shadow, L.kind, L.profile?.id, L.custom?.src?.length]);
  place(bezel, x0 - pad, y0 - pad, L.W * d + 2 * pad, L.H * d + 2 * pad);
  if (bezel.key !== key) { // drawn when it changes, never with the pictures
    bezel.key = key; size(bezel, dpr);
    const g = bezel.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, bezel.width, bezel.height);
    g.translate(pad, pad); g.scale(d, d);
    if (shadow) shadowed(g, L, Math.min(L.W, L.H));
    drawFrame(g, L, finish);
  }
  if (L.cut) {
    const b = L.cut;
    place(cut, x0 + b.x * d, y0 + b.y * d, b.w * d, b.h * d);
    if (cut.key !== key) {
      cut.key = key; size(cut, dpr);
      const g = cut.getContext('2d'); g.setTransform(dpr * d, 0, 0, dpr * d, -b.x * d * dpr, -b.y * d * dpr); g.clearRect(b.x, b.y, b.w, b.h); drawCut(g, L);
    }
  } else cut.hidden = true;
  keys.replaceChildren(...L.buttons.filter(b => b.press && buttons.includes(b.name)).map(b => {
    const e = document.createElement('button');
    e.type = 'button'; e.className = 'hw' + (b.round ? ' round' : ''); e.dataset.button = b.name; e.tabIndex = -1;
    const pad = Math.max(0, 8 - Math.min(b.w, b.h) * d / 2); // small buttons get a larger place to click
    Object.assign(e.style, { left: x0 + b.x * d - pad + 'px', top: y0 + b.y * d - pad + 'px', width: b.w * d + 2 * pad + 'px', height: b.h * d + 2 * pad + 'px', borderRadius: (b.round ? '50%' : Math.max(3, b.r * d) + 'px') });
    e.onpointerdown = ev => ev.preventDefault(); // the focus stays on the screen
    e.onclick = () => onButton?.(b.name);
    return e;
  }));
}
const place = (e, x, y, w, h) => Object.assign(e.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
const size = (e, dpr) => { e.width = Math.max(1, Math.round(parseFloat(e.style.width) * dpr)); e.height = Math.max(1, Math.round(parseFloat(e.style.height) * dpr)); };
function shadowed(g, L, S) { // CapturePresentation's shadow: under the body only
  g.save(); g.shadowColor = 'rgba(0,0,0,.34)'; g.shadowBlur = S * .05; g.shadowOffsetY = S * .02;
  const b = L.kind === 'custom' ? { x: 0, y: 0, w: L.W, h: L.H, r: L.screen.r } : turnRect(L.quarter, L.natural.W, L.natural.H, L.natural.body);
  rounded(g, b); g.fillStyle = 'rgba(0,0,0,.5)'; g.fill(); g.restore();
}

// ---- screenshots and recordings ----

/** The background of a capture on g, over w×h. */
export function paintBack(g, back, w, h) {
  const B = BACKS[back];
  if (!B) return;
  if (B.fill) { g.fillStyle = B.fill; g.fillRect(0, 0, w, h); }
  if (B.stops) { const l = g.createLinearGradient(0, 0, w, h); l.addColorStop(0, B.stops[0]); l.addColorStop(1, B.stops[1]); g.fillStyle = l; g.fillRect(0, 0, w, h); }
}
export const backCss = back => { const B = BACKS[back]; return B?.fill || (B?.stops ? `linear-gradient(135deg,${B.stops[0]},${B.stops[1]})` : ''); };

/**
 * Makes captures of the picture in its frame: the frame and background are drawn once, and each picture only adds
 * the screen. `back` null leaves it clear around the frame. For a video, `even` makes both sides whole 16 px blocks
 * and `max` limits the longer one.
 */
export class Composer {
  constructor(L, finish, { back = null, shadow = true, even = false, clearAs = null, max = Infinity } = {}) {
    const S = Math.min(L.W, L.H), pad = back && back !== 'clear' ? Math.max(L.W, L.H) * .09 : shadow ? S * .06 : 0;
    const k = Math.min(1, max / (Math.max(L.W, L.H) + 2 * pad)); // all of it smaller, for a video
    let cw = Math.ceil((L.W + 2 * pad) * k), ch = Math.ceil((L.H + 2 * pad) * k);
    if (even) { cw = Math.ceil(cw / 16) * 16; ch = Math.ceil(ch / 16) * 16; } // whole macroblocks
    Object.assign(this, { L, k, ox: (cw / k - L.W) / 2, oy: (ch / k - L.H) / 2, opaque: !!clearAs });
    this.canvas = Object.assign(document.createElement('canvas'), { width: cw, height: ch });
    this.under = Object.assign(document.createElement('canvas'), { width: cw, height: ch });
    const g = this.under.getContext('2d');
    if (clearAs && !(BACKS[back]?.fill || BACKS[back]?.stops)) { g.fillStyle = clearAs; g.fillRect(0, 0, cw, ch); } // a video has no clear
    paintBack(g, back, cw, ch);
    g.scale(k, k); g.translate(this.ox, this.oy);
    if (shadow) shadowed(g, L, S);
    drawFrame(g, L, finish);
  }

  /** The canvas with `src` (the shown picture, w×h) in its screen. */
  draw(src) {
    const g = this.canvas.getContext('2d', { alpha: !this.opaque }), { L } = this, s = L.screen; // a video's frames keep one format
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.drawImage(this.under, 0, 0);
    g.scale(this.k, this.k); g.translate(this.ox, this.oy);
    g.save(); rounded(g, s); g.clip(); g.drawImage(src, s.x, s.y, s.w, s.h); g.restore();
    drawCut(g, L);
    return this.canvas;
  }
}

// ---- frames from a picture ----

/**
 * The screen of a picture of a frame: the largest clear area that does not touch its edge, as { x, y, w, h }, or null
 * when there is none of at least a quarter of each side (CustomFrameDetector.screenRect). `img` is ImageData-like.
 */
export function findScreen({ data, width, height }, alpha = 16) {
  const n = width * height, seen = new Uint8Array(n), clear = i => data[i * 4 + 3] <= alpha, q = new Int32Array(n);
  let qn = 0;
  const add = i => { if (!seen[i] && clear(i)) { seen[i] = 1; q[qn++] = i; } };
  const flood = () => { // from q[0..qn): returns its count and box
    let c = 0, x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let k = 0; k < qn; k++) {
      const i = q[k], x = i % width, y = (i - x) / width; c++;
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
      if (x > 0) add(i - 1); if (x + 1 < width) add(i + 1); if (y > 0) add(i - width); if (y + 1 < height) add(i + width);
    }
    return { c, x0, y0, x1, y1 };
  };
  for (let x = 0; x < width; x++) { add(x); add((height - 1) * width + x); } // what is clear around the frame is not its screen
  for (let y = 0; y < height; y++) { add(y * width); add(y * width + width - 1); }
  flood();
  let best = null;
  for (let i = 0; i < n; i++) {
    if (seen[i] || !clear(i)) continue;
    qn = 0; add(i);
    const f = flood();
    if (!best || f.c > best.c) best = f;
  }
  if (!best) return null;
  const r = { x: best.x0, y: best.y0, w: best.x1 - best.x0 + 1, h: best.y1 - best.y0 + 1 };
  return r.w >= width * .25 && r.h >= height * .25 ? r : null;
}

/** The corner radius of the clear screen `r` of the picture: along the diagonal from its corner to the first clear px. */
export function findRadius({ data, width }, r, alpha = 16) {
  let t = 0;
  const max = Math.min(r.w, r.h) / 2;
  while (t < max && data[((r.y + t) * width + r.x + t) * 4 + 3] > alpha) t++;
  return t ? Math.round(t * Math.SQRT2 / (Math.SQRT2 - 1)) : 0;
}

/** Whether a screen of r's shape takes a w×h picture without bars, either way up (CGRect.hasAspect, tolerance .025). */
export function fits(r, w, h, tolerance = .025) {
  const a = Math.min(r.w, r.h) / Math.max(r.w, r.h), b = Math.min(w, h) / Math.max(w, h);
  return Math.abs(a - b) <= tolerance;
}

const SVG_OK = new Set(['svg', 'g', 'defs', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'title', 'desc', 'symbol', 'use', 'filter', 'feGaussianBlur', 'feOffset', 'feMerge', 'feMergeNode', 'feFlood', 'feComposite', 'feColorMatrix', 'feBlend', 'feDropShadow']);
/** An SVG with only shapes left: no scripts, no handlers, no links out, no styles that fetch. `doc` from DOMParser. */
export function cleanSvg(doc) {
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error('ไฟล์ SVG อ่านไม่ได้');
  const walk = e => {
    for (const k of [...e.children]) { if (!SVG_OK.has(k.nodeName)) k.remove(); else walk(k); }
    for (const a of [...e.attributes]) {
      const n = a.name.toLowerCase(), v = a.value.replace(/\s+/g, '').toLowerCase();
      if (n.startsWith('on') || n === 'style' && /url\(|expression|@import/.test(v)) e.removeAttribute(a.name);
      else if ((n === 'href' || n === 'xlink:href') && !v.startsWith('#')) e.removeAttribute(a.name);
      else if (/url\((?!#)/.test(v)) e.removeAttribute(a.name);
    }
  };
  walk(root);
  return new XMLSerializer().serializeToString(root);
}

const MAX_SIDE = 6000, MAX_BYTES = 20 * 1024 * 1024;
/** A frame from a PNG with a clear screen, or a cleaned SVG: { name, src (a PNG data URL), W, H, screen, r }. */
export async function loadFrame(file) {
  if (file.size > MAX_BYTES) throw new Error('ไฟล์ใหญ่เกิน 20 MB');
  const svg = /svg/.test(file.type) || /\.svg$/i.test(file.name);
  if (!svg && !/png/.test(file.type) && !/\.png$/i.test(file.name)) throw new Error('ใช้ได้เฉพาะ PNG ที่จอโปร่งใส หรือ SVG');
  let blob = file;
  if (svg) blob = new Blob([cleanSvg(new DOMParser().parseFromString(await file.text(), 'image/svg+xml'))], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob), img = new Image();
  try { img.src = url; await img.decode(); } catch { throw new Error('เปิดภาพนี้ไม่ได้'); } finally { URL.revokeObjectURL(url); }
  let W = img.naturalWidth, H = img.naturalHeight;
  if (svg && Math.max(W, H) < 1600) { const k = 2400 / Math.max(W || 1, H || 1); W = Math.round(W * k); H = Math.round(H * k); } // drawn sharp
  if (!(W > 0 && H > 0) || Math.max(W, H) > MAX_SIDE) throw new Error(`ภาพต้องกว้างและสูงไม่เกิน ${MAX_SIDE} px`);
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H }), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, W, H);
  const data = g.getImageData(0, 0, W, H), screen = findScreen(data);
  if (!screen) throw new Error('ไม่พบช่องจอโปร่งใสในภาพ ภาพกรอบต้องมีช่องจอที่โปร่งใสอยู่ด้านใน');
  return { name: file.name, src: c.toDataURL('image/png'), W, H, screen, r: findRadius(data, screen) };
}

/** The saved frame, ready to draw. */
export async function openFrame(f) {
  const image = new Image(); image.src = f.src; await image.decode();
  return { ...f, image };
}
