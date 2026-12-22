// A device frame around the phone's picture: drawn here, no pictures of real devices (Apple's may not be put in a program).
// Sizes are fractions of the picture's short side, so one shape fits every resolution.

export const FINISHES = {
  black: { name: 'ดำ', rim: '#3b3c40', hi: '#77797f' },
  silver: { name: 'เงิน', rim: '#cfd1d4', hi: '#f7f8f9' },
  titanium: { name: 'ไทเทเนียม', rim: '#a39e96', hi: '#d9d5ce' },
  gold: { name: 'ทอง', rim: '#dcc6a6', hi: '#f6ead8' },
  blue: { name: 'น้ำเงิน', rim: '#3f5167', hi: '#7d91aa' },
  white: { name: 'ขาว', rim: '#e6e6e8', hi: '#ffffff' },
};
export const BACKS = {
  clear: { name: 'พื้นใส' },
  mint: { name: 'พื้นเขียว', stops: ['#c7f0e6', '#3f9488'] },
  dusk: { name: 'พื้นม่วงชมพู', stops: ['#ffc1d6', '#6f7cf2'] },
  sun: { name: 'พื้นส้ม', stops: ['#ffe2a8', '#ff7a66'] },
  light: { name: 'พื้นขาว', fill: '#f2f4f6' },
  dark: { name: 'พื้นดำ', fill: '#121416' },
};
const GLASS = '#050607';

/** The shape of a phone that shows a w×h picture: `bezel` and `chin` (the extra on the long sides of an old iPhone) and
 *  the screen's corner `radius`, all of the short side; `cut` is what sits on the screen. */
export function shapeOf(w, h, ios) {
  const ratio = Math.max(w, h) / Math.min(w, h), up = h >= w;
  if (ratio < 1.6) return { bezel: .05, chin: 0, radius: ios ? .035 : .03, outer: .075, cut: 'none' }; // a tablet
  if (ios && ratio < 1.9) return { bezel: .045, chin: .27, radius: 0, outer: .16, cut: up ? 'button' : 'none' }; // a Home button
  return ios ? { bezel: .036, chin: 0, radius: .14, outer: 0, cut: up ? 'island' : 'none' } : { bezel: .03, chin: 0, radius: .08, outer: 0, cut: up ? 'hole' : 'none' };
}
const rimOf = S => Math.max(2, S * .01);

/** Room the frame takes around a picture W wide, as fractions of W per axis for both sides together, and a margin in px. */
export function roomOf(w, h, ios) {
  const f = shapeOf(w, h, ios), s = Math.min(w, h) / w, edge = f.bezel + .012;
  return { ax: 2 * (edge + (w > h ? f.chin : 0)) * s, ay: 2 * (edge + (h >= w ? f.chin : 0)) * s, m: 22 };
}

/** Puts the frame on the shown canvas `c`: the phone's body in `body`, behind it, and what sits on the screen in `over`; finish null takes it away. */
export function dress(c, body, over, finish, ios) {
  const F = FINISHES[finish], W = c.clientWidth, H = c.clientHeight;
  body.hidden = over.hidden = !F || !W;
  if (!F || !W) { c.style.borderRadius = ''; return; }
  const f = shapeOf(c.width, c.height, ios), S = Math.min(W, H), rim = rimOf(S), b = f.bezel * S, t = f.chin * S;
  const ex = b + rim + (W > H ? t : 0), ey = b + rim + (H >= W ? t : 0), r = f.radius * S;
  c.style.borderRadius = r + 'px';
  Object.assign(body.style, { left: c.offsetLeft - ex + 'px', top: c.offsetTop - ey + 'px', width: W + 2 * ex + 'px', height: H + 2 * ey + 'px',
    borderRadius: (f.outer ? f.outer * S : r + b + rim) + 'px', borderWidth: rim + 'px', borderColor: F.rim,
    boxShadow: `inset 0 0 0 ${rim * .45}px ${F.hi},0 0 0 1px rgba(0,0,0,.45),0 ${S * .04}px ${S * .12}px rgba(0,0,0,.4)` });
  Object.assign(over.style, { left: c.offsetLeft + 'px', top: c.offsetTop + 'px', width: W + 'px', height: H + 'px' });
  over.replaceChildren(...cuts(f, W, H, S).map(([cls, x, y, w, h]) => {
    const e = document.createElement('i'); e.className = cls;
    if (cls === 'button') e.style.borderColor = F.rim;
    Object.assign(e.style, { left: x - w / 2 + 'px', top: y - h / 2 + 'px', width: w + 'px', height: h + 'px' });
    return e;
  }));
}

/** What sits on the screen or the chin, centred at x, y: [kind, x, y, w, h]. */
function cuts(f, W, H, S) {
  if (f.cut === 'island') return [['island', W / 2, S * .075, S * .32, S * .094]];
  if (f.cut === 'hole') return [['hole', W / 2, S * .04, S * .034, S * .034]];
  if (f.cut === 'button') return [['button', W / 2, H + f.chin * S / 2 + f.bezel * S / 2, S * .16, S * .16]];
  return [];
}

/** A picture of the phone in its frame on a background, made from the canvas `src`. */
export function framed(src, finish, back, ios) {
  const F = FINISHES[finish] || FINISHES.black, B = BACKS[back] || BACKS.clear, W = src.width, H = src.height;
  const f = shapeOf(W, H, ios), S = Math.min(W, H), rim = rimOf(S), b = f.bezel * S, t = f.chin * S;
  const ex = b + rim + (W > H ? t : 0), ey = b + rim + (H >= W ? t : 0), ow = W + 2 * ex, oh = H + 2 * ey;
  const pad = Math.round(B.stops || B.fill ? Math.max(ow, oh) * .09 : S * .08), c = document.createElement('canvas');
  c.width = Math.round(ow + 2 * pad); c.height = Math.round(oh + 2 * pad);
  const g = c.getContext('2d'), x0 = pad, y0 = pad, r = f.radius * S, outerR = f.outer ? f.outer * S : r + b + rim;
  if (B.fill) { g.fillStyle = B.fill; g.fillRect(0, 0, c.width, c.height); }
  if (B.stops) { const l = g.createLinearGradient(0, 0, c.width, c.height); l.addColorStop(0, B.stops[0]); l.addColorStop(1, B.stops[1]); g.fillStyle = l; g.fillRect(0, 0, c.width, c.height); }
  const box = (x, y, w, h, rr, fill) => { g.beginPath(); g.roundRect(x, y, w, h, Math.max(0, rr)); g.fillStyle = fill; g.fill(); };
  g.save(); g.shadowColor = 'rgba(0,0,0,.38)'; g.shadowBlur = S * .09; g.shadowOffsetY = S * .03;
  box(x0, y0, ow, oh, outerR, F.rim); g.restore();
  box(x0 + rim * .55, y0 + rim * .55, ow - rim * 1.1, oh - rim * 1.1, outerR - rim * .55, F.hi);
  box(x0 + rim, y0 + rim, ow - 2 * rim, oh - 2 * rim, outerR - rim, GLASS);
  g.save(); g.beginPath(); g.roundRect(x0 + ex, y0 + ey, W, H, r); g.clip(); g.drawImage(src, x0 + ex, y0 + ey); g.restore();
  for (const [k, x, y, w, h] of cuts(f, W, H, S)) {
    const cx = x0 + ex + x, cy = y0 + ey + y;
    if (k === 'button') { g.beginPath(); g.arc(cx, cy, w / 2, 0, 7); g.lineWidth = S * .008; g.strokeStyle = F.rim; g.stroke(); continue; }
    box(cx - w / 2, cy - h / 2, w, h, h / 2, '#000');
  }
  return c;
}
