// What every part of the window uses: the page's elements, the host, the toast, and the state app.js shares.

export const $ = id => document.getElementById(id), host = window.host, mac = host.platform === 'darwin', root = document.documentElement.classList;
export const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

/** The window's state and actions, as app.js has them: it fills this in with getters, so each read is the value of now. */
export const ctx = {};

let toastT;
export function placeToast() { // over the phone, not over the toolbar; again whenever the window changes
  const box = $('toast'), r = ctx.live ? $('stageBox').getBoundingClientRect() : null, ok = r?.width > 0;
  box.style.left = ok ? `${r.left + r.width / 2}px` : ''; box.style.setProperty('--w', ok ? `${r.width}px` : '100vw');
}
export function toast(t, act, ms = 4500) {
  const box = $('toast'), hide = () => box.classList.remove('on');
  const x = el('button', { className: 'x', title: 'ปิด', ariaLabel: 'ปิด', onclick: hide }); x.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  box.replaceChildren(el('span', { textContent: t }), ...(act ? [el('button', { textContent: act[0], onclick: () => { hide(); act[1](); } })] : []), x);
  placeToast(); box.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('on'), ms);
}
/** A button of the bar or the menu that is on or off. */
export const press = (...a) => ctx.press(...a);
