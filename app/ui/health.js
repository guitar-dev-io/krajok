// Why the picture is not fluent: at the way it comes by, or at this computer. Fed once a second with what was counted; no window.

const SPAN = 120, LOOK = 5, OFTEN = 3; // seconds kept, looked at, and of these how many have to be bad
const LATE = 300; // ms behind the best of this connection
const EVENTS = 40;

/** One second. `sent`: pictures that the core got from the phone, `lag`: how far behind they are; both null where that is not known.
 *  `came`: those that reached the window, `out`: decoded, `shown`: painted, `queue` and `skips`: of the decoder.
 *  `asleep`: the window is out of sight, where little is painted on purpose. `sys`: the system shows the picture, and only `shown` is known. */
export function judge(s) {
  if (!s.came && !s.sent && !s.shown) return 'still'; // a screen that stands still sends nothing
  if (s.lag > LATE) return 'way';
  if (s.asleep) return 'ok';
  // a few pictures are always on their way from one second to the next
  if (s.queue > 3 || s.skips > 0 || (s.sent >= 15 && s.came < s.sent * .7)) return 'computer';
  if (!s.sys && s.came >= 15 && s.out < s.came * .7) return 'computer';
  if (Math.min(s.came, 60) >= 15 && s.shown < Math.min(s.came, 60) * .5) return 'computer'; // a display shows 60 of 120: that is no fault
  return 'ok';
}

export class Health {
  constructor() { this.events = []; this.reset(); }
  /** Another stream. What happened before stays in the list of events. */
  reset() { this.past = []; }
  add(s) {
    this.past.push({ at: Date.now(), ...s, why: judge(s) });
    if (this.past.length > SPAN) this.past.shift();
    return this.now;
  }
  /** What holds, and not a single bad second: 'way', 'computer', 'still' or 'ok'. */
  get now() {
    const l = this.past.slice(-LOOK), n = w => l.filter(s => s.why === w).length;
    // pictures that wait in the way come in heaps, which the computer then has trouble with: the way is named first
    return n('way') >= OFTEN ? 'way' : n('way') + n('computer') >= OFTEN ? (n('way') > n('computer') ? 'way' : 'computer') : l.at(-1)?.why === 'still' ? 'still' : 'ok';
  }
  /** `what` is said to the person, `code` goes to the log, which is the same in every language. */
  event(code, what) { this.events.push({ at: Date.now(), code, what }); if (this.events.length > EVENTS) this.events.shift(); }
  /** Over the last minute, of the seconds with pictures: the usual and the worst. */
  sum(key, worst = Math.max) {
    const l = this.past.slice(-60).filter(s => s.why !== 'still' && Number.isFinite(s[key])).map(s => s[key]).sort((a, b) => a - b);
    return l.length ? [l[l.length >> 1], worst(...l)] : null;
  }
  /** To be sent to someone who helps: numbers only, and no name or number of the phone. */
  log(head) {
    const t = at => new Date(at).toISOString().slice(11, 19), v = x => String(x ?? '-');
    return [...Object.entries(head).map(([k, x]) => `${k}: ${v(x)}`), '', 'Events (UTC)', ...(this.events.length ? this.events.map(e => `${t(e.at)} ${e.code}`) : ['-']), '',
      ['time', 'sent', 'came', 'decoded', 'shown', 'queue', 'skips', 'lag_ms', 'kbps', 'gap_ms', 'cause'].join('\t'),
      ...this.past.map(s => [t(s.at), v(s.sent), s.came, s.sys ? '-' : s.out, s.shown, s.queue, s.skips, v(s.lag), v(s.kbps), s.gap, s.why + (s.asleep ? ' (hidden)' : '')].join('\t'))].join('\n') + '\n';
  }
}
