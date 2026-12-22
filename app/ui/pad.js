// Game controllers of this computer, sent to the phone as they change. Only the window that has the focus sends.
export class Pads {
  constructor(send, may) {
    Object.assign(this, { send, may });
    this.sent = new Map(); // index -> last state
    const wake = () => { if (!this.raf) this.raf = requestAnimationFrame(() => this.tick()); };
    this.wake = wake;
    addEventListener('gamepadconnected', wake); addEventListener('focus', wake);
    addEventListener('blur', () => this.rest());
  }

  static read(p) {
    let u = 0;
    p.buttons.forEach((b, i) => { if (b.pressed && i < 17) u |= 1 << i; });
    const near = v => (Math.abs(v) < .06 ? 0 : Math.round(v * 500) / 500); // worn sticks never rest
    return { u: u >>> 0, axes: [near(p.axes[0] ?? 0), near(p.axes[1] ?? 0), near(p.axes[2] ?? 0), near(p.axes[3] ?? 0), near(p.buttons[6]?.value ?? 0), near(p.buttons[7]?.value ?? 0)] };
  }

  tick() {
    this.raf = 0;
    if (!this.may()) return this.stop();
    if (!document.hasFocus()) return;
    const all = [...navigator.getGamepads()].filter(p => p?.connected && p.mapping === 'standard' && p.index < 8);
    for (const p of all) this.put(p.index, Pads.read(p));
    for (const n of [...this.sent.keys()]) if (!all.some(p => p.index === n)) this.off(n);
    if (all.length) this.wake();
  }

  put(n, s) {
    const k = JSON.stringify(s);
    if (this.sent.get(n) === k) return;
    this.sent.set(n, k);
    this.send({ op: 'pad', n, on: true, ...s });
  }
  off(n) { this.sent.delete(n); this.send({ op: 'pad', n, on: false }); }

  /** Lets go of everything, and keeps the controllers plugged in. */
  rest() { for (const n of this.sent.keys()) this.put(n, { u: 0, axes: [0, 0, 0, 0, 0, 0] }); }
  stop() { for (const n of [...this.sent.keys()]) this.off(n); }
}
