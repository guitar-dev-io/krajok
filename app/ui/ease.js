// The quality on a network that gets slow and gets better: a step down when pictures queue up, and back up the same steps when they
// no longer do. Every step starts the stream again, so the way up is slow, and slower each time that it turned out too early.
// Fed once a second with what the core says of the stream; it only decides, app.js does it.

const SIZES = [1080, 720, 540, 480];
const BEHIND = 700, FLUENT = 200; // ms behind the best of this connection
const DOWN = 4, UP = 20, LONGEST = 600, PROVEN = 120; // seconds

export class Ease {
  constructor() { this.reset(); }
  /** Another quality was chosen, or another phone: nothing of before counts. */
  reset() { this.steps = []; this.fresh(); }
  /** Another way to the same phone: what was learned about the old one says nothing. */
  fresh() { this.wait = UP; this.since = null; this.again(); }
  /** A new stream: its delay is counted from its own best. */
  again() { this.slow = this.good = 0; }

  /** What goes over the chosen quality now, or null. */
  get now() { return this.steps.at(-1) ?? null; }

  /** `asked`: the quality in use, `may`: whether the picture may be interrupted to become better. Returns 'down', 'up' or null. */
  tick(net, asked, may = true) {
    if (this.since !== null && ++this.since >= PROVEN) { this.wait = UP; this.since = null; } // the last step up was right
    this.slow = net.lag > BEHIND ? this.slow + 1 : 0;
    if (net.lag > FLUENT) this.good = 0; else if (net.fps > 0) this.good++; // a screen that stands still sends nothing, and tells nothing
    if (this.slow >= DOWN) {
      this.slow = 0;
      const size = SIZES.find(s => s < (asked.size || 1081));
      if (!size) return null;
      if (this.since !== null) this.wait = Math.min(LONGEST, this.wait * 2);
      this.since = null;
      this.steps.push({ size, mbps: Math.max(1.5, (asked.mbps || 16) / 2) });
      return 'down';
    }
    if (!this.now || this.good < this.wait || !may) return null;
    this.steps.pop(); this.good = 0; this.since = 0;
    return 'up';
  }
}
