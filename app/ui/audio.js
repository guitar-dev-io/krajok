// The phone's sound: Opus packets from the core, played in step with the picture.
// Packets arrive unevenly, so a little is kept waiting. How much follows the picture: more when the
// sound runs ahead of it, less when it falls behind.
const MIN = .04, HUM = 1e-6, MAX = .3;
const since = (a, b) => (a - b) | 0; // µs between two 32-bit clocks

export class Sound {
  /** `shown` tells the phone's time of the picture on the screen, or null. */
  constructor({ shown, onError }) {
    Object.assign(this, { shown, onError });
    this.volume = 1; this.muted = false; this.hold = .08; this.gaps = 0; this.played = 0;
  }

  /** Sound that the core plays itself and sends only for a recording: silent here. Two channels of 16 bits. */
  pcm(ts, data) {
    if (!this.quiet || !this.ctx) return;
    const n = data.length >> 2, v = new DataView(data.buffer, data.byteOffset), b = n && this.ctx.createBuffer(2, n, 48000);
    if (!n) return;
    for (let c = 0; c < 2; c++) { const to = b.getChannelData(c); for (let i = 0; i < n; i++) to[i] = v.getInt16(i * 4 + c * 2, true) / 32768; }
    this.put(b, ts);
  }

  static get here() { return typeof AudioDecoder === 'function'; }

  set(volume, muted) {
    this.volume = Math.min(1, Math.max(0, volume)); this.muted = !!muted;
    if (this.gain) this.gain.gain.value = this.muted || this.quiet ? 0 : this.volume;
  }

  /** `quiet`: for a recording only, nothing is heard. */
  start(quiet = false) {
    this.quiet = quiet;
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      this.ctx.resume().catch(() => {});
      this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination);
      this.mix = this.ctx.createGain(); this.mix.connect(this.gain); // before the volume: a recording has the sound as it came
    }
    this.set(this.volume, this.muted);
  }

  open() {
    this.start();
    const dec = this.dec = new AudioDecoder({
      output: d => { if (this.dec === dec) this.play(d); d.close(); },
      error: e => { if (this.dec === dec) { this.close(); this.onError(String(e.message || e)); } },
    });
    dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
  }

  push(ts, data) {
    if (this.dead) return;
    if (!this.dec) { try { this.open(); } catch (e) { this.dead = true; this.onError(String(e.message || e)); return; } }
    if (this.dec.decodeQueueSize > 25) return; // the computer is far behind
    if (this.base === undefined) this.base = ts; // decoders want time that does not wrap
    this.time = this.time === undefined ? 0 : Math.max(this.time + 1, this.time + since(ts, this.ts));
    this.ts = ts;
    this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.time, data }));
  }

  play(d) {
    const { ctx } = this, b = ctx.createBuffer(d.numberOfChannels, d.numberOfFrames, d.sampleRate);
    for (let c = 0; c < d.numberOfChannels; c++) d.copyTo(b.getChannelData(c), { planeIndex: c, format: 'f32-planar' });
    this.put(b, (this.base + d.timestamp) >>> 0);
  }

  put(b, pts) {
    const { ctx } = this, now = ctx.currentTime;
    this.steer(now);
    if (this.next === undefined && this.quiet && this.shown() != null) { // a recording is in step from its first sound on
      const d = since(pts, this.shown()) / 1e6;
      if (Math.abs(d) < 2) this.hold = Math.min(MAX, Math.max(MIN, d));
    }
    if (this.next === undefined || this.next < now + .005) { if (this.next !== undefined) this.gaps++; this.next = now + (this.quiet && this.next !== undefined ? MIN : this.hold); }
    const ahead = this.next - now;
    if (ahead > this.hold + .12) return; // too much waits: leaving a packet out catches up
    const s = ctx.createBufferSource();
    s.buffer = b; s.connect(this.mix);
    // a bit faster or slower is not heard, and brings the wait to where it should be
    // a recording is steered by its picture alone, and faster: a computer that was busy for a moment left it behind
    const d = this.quiet ? this.drift(now) ?? 0 : 0;
    s.playbackRate.value = this.quiet ? (d > .05 ? 1.03 : d > .03 ? 1.01 : d < -.03 ? .98 : 1) : ahead > this.hold + .02 ? 1.01 : ahead < this.hold - .02 ? .99 : 1;
    s.start(this.next);
    this.line = { at: this.next, pts };
    this.next += b.duration / s.playbackRate.value;
    this.played++;
  }

  /** Seconds that the picture is ahead of the sound that is heard now; null when it cannot be told. */
  drift(now = this.ctx?.currentTime) {
    const v = this.shown();
    if (v == null || !this.line) return null;
    const heard = this.line.pts + (now - (this.quiet ? 0 : this.ctx.outputLatency || 0) - this.line.at) * 1e6;
    const d = since(v, heard >>> 0) / 1e6;
    return Math.abs(d) < 2 ? d : null; // a picture that stands still says nothing
  }

  steer(now) {
    const d = this.drift(now);
    if (d === null || Math.abs(d) < .03) return;
    this.hold = Math.min(MAX, Math.max(MIN, this.hold - Math.sign(d) * .001));
  }

  /** A track of the sound for a recording. */
  track() {
    if (!this.ctx) return null;
    if (!this.tap) { // WebKit's recorder leaves out the time in which no sound comes, and pictures with it: something always does
      this.tap = this.ctx.createMediaStreamDestination();
      this.hum = this.ctx.createConstantSource(); this.hum.offset.value = HUM; this.hum.connect(this.tap); this.hum.start();
    }
    this.mix.connect(this.tap);
    return this.tap.stream.getAudioTracks()[0] ?? null;
  }
  untrack() { if (this.tap) { this.mix.disconnect(this.tap); this.hum.stop(); this.tap = this.hum = null; } }

  /** The same phone's sound comes another way from here on, with a clock of its own; a recording keeps its track. */
  again() {
    const { dec } = this;
    this.dec = null; this.next = this.line = this.base = this.time = this.ts = undefined;
    try { dec?.close(); } catch { /* already closed */ }
  }

  close() {
    const { dec, ctx } = this;
    this.dec = this.ctx = this.gain = this.mix = this.tap = this.hum = null;
    this.next = this.line = this.base = this.time = this.ts = undefined;
    this.dead = this.quiet = false; this.hold = .08;
    try { dec?.close(); } catch { /* already closed */ }
    ctx?.close().catch(() => {});
  }
}
