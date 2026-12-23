import { matchProfile, genericOf, railOf } from './devices.js';

// The home page's phones, drawn small from the same data as the frames: each has its model's shape, camera and colour.
// The screen says the state: a lock screen with the time when the phone can be opened now, dark when it is only remembered.

const NS = 'http://www.w3.org/2000/svg', TALL = 196, WIDE = 204;
const svg = (tag, at = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) e.setAttribute(k, v); e.append(...kids); return e; };

/** `d` is what is known of the phone: { platform, model, name, maker }. A tablet that is not in the catalog is told by its name. */
function profileOf(d) {
  if (d.platform === 'ios' && HOME.test(d.model || '')) return genericOf(9, 16, 'ios');
  const { profile, how } = matchProfile(d);
  return how === 'generic' && /\b(pad|tab|tablet|ipad)\b/i.test(`${d.name} ${d.model || ''}`) ? genericOf(d.platform === 'ios' ? 3 : 10, d.platform === 'ios' ? 4 : 16, d.platform) : profile;
}

// iPhones with a home button that are not in the catalog, by what they call themselves: up to 8 Plus, and each SE
const HOME = /^iPhone([1-9],\d|10,[1245]|12,8|14,6)$/;

// Wallpapers: the ground from top to bottom, and two lights on it. A phone keeps its own while the program runs, unlike its neighbour's.
const PAPERS = [['#1d2350', '#c2556b', '#f4a26b', '#5b4bb0'], ['#0b2f45', '#2f8f9b', '#f0d9a8', '#136a86'], ['#2a1740', '#8a4fa8', '#f2a7c3', '#4a3fb5'],
  ['#12263f', '#4d7fc4', '#cfe3f5', '#2b4f9e'], ['#33201c', '#b8623a', '#f6cf8b', '#7c3040'], ['#1b2b2a', '#5d8a72', '#e6e3b4', '#2f5f66']];
const worn = new Map();
const paperOf = who => { if (!worn.has(who)) worn.set(who, worn.size % PAPERS.length); return PAPERS[worn.get(who)]; };

const say = opt => new Date().toLocaleString(document.documentElement.lang || 'th', opt);
const time = () => say({ hour: '2-digit', minute: '2-digit', hour12: false }), day = () => say({ weekday: 'short', day: 'numeric', month: 'short' });
setInterval(() => { for (const [q, f] of [['.phone .time', time], ['.phone .day', day]]) { const t = f(); for (const e of document.querySelectorAll(q)) if (e.textContent !== t) e.textContent = t; } }, 5000);

let ids = 0;
export function drawPhone(d, lit) {
  const p = profileOf(d), { w, h } = p.screenBounds, b = p.bezelThickness, W = w + 2 * b.side, H = h + b.top + b.bottom;
  const k = Math.min(TALL / H, WIDE / W), id = 'lit' + ++ids, cut = p.cameraCutout, x = b.side, y = b.top, r = p.cornerRadius, round = p.homeButton ? W * .13 : r + b.side;
  const s = svg('svg', { class: 'phone' + (lit ? ' lit' : ''), viewBox: `0 0 ${W} ${H}`, width: Math.round(W * k), height: Math.round(H * k), 'aria-hidden': 'true' });
  const clip = svg('clipPath', { id }, svg('rect', { x, y, width: w, height: h, rx: r }));
  const [top, low, warm, cool] = paperOf(`${d.name}|${d.model || ''}`), small = Math.min(w, h), wide = w > h, mid = x + w / 2;
  const stop = (o, c, a = 1) => svg('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }), light = (n, c, cx, cy, r) => svg('radialGradient', { id: id + n, cx, cy, r }, stop(0, c, .9), stop(.35, c, .55), stop(.7, c, .15), stop(1, c, 0));
  const art = svg('g', { 'clip-path': `url(#${id})` }, svg('rect', { class: 'off', x, y, width: w, height: h }));
  if (lit) {
    s.append(svg('linearGradient', { id: id + 'g', x1: 0, y1: 0, x2: .25, y2: 1 }, stop(0, top), stop(1, low)), light('a', warm, .85, 1.02, .8), light('b', cool, .05, .45, .8));
    for (const n of ['g', 'b', 'a']) art.append(svg('rect', { x, y, width: w, height: h, fill: `url(#${id + n})` }));
    const size = small * (wide ? .2 : .27), at = y + h * (wide ? .3 : .27);
    const text = (cls, t, px, ty) => { const e = svg('text', { class: cls, x: mid, y: ty, 'font-size': px, 'text-anchor': 'middle' }); e.textContent = t; return e; };
    art.append(text('day', day(), size * .32, at - size * .98), text('time', time(), size, at));
    if (!p.homeButton) art.append(svg('rect', { class: 'grip', x: mid - small * .16, y: y + h - small * .045, width: small * .32, height: small * .014, rx: small * .007 }));
  }
  // light along the edge of the glass
  art.append(svg('rect', { class: 'sheen', x, y, width: w, height: h, rx: r, 'stroke-width': small * .012 }));
  s.append(clip, svg('rect', { fill: '#' + railOf(p).toString(16).padStart(6, '0'), width: W, height: H, rx: round }),
    svg('rect', { class: 'face', x: b.side * .3, y: b.side * .3, width: W - b.side * .6, height: H - b.side * .6, rx: round - b.side * .3 }), art);
  if (cut.type === 'island') s.append(svg('rect', { class: 'cam', x: mid - cut.w / 2, y: y + cut.y, width: cut.w, height: cut.h, rx: cut.h / 2 }));
  if (cut.type === 'notch') s.append(svg('rect', { class: 'cam', x: mid - cut.w / 2, y: y - cut.h * .4, width: cut.w, height: cut.h * 1.4, rx: cut.h * .4 }));
  if (cut.type === 'hole' && cut.d) s.append(svg('circle', { class: 'cam', cx: x + w * cut.x, cy: y + w * cut.y, r: w * cut.d * .7 }));
  if (p.homeButton) s.append(svg('circle', { class: 'home', cx: W / 2, cy: H - b.bottom / 2, r: b.bottom * .3, 'stroke-width': b.bottom * .05 }));
  return s;
}
