import { matchProfile, genericOf, railOf } from './devices.js';

// The home page's phones, drawn small from the same data as the frames: each has its model's shape, camera and colour.
// The screen says the state: lit when the phone can be opened now, dark when it is only remembered.

const NS = 'http://www.w3.org/2000/svg', TALL = 132, WIDE = 138;
const svg = (tag, at = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) e.setAttribute(k, v); e.append(...kids); return e; };

/** `d` is what is known of the phone: { platform, model, name, maker }. A tablet that is not in the catalog is told by its name. */
function profileOf(d) {
  const { profile, how } = matchProfile(d);
  return how === 'generic' && /\b(pad|tab|tablet|ipad)\b/i.test(`${d.name} ${d.model || ''}`) ? genericOf(d.platform === 'ios' ? 3 : 10, d.platform === 'ios' ? 4 : 16, d.platform) : profile;
}

let ids = 0;
export function drawPhone(d, lit) {
  const p = profileOf(d), { w, h } = p.screenBounds, b = p.bezelThickness, W = w + 2 * b.side, H = h + b.top + b.bottom;
  const k = Math.min(TALL / H, WIDE / W), id = 'lit' + ++ids, cut = p.cameraCutout, x = b.side, y = b.top, r = p.cornerRadius;
  const s = svg('svg', { class: 'phone' + (lit ? ' lit' : ''), viewBox: `0 0 ${W} ${H}`, width: Math.round(W * k), height: Math.round(H * k), 'aria-hidden': 'true' });
  const clip = svg('clipPath', { id }, svg('rect', { x, y, width: w, height: h, rx: r }));
  // the mark's two folded planes, as light on the glass
  const fold = x + w * .42, art = svg('g', { 'clip-path': `url(#${id})` }, svg('rect', { class: 'glass0', x, y, width: w, height: h }),
    svg('polygon', { class: 'glass1', points: `${x},${y} ${fold},${y + h * .26} ${fold},${y + h * .74} ${x},${y + h}` }),
    svg('polygon', { class: 'glass2', points: `${fold},${y + h * .26} ${x + w},${y} ${x + w},${y + h * .28} ${x + w * .68},${y + h / 2} ${x + w},${y + h * .72} ${x + w},${y + h} ${fold},${y + h * .74}` }));
  s.append(clip, svg('rect', { fill: '#' + railOf(p).toString(16).padStart(6, '0'), width: W, height: H, rx: r + b.side }),
    svg('rect', { class: 'face', x: b.side * .3, y: b.side * .3, width: W - b.side * .6, height: H - b.side * .6, rx: r + b.side * .7 }), art);
  const mid = x + w / 2;
  if (cut.type === 'island') s.append(svg('rect', { class: 'cam', x: mid - cut.w / 2, y: y + cut.y, width: cut.w, height: cut.h, rx: cut.h / 2 }));
  if (cut.type === 'notch') s.append(svg('rect', { class: 'cam', x: mid - cut.w / 2, y: y - cut.h * .4, width: cut.w, height: cut.h * 1.4, rx: cut.h * .4 }));
  if (cut.type === 'hole' && cut.d) s.append(svg('circle', { class: 'cam', cx: x + w * cut.x, cy: y + w * cut.y, r: w * cut.d * .7 }));
  if (p.homeButton) s.append(svg('circle', { class: 'home', cx: W / 2, cy: H - b.bottom / 2, r: b.bottom * .3, 'stroke-width': b.bottom * .05 }));
  return s;
}
