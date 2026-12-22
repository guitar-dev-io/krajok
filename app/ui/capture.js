// The computer's mouse, lent to the phone: who has it, and the keys that take it back.
// `env` does the work: take(on) asks the main process, lock() and unlock() the browser, clean() lifts all on the
// phone, changed(held, error) tells the user.
const AFTER_ESC = 500; // a second press of Esc in a row is still meant for this computer

export class Capture {
  constructor(env, { mac = false, now = Date.now } = {}) {
    Object.assign(this, { env, mac, now });
    this.state = 'free'; // free, taking, held
    this.run = 0; this.esc = -Infinity; this.armed = null; this.mods = new Set();
  }

  get held() { return this.state === 'held'; }

  async take() {
    if (this.state !== 'free') return;
    const run = ++this.run;
    this.state = 'taking';
    try {
      if (!await this.env.take(true)) return this.end(run);
      if (run === this.run) await this.env.lock();
    } catch (e) { return this.end(run, e); }
    if (run !== this.run && this.state === 'free') this.env.unlock(); // it was released while the lock was on its way
  }

  end(run, e) { if (run === this.run) this.release(e || new Error('taken')); }

  // The browser says that the lock came or went; it also goes without being asked, for Esc or another window.
  locked(on) {
    if (on && this.state === 'taking') { this.state = 'held'; this.env.changed(true); } else if (on && !this.held) this.env.unlock();
    else if (!on && this.held) { this.esc = this.now(); this.release(); }
  }

  release(error) {
    this.armed = null; this.mods.clear();
    if (this.state === 'free') return;
    this.run++; this.state = 'free';
    this.env.unlock(); this.env.clean(); this.env.take(false); this.env.changed(false, error);
  }

  hostKey(code) { return code === 'AltLeft' || code === 'MetaLeft' || code === 'MetaRight' || (this.mac && code === 'AltRight'); } // elsewhere, AltRight types letters

  // 'host': the phone must not get this key. 'ctrl': Command is held, which is Ctrl on the phone.
  key(code, down, repeat) {
    if (code === 'Escape') {
      if (down && this.state !== 'free') { this.esc = this.now(); this.release(); return 'host'; }
      if (down && (repeat || this.now() - this.esc < AFTER_ESC)) return 'host';
    }
    if (this.hostKey(code)) { // pressed and let go alone, it takes the mouse or gives it back
      const alone = !down && this.armed === code;
      if (down && !repeat) this.armed = this.mods.size ? null : code; else if (!down) this.armed = null;
      down ? this.mods.add(code) : this.mods.delete(code);
      if (alone) this.state === 'free' ? this.take() : this.release();
      return 'host';
    }
    if (!down) return null;
    this.armed = null;
    if (!this.mods.size) return null;
    return this.mac && [...this.mods].every(m => m.startsWith('Meta')) ? 'ctrl' : 'host';
  }
}
