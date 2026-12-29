// Mouse, wheel and keyboard to fingers and keys.
import { Capture } from './capture.js';
import { place } from './map.js';
const K = {};
'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach((c, i) => { K['Key' + c] = 4 + i; });
'1234567890'.split('').forEach((c, i) => { K['Digit' + c] = 0x1e + i; });
Object.assign(K, {
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c, Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30,
  Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35, Comma: 0x36, Period: 0x37, Slash: 0x38, CapsLock: 0x39,
  Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e, ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3, ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
  NumpadEnter: 0x28, IntlBackslash: 0x64,
});
const clamp = v => Math.min(1, Math.max(0, v));

export class Input {
  constructor(cv, screen, send, opt) {
    Object.assign(this, { cv, screen, send, opt });
    this.f = new Map();      // finger id -> last place on the shown picture
    this.keys = new Set();   // HID usages held
    this.held = new Map();   // game control -> finger id
    this.lifts = new Map();  // game control that taps once -> what lifts its finger
    this.real = new Map();   // pointer id of a touch screen -> finger id
    this.on = false; this.still = false; this.game = null; this.editing = false;
    cv.addEventListener('pointerdown', e => this.down(e));
    cv.addEventListener('pointermove', e => this.move(e));
    cv.addEventListener('pointerup', e => this.up(e));
    cv.addEventListener('pointercancel', e => this.up(e));
    cv.addEventListener('lostpointercapture', e => this.lost(e));
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('wheel', e => this.wheel(e), { passive: false });
    window.addEventListener('keydown', e => this.key(e, true));
    window.addEventListener('keyup', e => this.key(e, false));
    window.addEventListener('blur', () => this.uncapture());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.uncapture(); });
    // Relative Pointer: the phone has a pointer of its own that only knows how far it is moved
    this.capture = new Capture({
      take: opt.take, clean: () => this.release(), changed: opt.onCapture,
      lock: () => {
        if (!document.hasFocus()) throw new Error('no focus');
        return cv.requestPointerLock({ unadjustedMovement: true }).catch(e => { if (e.name === 'NotSupportedError') return cv.requestPointerLock(); throw e; }); // Android accelerates it by itself
      },
      unlock: () => { if (this.locked) document.exitPointerLock(); },
    }, { mac: opt.mac });
    document.addEventListener('pointerlockchange', () => { if (this.opt.relative() || this.capture.state !== 'free') return this.capture.locked(this.locked); if (!this.locked) this.lookEnd(); opt.onLock(this.locked); });
  }

  get locked() { return document.pointerLockElement === this.cv; }
  /** Taking input: with a phone open, and not only to be watched (view only). */
  get on() { return this.live && !this.still; }
  set on(v) { this.live = v; }

  /** The place under the mouse on the shown picture; null beside the picture. `held`: a finger that is down stays at the edge. */
  at(e, held) { return place(this.cv.getBoundingClientRect(), this.screen.w, this.screen.h, e.clientX, e.clientY, held); }

  /** From the shown picture to what the core is told. */
  out(x, y) { return this.opt.asShown() ? [x, y] : this.screen.toPhone(x, y); }

  touch(list) { // [id, x, y, down]
    if (!list.length) return;
    this.opt.relay?.({ touch: list });
    this.send({ op: 'touch', c: list.map(([id, x, y, down]) => {
      down ? this.f.set(id, [x, y]) : this.f.delete(id);
      const [px, py] = this.out(clamp(x), clamp(y));
      return { id, x: px, y: py, down };
    }) });
  }

  press(u, d) { this.send({ op: 'key', u, d }); this.opt.relay?.({ key: [u, d] }); }

  /** The same as was done in the window that leads (group.js), for this phone: nothing of it is passed on. */
  echo(m) {
    if (!this.on || this.editing || this.opt.relative()) return;
    if (m.touch && this.opt.can('touch')) this.touch(m.touch);
    else if (m.key && this.opt.can('keys')) { const [u, d] = m.key; d ? this.keys.add(u) : this.keys.delete(u); this.press(u, d); }
    else if (m.hover && this.opt.pointer()) { const [x, y] = this.out(...m.hover); this.send({ op: 'hover', x, y }); }
    else if (m.wheel && this.opt.can('touch')) {
      const [x, y, n] = m.wheel, r = this.cv.getBoundingClientRect();
      this.wheel({ preventDefault() {}, deltaX: 0, deltaY: -n * 24 / this.opt.speed(), deltaMode: 0, clientX: r.x + x * r.width, clientY: r.y + y * r.height });
    } else if (m.button) this.opt.button(m.button);
    else if (m.text) this.opt.text(m.text);
  }

  down(e) {
    if (!this.on || this.editing) return;
    this.cv.focus();
    const at = this.at(e);
    if (this.pick) { if (e.button === 0 && at) { const p = this.pick; this.pick = null; p(this.out(...at)); } return; }
    if (this.opt.relative()) { e.preventDefault(); this.clicked = !this.capture.held; return this.relative(e); }
    if (!at && (!this.locked || e.pointerType === 'touch')) return;
    if (!this.opt.can('touch')) return this.opt.unsupported('การแตะหน้าจอ');
    if (e.pointerType === 'touch' && this.opt.can('multi')) { // a touch screen: each finger is one on the phone
      const id = this.f.has(0) ? this.finger() : 0;
      if (id < 0) return;
      try { this.cv.setPointerCapture(e.pointerId); } catch { /* already gone */ }
      this.real.set(e.pointerId, id);
      return this.touch([[id, ...at, true]]);
    }
    if (this.locked) return this.control('Mouse' + e.button, true);
    if (e.button === 2) return this.opt.button(this.opt.alt());
    if (e.button === 1) { e.preventDefault(); return this.opt.button('switcher'); }
    if (e.button !== 0) return;
    this.scrollEnd();
    try { this.cv.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
    const [x, y] = at;
    this.drag = true; this.pinch = e.altKey && this.opt.can('multi');
    this.touch(this.pinch ? [[0, x, y, true], [1, 1 - x, 1 - y, true]] : [[0, x, y, true]]);
  }

  move(e) {
    if (!this.on) return;
    if (this.opt.relative()) return this.relative(e);
    if (this.real.has(e.pointerId)) return this.touch([[this.real.get(e.pointerId), ...this.at(e, true), true]]);
    if (this.locked) return this.look(e.movementX, e.movementY);
    if (!this.drag) {
      const at = this.opt.pointer() && !this.editing && !this.pick && document.hasFocus() && this.at(e); // not on the way to another window
      if (at) { const [px, py] = this.out(...at); this.send({ op: 'hover', x: px, y: py }); this.opt.relay?.({ hover: at }); }
      return;
    }
    const [x, y] = this.at(e, true);
    this.touch(this.pinch ? [[0, x, y, true], [1, 1 - x, 1 - y, true]] : [[0, x, y, true]]);
  }

  // Every event has all the buttons, so none stays down by itself.
  relative(e, v = 0, h = 0) {
    if (this.capture.held) this.send({ op: 'mouse', b: e.buttons & 31, x: e.type === 'pointermove' ? e.movementX : 0, y: e.type === 'pointermove' ? e.movementY : 0, v, h });
  }

  up(e) {
    if (this.opt.relative()) { // the click that takes the mouse is not one for the phone
      if (this.capture.held) return this.relative(e);
      if (this.on && !this.editing && this.clicked && e.type === 'pointerup' && !e.buttons) this.capture.take();
      this.clicked = false;
      return;
    }
    if (this.real.has(e.pointerId)) { const id = this.real.get(e.pointerId); this.real.delete(e.pointerId); return this.touch([[id, ...this.at(e, true), false]]); }
    if (this.locked) return this.control('Mouse' + e.button, false);
    if (!this.drag || (e.type === 'pointerup' && e.button !== 0)) return;
    const [x, y] = this.at(e, true);
    this.drag = false;
    this.touch(this.pinch ? [[0, x, y, false], [1, 1 - x, 1 - y, false]] : [[0, x, y, false]]);
  }

  // The browser took the mouse away in the middle of a press. After an ordinary up there is nothing left to lift.
  lost(e) {
    if (this.real.has(e.pointerId)) return this.up(e);
    if (!this.drag) return;
    this.drag = false;
    this.touch([0, 1].filter(id => this.f.has(id) && (!id || this.pinch)).map(id => [id, ...this.f.get(id), false]));
  }

  // The wheel is a finger that drags by the same distance and lifts when the wheel rests.
  wheel(e) {
    e.preventDefault();
    if (this.on && this.opt.relative()) { const k = this.opt.speed() / (e.deltaMode ? 3 : 100); return this.relative(e, -e.deltaY * k, e.deltaX * k); } // in steps of a wheel
    if (this.opt.zoom && (this.opt.mac ? e.metaKey : e.ctrlKey)) return this.opt.zoom(-Math.sign(e.deltaY));
    if (!this.on || this.drag || this.locked || this.editing) return;
    const at = this.at(e);
    if (!at && !this.scroll) return;
    if (!this.opt.can('touch')) return this.opt.unsupported('การเลื่อนหน้าจอ');
    const r = this.cv.getBoundingClientRect(), unit = (e.deltaMode === 1 ? 20 : 1) * this.opt.speed();
    if (at && this.opt.pointer() && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) { // a mouse of its own has a wheel
      this.spin = (this.spin || 0) - e.deltaY * unit / 24;
      const n = Math.trunc(this.spin), [x, y] = this.out(...at);
      if (n) { this.spin -= n; this.send({ op: 'wheel', x, y, n }); this.opt.relay?.({ wheel: [...at, n] }); }
      return;
    }
    const dx = -e.deltaX * unit / r.width, dy = -e.deltaY * unit / r.height;
    let s = this.scroll;
    if (!s) {
      const [x, y] = at;
      s = this.scroll = { x: Math.min(.95, Math.max(.05, x)), y: Math.min(.92, Math.max(.08, y)) };
      this.touch([[0, s.x, s.y, true]]);
    }
    s.x += dx; s.y += dy;
    if (s.x < .02 || s.x > .98 || s.y < .03 || s.y > .97) return this.scrollEnd(); // out of room: the next step starts again
    this.touch([[0, s.x, s.y, true]]);
    clearTimeout(s.t);
    s.t = setTimeout(() => this.scrollEnd(), 90);
  }

  scrollEnd() {
    const s = this.scroll;
    if (!s) return;
    clearTimeout(s.t); this.scroll = null;
    this.touch([[0, clamp(s.x), clamp(s.y), false]]);
  }

  typing(t) { return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.closest?.('dialog')); }

  key(e, down) {
    const cmd = this.opt.mac ? e.metaKey : e.ctrlKey;
    if (down && cmd && e.shiftKey && this.opt.shortcut(e.code)) { e.preventDefault(); this.releaseKeys(); return; }
    if (!this.on || this.editing || this.typing(e.target) || document.querySelector('dialog[open],:popover-open')) return;
    if (this.opt.mac && cmd && ['KeyQ', 'KeyH', 'KeyM'].includes(e.code)) return;
    if (!this.opt.mac && e.altKey && e.code === 'F4') return;
    const uhid = this.opt.uhid();
    if (this.opt.relative()) {
      const how = this.capture.key(e.code, down, e.repeat);
      if (how === 'host') { e.preventDefault(); if (this.opt.mac && !down && e.code.startsWith('Meta')) this.releaseKeys(); return; } // macOS hides the key-ups under Command
      if (how === 'ctrl' && K[e.code] && e.code !== 'KeyV' && !this.keys.has(0xe3)) { this.keys.add(0xe3); this.press(0xe3, true); }
    }
    if (this.game && !cmd) {
      if (e.code === 'Backquote') { e.preventDefault(); if (down && !e.repeat) this.locked ? document.exitPointerLock() : this.cv.requestPointerLock(); return; }
      if (e.repeat ? this.bound(e.code) : this.control(e.code, down)) { e.preventDefault(); return; }
    }
    // a button that has the focus keeps Space, Enter and Tab
    if (e.target.tagName === 'BUTTON' && ['Space', 'Enter', 'NumpadEnter', 'Tab'].includes(e.code)) return;
    e.preventDefault();
    if (cmd && e.code === 'KeyV') { if (down && !e.repeat) { this.releaseKeys(); this.opt.paste(); } return; }
    if (e.repeat && !this.opt.repeats()) return; // an iPhone repeats keys by itself
    let u = K[e.code];
    if (!u) return;
    if (!this.opt.can('keys')) { if (down && u < 0xe0) this.opt.unsupported('คีย์บอร์ด'); return; }
    if (uhid.keyboard && this.opt.mac && u === 0x39) { this.press(u, true); this.press(u, false); return; } // a Mac says down for on and up for off
    if (!this.opt.mac && (u === 0xe0 || u === 0xe4)) u += 3; // Ctrl on Windows does what Command does
    if (down ? this.keys.has(u) && !e.repeat : !this.keys.has(u)) return;
    down ? this.keys.add(u) : this.keys.delete(u);
    this.press(u, down);
    if (this.opt.mac && !down && (u === 0xe3 || u === 0xe7)) this.releaseKeys(); // macOS hides the key-ups under Command
  }

  // ---- game controls: { type: 'tap'|'stick'|'look', x, y, r, key, press: 'toggle'|'once', keys:[up,left,down,right] } ----

  bound(code) { return this.game.some(c => c.type === 'stick' ? c.keys.includes(code) : c.type === 'tap' && c.key === code); }

  finger() { for (let i = 1; i < 5; i++) if (!this.f.has(i)) return i; return -1; }

  control(code, down) {
    if (!this.game) return false;
    let hit = false;
    for (const c of this.game) {
      if (c.type === 'tap' && c.key === code) {
        hit = true;
        if (down && !this.held.has(c)) {
          const id = this.finger();
          if (id < 0) continue;
          this.held.set(c, id); this.touch([[id, c.x, c.y, true]]);
          if (c.press === 'once') this.lifts.set(c, setTimeout(() => this.lift(c), 50)); // long enough for a game that looks once a frame
          if (c.press === 'toggle') this.opt.onHeld?.();
        } else if (c.press === 'toggle' ? down : !down && c.press !== 'once') this.lift(c);
      } else if (c.type === 'stick' && c.keys.includes(code)) {
        hit = true;
        c.on ??= new Set();
        down ? c.on.add(code) : c.on.delete(code);
        this.stick(c);
      }
    }
    return hit;
  }

  lift(c) {
    clearTimeout(this.lifts.get(c)); this.lifts.delete(c);
    const id = this.held.get(c);
    if (!id) return;
    this.held.delete(c); this.touch([[id, c.x, c.y, false]]);
    if (c.press === 'toggle') this.opt.onHeld?.();
  }

  stick(c) {
    const has = i => (c.on.has(c.keys[i]) ? 1 : 0);
    let dx = has(3) - has(1), dy = has(2) - has(0);
    const len = Math.hypot(dx, dy) || 1, aspect = this.screen.w / this.screen.h || 1;
    dx = dx / len * c.r; dy = dy / len * c.r * aspect; // r is a share of the width
    const id = this.held.get(c);
    if (!c.on.size) { if (id) { this.held.delete(c); this.touch([[id, c.x, c.y, false]]); } return; }
    if (id) return this.touch([[id, c.x + dx, c.y + dy, true]]);
    const n = this.finger();
    if (n < 0) return;
    this.held.set(c, n);
    this.touch([[n, c.x, c.y, true]]); // games want the stick to start in the middle
    setTimeout(() => { if (this.held.get(c) === n) this.stick(c); }, 16);
  }

  look(mx, my) {
    const c = this.game?.find(k => k.type === 'look');
    if (!c || (!mx && !my)) return;
    const r = this.cv.getBoundingClientRect(), k = c.speed ?? 1;
    let s = this.lookAt;
    if (!s) {
      const id = this.finger();
      if (id < 0) return;
      s = this.lookAt = { id, x: c.x, y: c.y };
      this.touch([[id, s.x, s.y, true]]);
    }
    s.x += mx / r.width * k; s.y += my / r.height * k;
    if (Math.abs(s.x - c.x) > c.r || Math.abs(s.y - c.y) > c.r * 1.2 || s.x < .01 || s.x > .99 || s.y < .01 || s.y > .99) return this.lookEnd();
    this.touch([[s.id, s.x, s.y, true]]);
    clearTimeout(s.t);
    s.t = setTimeout(() => this.lookEnd(), 250);
  }

  lookEnd() {
    const s = this.lookAt;
    if (!s) return;
    clearTimeout(s.t); this.lookAt = null;
    this.touch([[s.id, s.x, s.y, false]]);
  }

  releaseKeys() { for (const u of this.keys) this.press(u, false); this.keys.clear(); }

  // Nothing may stay pressed on the phone when the window stops listening.
  // `all`: also what a led pointer was still to do. Without it a tap that is on its way goes on.
  release(all) {
    this.releaseKeys();
    clearTimeout(this.scroll?.t); clearTimeout(this.lookAt?.t);
    this.scroll = this.lookAt = null; this.drag = false; this.real.clear();
    const stuck = [...this.held.keys()].some(c => c.press === 'toggle');
    for (const t of this.lifts.values()) clearTimeout(t);
    this.lifts.clear(); this.held.clear();
    if (stuck) this.opt.onHeld?.();
    this.game?.forEach(c => c.on?.clear());
    this.touch([...this.f].map(([id, [x, y]]) => [id, x, y, false]));
    this.clicked = false;
    const u = this.opt.uhid();
    const led = this.opt.pointer();
    if (led ? all : u.mouse || u.keyboard) this.send({ op: 'release' });
  }

  // Before anything that needs the computer's mouse: a dialog, another window, the end.
  uncapture() { if (this.capture.state === 'free') { this.capture.release(); this.release(true); } else this.capture.release(); }

  setGame(g) { this.release(); if (!g && this.locked) document.exitPointerLock(); this.game = g; }
}
