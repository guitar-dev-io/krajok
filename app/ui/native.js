// The picture shown by the system itself, under the page (desktop/src/picture.rs), where the program can: it costs the computer
// far less than decoding here. The page leaves a hole over it. The canvas stays where it is, empty and clear: input measures it
// and clicks land on it. What needs the pictures themselves (a screenshot, a recording, AI) has them decoded here meanwhile.
import { $, el, host, root } from './base.js';

const nap = ms => new Promise(r => setTimeout(r, ms));
/** Everything but the rounded place at x,y,w,h, as a clip-path of a W×H element. */
const around = (W, H, x, y, w, h, r) => { // half a pixel less: what lies around reaches over the picture's edge, and no gap is seen
  x += .5; y += .5; w = Math.max(0, w - 1); h = Math.max(0, h - 1); r = Math.max(0, Math.min(r - .5, w / 2, h / 2));
  const a = (dx, dy) => (r ? `a${r} ${r} 0 0 1 ${dx} ${dy}` : '');
  return `path(evenodd, "M0 0H${W}V${H}H0Z M${x + r} ${y}H${x + w - r}${a(r, r)}V${y + h - r}${a(-r, r)}H${x + r}${a(-r, -r)}V${y + r}${a(r, -r)}Z")`;
};

export class Native {
  /** `ready` tells whether the system may show the picture now; `say` a word for the user when it cannot. */
  constructor(screen, { ready, needKey, say }) {
    Object.assign(this, { screen, ready, needKey, say });
    this.wanted = this.on = false; this.holds = 0; this.fails = 0; this.was = '';
    if (!this.here) return;
    host.onPicture(m => this.heard(m));
    screen.onSystem = () => this.place();
    $('stageBox').addEventListener('scroll', () => this.place()); addEventListener('resize', () => this.place());
  }
  get here() { return typeof host.picture === 'function'; }

  /** As chosen in the settings, and again whenever the core is a new one. */
  async use(on, anew) {
    if (!this.here) return;
    if (on && !this.wanted) this.fails = 0;
    this.wanted = !!on; if (anew) this.on = false;
    await this.update();
  }
  async update() {
    const on = this.wanted && !this.holds && this.fails < 4;
    if (on === this.on) return;
    this.on = on;
    try { await host.picture(on ? 'on' : 'off'); } catch (e) { if (on) { this.on = false; this.fails = 4; this.say(e.message); } }
  }

  /** A frame went to the system; here comes only its head. */
  head(codec, ts) {
    const s = this.screen;
    if (!s.sys) { // its size is not known yet: that comes with a key frame
      const t = performance.now(); this.since ||= t;
      if (this.on && t - this.since > 700) { this.since = t; this.needKey(); }
      s.codec = codec; return;
    }
    this.since = 0; s.seen(codec, ts); this.place();
  }
  heard(m) {
    if (!this.on) return;
    if (m.fail) {
      if (++this.fails >= 4) { this.update(); this.say(m.fail); } else this.needKey();
      return;
    }
    clearTimeout(this.calm); this.calm = setTimeout(() => { this.fails = 0; }, 10000);
    if (this.ready()) this.screen.system(m.w, m.h);
  }

  /** The canvas has the phone's picture, until `give`. */
  async take() {
    clearTimeout(this.later); this.later = 0;
    if (this.kept) this.kept = false; else this.holds++; // still held from just before
    if (!this.screen.sys) return this.update();
    await this.update(); this.needKey();
    for (let i = 0; this.screen.sys; i++) {
      if (i === 100) { this.give(true); throw new Error('ยังไม่มีภาพจากมือถือ ลองอีกครั้ง'); }
      if (i % 25 === 24) this.needKey();
      await nap(40);
    }
  }
  /** Not at once: several screenshots often follow each other. */
  give(now) {
    if (now || !this.here) { this.holds--; this.update(); return; }
    if (this.holds > 1) { this.holds--; return; }
    this.kept = true;
    this.later = setTimeout(() => { this.kept = false; this.holds--; this.update(); }, 3000);
  }

  /** Tells the program where the picture lies, and makes the hole there. Cheap while nothing moved: it runs with every picture. */
  place() {
    if (!this.here) return;
    const s = this.screen, c = $('screen'), box = $('stageBox'), bezel = $('bezel'), on = !!s.sys && s.w > 0 && document.body.className === 'live' && c.clientWidth > 0;
    if (!on) {
      if (!this.was) return;
      this.was = ''; root.remove('native'); this.under?.remove(); this.back?.remove(); this.under = this.back = null; bezel.style.clipPath = '';
      host.picture('place', null).catch(() => {});
      return;
    }
    const p = c.getBoundingClientRect(), b = box.getBoundingClientRect(), r = parseFloat(c.style.borderRadius) || 0, side = s.rot % 180 !== 0;
    const crop = side ? [s.h, s.w] : [s.w, s.h], back = box.style.background;
    const at = { box: [b.x, b.y, b.width, b.height], at: [p.x, p.y, p.width, p.height], r, rot: s.rot, crop, full: s.sys, tall: innerHeight };
    const now = JSON.stringify([at, innerWidth, innerHeight, back, bezel.hidden, bezel.style.cssText.replace(/clip-path.*?;/, '')]);
    if (now === this.was) return;
    this.was = now;
    host.picture('place', at).catch(() => {});
    if (!this.under) {
      this.under = el('div', { id: 'under' }); document.body.append(this.under);
      this.back = el('div', { id: 'behind' }); box.prepend(this.back);
      root.add('native');
    }
    // what of the picture is in the window: a zoomed one reaches out of its box
    const x = Math.max(p.x, b.x), y = Math.max(p.y, b.y), w = Math.min(p.right, b.right) - x, h = Math.min(p.bottom, b.bottom) - y;
    this.under.style.clipPath = around(innerWidth, innerHeight, x, y, w, h, r);
    this.back.style.background = back; this.back.hidden = !back;
    this.back.style.clipPath = around(b.width, b.height, x - b.x, y - b.y, w, h, r);
    if (!bezel.hidden) { const z = bezel.getBoundingClientRect(); bezel.style.clipPath = around(z.width, z.height, x - z.x, y - z.y, w, h, r); }
  }
}
