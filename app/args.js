'use strict';
// The ways of input on the command line, spelled as scrcpy spells them. They count for this run and are not saved.
// App Mode: --start-app=<package> with -s/--serial=<serial> opens that app in a window of its own, for a shortcut on the desktop.
// A leading + (scrcpy: stop it first) is let go: Kajok never stops an app; ?name (search by name) is not taken.
const MODES = ['sdk', 'uhid'], POINTER = ['direct', 'relative'];

function parse(argv) {
  const r = { bad: [] };
  const set = (what, mode, said) => { if ((what === 'pointer' ? POINTER : MODES).includes(mode)) r[what] = mode; else r.bad.push(said); };
  const value = (i, m) => (m !== undefined ? [m, i] : argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('-') ? [String(argv[i + 1]), i + 1] : [undefined, i]);
  let pkg, serial;
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]), m = /^--(mouse|keyboard|pointer-mode)(?:=(.*))?$/.exec(a), s = /^(?:--start-app|--serial|-s)(?:=(.*))?$/.exec(a);
    if (s) {
      const [v, j] = value(i, s[1]); i = j;
      if (a.startsWith('--start-app')) { const p = (v || '').replace(/^\+/, ''); if (/^[\w.]+$/.test(p)) pkg = p; else r.bad.push(`--start-app=${v ?? ''}`); } else if (v) serial = v;
    } else if (m) {
      const apart = m[2] === undefined && argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('-');
      const mode = apart ? String(argv[++i]) : m[2];
      set(m[1] === 'pointer-mode' ? 'pointer' : m[1], mode, `--${m[1]}=${mode ?? ''}`);
    } else if (/^-[MK]+$/.test(a)) {
      if (a.includes('M')) r.mouse = 'uhid';
      if (a.includes('K')) r.keyboard = 'uhid';
    }
  }
  if (pkg) r.app = { pkg, serial: serial || '' };
  return r;
}
module.exports = { parse };
