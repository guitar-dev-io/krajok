// Turns the encoded frames from the core into pictures on one canvas.
import { turned } from './map.js';
const H264 = 1, HEVC = 2, JPEG = 3, PNG = 4;

const nals = function* (b) {
  let s = -1;
  for (let i = 0; i + 3 < b.length; i++) {
    if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
      if (s >= 0) yield b.subarray(s, b[i - 1] === 0 ? i - 1 : i);
      s = i + 3; i += 2;
    }
  }
  if (s >= 0) yield b.subarray(s);
};
const hex = n => n.toString(16).padStart(2, '0').toUpperCase();

// The codec string WebCodecs wants, read from the stream's own parameter sets.
export function codecString(codec, data) {
  for (const n of nals(data)) {
    if (codec === H264 && (n[0] & 0x1f) === 7) return 'avc1.' + hex(n[1]) + hex(n[2]) + hex(n[3]);
    if (codec === HEVC && ((n[0] >> 1) & 0x3f) === 33) {
      const r = []; // without emulation prevention bytes
      for (let i = 2; i < n.length && r.length < 16; i++) { if (i > 3 && n[i] === 3 && !n[i - 1] && !n[i - 2]) continue; r.push(n[i]); }
      const p = r.slice(1); // after sps_video_parameter_set_id .. temporal_id_nesting
      let compat = ((p[1] << 24) | (p[2] << 16) | (p[3] << 8) | p[4]) >>> 0, rev = 0;
      for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
      const cons = p.slice(5, 11);
      while (cons.length && !cons[cons.length - 1]) cons.pop();
      return ['hev1.' + ['', 'A', 'B', 'C'][p[0] >> 6] + (p[0] & 31), (rev >>> 0).toString(16).toUpperCase(),
        (p[0] & 32 ? 'H' : 'L') + p[11], ...cons.map(x => x.toString(16).toUpperCase())].join('.');
    }
  }
  return null;
}

export class Screen {
  constructor(canvas, { needKey, onSize, onError, onFirst }) {
    this.cv = canvas; this.g = canvas.getContext('2d', { alpha: false, desynchronized: true });
    Object.assign(this, { needKey, onSize, onError, onFirst });
    this.onPaint = this.onSystem = null; // a recording in a frame draws each shown picture again, from this canvas
    this.crop = null; this.auto = 0; this.turn = 0;
    this.reset();
  }

  // Paints with the next refresh of the display, and does nothing while there is nothing new.
  soon() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }

  reset() {
    try { this.dec?.close(); } catch { /* already closed */ }
    this.dec = null; this.codec = 0; this.str = ''; this.waitKey = true; this.busy = false; this.queued = null;
    this.next?.close?.(); this.next = null; this.last?.close?.(); this.last = null; this.sys = null; this.onSystem?.();
    this.shown = 0; this.w = this.h = 0; this.fails = 0; this.first = false; this.pts = new Map(); this.shownPts = null; this.owed = this.wait = 0; this.gen = (this.gen || 0) + 1;
  }

  // Degrees the streamed picture is turned clockwise to be shown.
  get rot() { return (((this.codec === JPEG || this.upright ? 0 : this.auto) + this.turn) % 360 + 360) % 360; }

  push(codec, key, ts, data) {
    if (codec === JPEG || codec === PNG) return this.upright ? undefined : this.image(data);
    if (this.waitKey && !key) return;
    if (key) {
      const s = codecString(codec, data);
      if (s && (s !== this.str || !this.dec || this.dec.state !== 'configured')) this.configure(codec, s);
      this.waitKey = !this.dec;
    }
    if (!this.dec || this.dec.state !== 'configured') return;
    if (this.dec.decodeQueueSize > 8 && !key && !this.upright) { this.waitKey = true; this.needKey(); return; }
    this.t = (this.t || 0) + 16667;
    this.pts.set(this.t, ts);
    if (this.pts.size > 64) this.pts.delete(this.pts.keys().next().value);
    this.owed ||= performance.now(); this.wait++;
    try { this.dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: this.t, data })); } catch (e) { this.fail(e); }
  }

  configure(codec, str) {
    try { this.dec?.close(); } catch { /* already closed */ }
    this.codec = codec; this.str = str;
    const dec = new VideoDecoder({
      output: f => { if (this.dec !== dec) return f.close(); this.fails = 0; this.owed = this.wait = 0; this.next?.close(); this.next = f; this.soon(); },
      error: e => { if (this.dec === dec) this.fail(e); },
    });
    this.dec = dec;
    try { dec.configure({ codec: str, optimizeForLatency: true, hardwareAcceleration: this.fails > 1 ? 'prefer-software' : 'no-preference' }); } catch (e) { this.fail(e); }
  }

  /** A decoder that takes pictures and gives none back, with no error, is started again. */
  check() {
    // some hold the last few back while the picture stands still: that is no fault
    if (!this.owed || this.wait < 10 || this.upright || !this.dec || performance.now() - this.owed < 3000) return;
    const { dec } = this;
    this.fail(new Error('ตัวถอดรหัสไม่ตอบ'));
    try { dec.close(); } catch { /* already closed */ }
  }

  fail(e) {
    this.owed = this.wait = 0;
    this.dec = null; this.waitKey = true;
    if (++this.fails >= 4) return this.onError(this.codec === HEVC ? 'hevc' : String(e.message || e));
    this.needKey();
  }

  async image(data) {
    this.codec = JPEG;
    if (this.busy) { this.queued = data; return; } // only the newest waits
    this.busy = true;
    const gen = this.gen;
    try {
      for (let d = data; d; d = this.queued, this.queued = null) {
        const b = await createImageBitmap(new Blob([d]));
        if (gen !== this.gen) { b.close(); return; }
        this.next?.close(); this.next = b; this.soon();
      }
    } catch { /* a broken picture: the next one follows */ }
    if (gen === this.gen) this.busy = false;
  }

  /** The system shows the stream (native.js), whose pictures are w×h: nothing is decoded here until frames come again. */
  system(w, h) {
    if (this.dec) { try { this.dec.close(); } catch { /* already closed */ } this.dec = null; }
    this.waitKey = true; this.owed = this.wait = 0; this.next?.close?.(); this.next = null; this.last?.close?.(); this.last = null; this.pts.clear();
    this.sys = [w, h]; this.dirty = true; this.paint(); // now: what lies around it needs its size
  }
  seen(codec, ts) {
    this.codec = codec; this.shownPts = ts; this.shown++;
    const t = performance.now(); this.gap = Math.max(this.gap || 0, t - (this.at || t)); this.at = t;
  }

  repaint() { this.dirty = true; this.soon(); }

  paint() {
    if (this.next && this.sys) { this.sys = null; queueMicrotask(() => this.onSystem?.()); } // once this one is drawn
    if (this.next) { this.last?.close(); this.last = this.next; this.next = null; this.shown++; const t = performance.now(); this.gap = Math.max(this.gap || 0, t - (this.at || t)); this.at = t; } else if (!this.dirty) return;
    this.dirty = false;
    const f = this.last, { sys } = this;
    if (!f && !sys) return;
    if (!sys) this.shownPts = this.pts.get(f.timestamp) ?? null;
    let w = sys?.[0] ?? f.displayWidth ?? f.width, h = sys?.[1] ?? f.displayHeight ?? f.height;
    if (this.codec !== JPEG && !this.upright && this.crop) { // the encoder pads the picture on the right and below
      w = Math.min(w, this.crop.w); h = Math.min(h, this.crop.h);
    }
    const r = this.rot, side = r % 180 !== 0, W = side ? h : w, H = side ? w : h, g = this.g;
    if (this.w !== W || this.h !== H) {
      this.w = this.cv.width = W; this.h = this.cv.height = H;
      this.onSize(W, H);
    }
    if (sys) this.onSystem?.();
    else {
      g.setTransform(1, 0, 0, 1, W / 2, H / 2);
      g.rotate(r * Math.PI / 180);
      g.drawImage(f, 0, 0, w, h, -w / 2, -h / 2, w, h);
      this.onPaint?.();
    }
    if (!this.first) { this.first = true; this.onFirst(); }
  }

  // From a place on the shown picture (0..1) to the same place on the streamed one.
  toPhone(x, y) { return turned(this.rot, x, y); }
}
