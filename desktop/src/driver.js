// For the tests only: finds and works what is on the page, as a person with a mouse and a keyboard would. dev/driver.js calls it.
(() => {
  const say = m => window.__TAURI_INTERNALS__.invoke('host', { name: 'driver', args: [m] });
  const me = window.__TAURI_INTERNALS__.metadata.currentWindow.label;
  addEventListener('error', e => { if (e.message) say({ event: 'pageerror', win: me, text: e.message }); });
  addEventListener('unhandledrejection', e => say({ event: 'pageerror', win: me, text: String(e.reason?.message || e.reason) }));
  for (const type of ['error', 'log', 'warn', 'info']) { const was = console[type]; console[type] = (...a) => { was.apply(console, a); say({ event: 'console', win: me, type: type === 'warn' ? 'warning' : type, text: a.map(x => (x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ') }); }; }

  // WebKit does not move transitions on in a window out of sight, which one of a test often is
  addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*, *::before, *::after { transition: none !important }'; const put = () => (document.hidden ? document.head.append(s) : s.remove()); put(); document.addEventListener('visibilitychange', put); });

  window.__drawAlways = true; // the tests count pictures, in sight or not

  // a pointer that is not the system's cannot be captured: done here
  let held = null;
  const cap = Element.prototype.setPointerCapture; Element.prototype.setPointerCapture = function (id) { if (id === 1) held = this; else cap.call(this, id); };
  const rel = Element.prototype.releasePointerCapture; Element.prototype.releasePointerCapture = function (id) { if (id === 1) held = null; else rel.call(this, id); };

  const norm = s => s.replace(/\s+/g, ' ').trim().toLowerCase();
  /** CSS, with Playwright's :has-text("…"). */
  function find(sel, from = [document]) {
    if (sel.startsWith('text=')) { const t = norm(sel.slice(5)), all = [...document.body.querySelectorAll('*')].filter(e => norm(e.textContent).includes(t)); return all.filter(e => !all.some(o => o !== e && e.contains(o))); }
    const m = /^(.*?):has-text\((["'])(.*?)\2\)/s.exec(sel);
    const query = (f, css) => { css = css.trim(); return css ? [...f.querySelectorAll(f === document ? css : css.replace(/(^|,)\s*(?=[^\s,])/g, '$1:scope '))] : [...f.querySelectorAll('*')]; };
    if (!m) return [...new Set(from.flatMap(f => query(f, sel)))];
    const hit = [...new Set(from.flatMap(f => query(f, m[1])))].filter(e => norm(e.textContent).includes(norm(m[3])));
    const rest = sel.slice(m[0].length), own = /^[^\s]*/.exec(rest)[0], more = rest.slice(own.length).trim();
    const kept = own ? (own.startsWith(':has-text') ? hit.filter(e => norm(e.textContent).includes(norm(/\((["'])(.*?)\1\)/.exec(own)[2]))) : hit.filter(e => e.matches(own))) : hit;
    return more ? find(more, kept) : kept;
  }
  const seen = e => { if (!e.checkVisibility()) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const off = e => !!(e.disabled || e.closest('fieldset[disabled], [inert]'));
  const mouse = { x: 0, y: 0, buttons: 0, over: null }, mods = {};
  const at = () => held?.isConnected ? held : document.elementFromPoint(mouse.x, mouse.y) || document.body;
  const BIT = { left: 1, right: 2, middle: 4 }, NUM = { left: 0, middle: 1, right: 2 };
  const fire = (t, type, button, detail = 0, more) => {
    const C = type.startsWith('pointer') ? PointerEvent : type === 'wheel' ? WheelEvent : MouseEvent;
    const e = new C(type, { bubbles: !/enter|leave/.test(type), cancelable: true, composed: true, view: window, clientX: mouse.x, clientY: mouse.y, screenX: mouse.x, screenY: mouse.y, button, buttons: mouse.buttons, detail, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...mods, ...more });
    return t.dispatchEvent(e);
  };
  function move(x, y) {
    const dx = x - mouse.x, dy = y - mouse.y; mouse.x = x; mouse.y = y;
    const t = at();
    if (t !== mouse.over) { for (const p of ['pointer', 'mouse']) { if (mouse.over?.isConnected) { fire(mouse.over, p + 'out', 0); fire(mouse.over, p + 'leave', 0); } fire(t, p + 'over', 0); fire(t, p + 'enter', 0); } mouse.over = t; }
    fire(t, 'pointermove', -1, 0, { movementX: dx, movementY: dy }); fire(t, 'mousemove', 0, 0, { movementX: dx, movementY: dy });
  }
  let pressed = null;
  function down(b = 'left', n = 1) {
    mouse.buttons |= BIT[b]; const t = pressed = at();
    const p = fire(t, 'pointerdown', NUM[b]);
    if (p && fire(t, 'mousedown', NUM[b], n)) { const f = t.closest('input, select, textarea, button, [tabindex], a[href], summary'); if (f && !off(f)) f.focus(); else document.activeElement?.blur?.(); }
    if (b === 'right') fire(t, 'contextmenu', 2);
  }
  function up(b = 'left', n = 1) {
    mouse.buttons &= ~BIT[b]; const t = at(); fire(t, 'pointerup', NUM[b]); fire(t, 'mouseup', NUM[b], n); const was = held; held = null;
    const c = was || (pressed?.contains(t) ? pressed : t.contains(pressed) ? t : null); pressed = null;
    if (!c || off(c)) return;
    if (b === 'left') { fire(c, 'click', 0, n); if (n === 2) fire(c, 'dblclick', 0, 2); } else fire(c, 'auxclick', NUM[b], n);
  }
  const CODES = { ' ': 'Space', Space: 'Space', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', '.': 'Period', ',': 'Comma', '/': 'Slash', '-': 'Minus', '=': 'Equal', '`': 'Backquote' };
  const MOD = { Shift: 'shiftKey', Control: 'ctrlKey', Alt: 'altKey', Meta: 'metaKey' };
  function key(type, k) {
    if (k === 'ControlOrMeta') k = 'Meta';
    if (MOD[k]) mods[MOD[k]] = type === 'keydown';
    let code = CODES[k] || (/^[a-z]$/i.test(k) ? 'Key' + k.toUpperCase() : /^\d$/.test(k) ? 'Digit' + k : MOD[k] ? k + 'Left' : k), name = k === 'Space' ? ' ' : /^Key.$/.test(k) ? k[3].toLowerCase() : /^Digit.$/.test(k) ? k[5] : k;
    if (name.length === 1 && mods.shiftKey) name = name.toUpperCase();
    const t = document.activeElement || document.body, go = t.dispatchEvent(new KeyboardEvent(type, { key: name, code, bubbles: true, cancelable: true, composed: true, ...mods }));
    if (type !== 'keydown' || !go) return;
    if (k === 'Escape') { // what the browser does by itself
      const p = [...document.querySelectorAll(':popover-open')].at(-1), d = [...document.querySelectorAll('dialog:modal')].at(-1);
      if (p) p.hidePopover(); else if (d && d.dispatchEvent(new Event('cancel', { cancelable: true }))) d.close();
    } else if (k === 'Enter') { if (t.matches('button, a[href]')) t.click(); else if (t.matches('input') && t.form) t.form.requestSubmit(); }
    else if (k === 'Space' && t.matches('button, input[type=checkbox]')) t.click();
    else if (k === 'Backspace' && t.matches('input, textarea')) { t.value = t.value.slice(0, -1); t.dispatchEvent(new InputEvent('input', { bubbles: true })); }
    else if (name.length === 1 && !mods.metaKey && !mods.ctrlKey && t.matches('input:not([type=checkbox]):not([type=range]), textarea')) { t.value += name; t.dispatchEvent(new InputEvent('input', { bubbles: true, data: name })); }
  }
  const wait = ms => new Promise(r => setTimeout(r, ms));
  /** The element, once it is there and as asked; or why not. */
  async function want(sel, { state = 'visible', timeout = 30000, enabled, nth = 0 } = {}) {
    const end = performance.now() + timeout;
    for (;;) {
      const all = find(sel), e = nth < 0 ? all.at(nth) : all[nth];
      if (state === 'hidden' ? !e || !seen(e) : state === 'detached' ? !e : e && (state === 'attached' || seen(e)) && (!enabled || !off(e))) return e;
      if (performance.now() > end) throw new Error(`Timeout ${timeout}ms waiting for ${sel} to be ${state}${e ? ` (there: ${e.outerHTML.slice(0, 160)})` : ''}; toast: ${document.getElementById('toast')?.innerText || ''}`);
      await wait(30);
    }
  }
  async function click(sel, o = {}) {
    const end = performance.now() + (o.timeout ?? 30000);
    for (;;) {
      const e = await want(sel, { ...o, enabled: true });
      if (o.dispatch) return void e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const a = e.getBoundingClientRect(); await wait(35); const r = e.getBoundingClientRect();
      const x = r.x + (o.position ? o.position.x : r.width / 2), y = r.y + (o.position ? o.position.y : r.height / 2), hit = document.elementFromPoint(x, y);
      const ok = e.isConnected && Math.abs(a.x - r.x) + Math.abs(a.y - r.y) < 1 && hit && (e.contains(hit) || hit.contains(e) || hit.closest('label')?.contains(e));
      if (ok || o.force) { for (const m of o.modifiers || []) key('keydown', m); move(x, y); down(o.button); up(o.button); if (o.count === 2) { down(o.button, 2); up(o.button, 2); } for (const m of o.modifiers || []) key('keyup', m); return; }
      e.scrollIntoView({ block: 'center' }); // from under a footer that stays in place
      if (performance.now() > end) throw new Error(`Timeout clicking ${sel}: ${hit ? 'covered by ' + hit.outerHTML.slice(0, 160) : 'out of the window'}`);
      await wait(50);
    }
  }
  const put = (e, v) => { e.focus(); e.value = v; for (const t of ['input', 'change']) if (t === 'input' || !e.matches('input:not([type=range]):not([type=number]), textarea')) e.dispatchEvent(new Event(t, { bubbles: true })); };
  const DO = {
    find: (s, o) => want(s, o).then(() => true), click, count: s => find(s).length, move, down, up, key,
    text: async (s, o) => (await want(s, { state: 'attached', ...o })).textContent, inner: async (s, o) => (await want(s, { state: 'attached', ...o })).innerText, texts: s => find(s).map(e => e.textContent),
    attr: async (s, n, o) => (await want(s, { state: 'attached', ...o })).getAttribute(n), value: async (s, o) => (await want(s, { state: 'attached', ...o })).value,
    visible: s => find(s).some(seen), disabled: async s => off(await want(s, { state: 'attached' })), checked: async s => (await want(s, { state: 'attached' })).checked, focused: async s => (await want(s, { state: 'attached' })) === document.activeElement,
    fill: async (s, v, o) => put(await want(s, { ...o, enabled: true }), v), focus: async s => (await want(s, { state: 'attached' })).focus(), blur: async s => (await want(s, { state: 'attached' })).blur(),
    select: async (s, v) => { const e = await want(s, { enabled: true }), o = [...e.options].find(o => o.value === String(v?.value ?? v) || o.label === (v?.label ?? v)); if (!o) throw new Error(`no option ${JSON.stringify(v)} in ${s}`); e.value = o.value; for (const t of ['input', 'change']) e.dispatchEvent(new Event(t, { bubbles: true })); },
    check: async (s, on) => { const e = await want(s, { state: 'attached', enabled: true }); if (e.checked !== on) e.click(); if (e.checked !== on) throw new Error(`${s} did not change`); },
    box: async (s, o) => { const r = (await want(s, { state: 'attached', ...o })).getBoundingClientRect(); return r.width || r.height ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; },
    fire: async (s, type, init) => { (await want(s, { state: 'attached' })).dispatchEvent(new (type.startsWith('key') ? KeyboardEvent : type.startsWith('pointer') ? PointerEvent : /^(mouse|click|contextmenu|dblclick)/.test(type) ? MouseEvent : Event)(type, { bubbles: true, cancelable: true, ...init })); },
    into: async (s, o) => { (await want(s, { state: 'attached', ...o })).scrollIntoView({ block: 'nearest' }); }, wheel: (dx, dy) => { fire(at(), 'wheel', 0, 0, { deltaX: dx, deltaY: dy }); },
    insert: t => { const e = document.activeElement; e.value += t; e.dispatchEvent(new InputEvent('input', { bubbles: true, data: t })); },
    on: async (s, f, a, o) => f(await want(s, { state: 'attached', ...o }), a), onAll: (s, f, a) => f(find(s), a),
  };
  window.__drive = (id, f) => Promise.resolve().then(f).then(value => say({ id, value: value === undefined ? null : value }), e => say({ id, error: String(e?.message || e) }));
  window.__do = (what, ...a) => DO[what](...a);
  const ready = () => say({ event: 'load', win: me });
  if (document.readyState === 'complete') ready(); else addEventListener('load', ready);
})();
