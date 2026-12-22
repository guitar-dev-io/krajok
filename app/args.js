'use strict';
// The ways of input on the command line, spelled as scrcpy spells them. They count for this run and are not saved.
const MODES = ['sdk', 'uhid'], POINTER = ['direct', 'relative'];

function parse(argv) {
  const r = { bad: [] };
  const set = (what, mode, said) => { if ((what === 'pointer' ? POINTER : MODES).includes(mode)) r[what] = mode; else r.bad.push(said); };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]), m = /^--(mouse|keyboard|pointer-mode)(?:=(.*))?$/.exec(a);
    if (m) {
      const apart = m[2] === undefined && argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('-');
      const mode = apart ? String(argv[++i]) : m[2];
      set(m[1] === 'pointer-mode' ? 'pointer' : m[1], mode, `--${m[1]}=${mode ?? ''}`);
    } else if (/^-[MK]+$/.test(a)) {
      if (a.includes('M')) r.mouse = 'uhid';
      if (a.includes('K')) r.keyboard = 'uhid';
    }
  }
  return r;
}
module.exports = { parse };
