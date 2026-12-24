import { Terminal } from './vendor/xterm.js';
import { FitAddon } from './vendor/addon-fit.js';
import { tr } from './lang.js';

// A terminal of the computer: core/src/term.rs runs the user's own shell, with adb pointed at `serial`. It is shown under the
// phone's screen (termpane.js) and in windows of its own (term.js). lang.js leaves alone what is inside `.xterm`.

const host = window.host, mac = host.platform === 'darwin';

export function terminal(box, { serial = '', size = 13, close = () => {} }) {
  const term = new Terminal({
    fontFamily: 'Menlo, Consolas, "Courier New", "Thonburi", "Leelawadee UI", monospace', fontSize: size, cursorBlink: true, scrollback: 10000, macOptionIsMeta: false,
    theme: { background: '#14191a', foreground: '#dfe7e6', cursor: '#74d3c2', cursorAccent: '#14191a', selectionBackground: '#3a5a56' },
  });
  const fit = new FitAddon();
  term.loadAddon(fit); term.open(box); fit.fit();

  let ws = null, ended = true, shut = false;
  const say = m => { if (ws?.readyState === 1) ws.send(typeof m === 'string' ? new TextEncoder().encode(m) : JSON.stringify(m)); };
  const over = s => { if (ended || shut) return; ended = true; term.write(`\r\n\x1b[2m${s} ${tr('กด Enter เพื่อเริ่มใหม่')}\x1b[0m\r\n`); };
  async function start() {
    ended = false;
    let e; try { e = await host.endpoint(); } catch (x) { return over(tr(x.message)); }
    if (shut) return;
    const s = ws = new WebSocket(`ws://127.0.0.1:${e.port}/ws?token=${e.token}&term=1`);
    s.binaryType = 'arraybuffer';
    s.onopen = () => say({ cols: term.cols, rows: term.rows, serial });
    s.onmessage = m => {
      if (ws !== s) return;
      if (typeof m.data !== 'string') { const b = new Uint8Array(m.data); term.write(b, () => { if (ws === s) say({ got: b.length }); }); return; } // the core waits for what is not drawn yet
      const d = JSON.parse(m.data);
      over(d.error ? `${tr('เปิดเทอร์มินัลไม่ได้')}: ${d.error}` : `${tr('เชลล์จบแล้ว')}${d.code ? ` (${d.code})` : ''}`);
    };
    s.onclose = () => { if (ws === s) over(tr('เทอร์มินัลหยุดทำงาน')); };
  }
  term.onData(d => { if (!ended) say(d); else if (d === '\r') { term.reset(); start(); } });
  term.onResize(({ cols, rows }) => say({ cols, rows }));
  let later = 0;
  const seen = new ResizeObserver(() => { clearTimeout(later); later = setTimeout(() => { if (!shut && box.clientHeight > 40 && box.clientWidth > 80) fit.fit(); }, 60); });
  seen.observe(box);

  // The program has no Edit menu, as the keyboard is the phone's: copy and paste are done here. Ctrl+C is the shell's, but on Windows it copies what is marked.
  const copy = () => { const x = term.getSelection(); if (x) { host.copy(x); term.clearSelection(); } return !!x; };
  const paste = async () => { const x = await host.paste(); if (x && !shut) term.paste(x); term.focus(); };
  const keys = { KeyC: e => copy() || mac || e.shiftKey, KeyV: () => (paste(), true), ...(mac && { KeyK: () => (term.clear(), true), KeyA: () => (term.selectAll(), true), KeyW: () => (close(), true) }) };
  term.attachCustomKeyEventHandler(e => {
    const own = mac ? e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey : e.ctrlKey && !e.altKey && !e.metaKey;
    if (!own || !keys[e.code]) return true;
    if (e.type === 'keydown' && !keys[e.code](e)) return true;
    e.preventDefault(); e.stopPropagation(); return false; // not a shortcut of the window as well
  });
  box.addEventListener('contextmenu', e => { e.preventDefault(); if (!copy()) paste(); }); // as in the terminals of Windows
  start();
  return {
    term, focus: () => term.focus(), type: s => { if (!ended) say(s); term.focus(); },
    end() { shut = true; seen.disconnect(); clearTimeout(later); ws?.close(); ws = null; term.dispose(); },
  };
}
