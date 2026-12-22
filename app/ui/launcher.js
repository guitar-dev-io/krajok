import { el, host, ctx } from './base.js';

// App Mode's launcher: the apps of an Android that are opened in windows of their own, the favourites first, then those opened
// lately. A phone is known by its serial, which stays when it moves from the cable to Wi-Fi; the udid it has now opens it.

const keyOf = (udid, serial) => serial || udid;
export const favs = key => (ctx.set.appFav || []).filter(f => f.key === key);
export const isFav = (key, pkg) => favs(key).some(f => f.pkg === pkg);

export function toggleFav(key, udid, pkg, name) {
  const all = ctx.set.appFav || [], on = !isFav(key, pkg);
  ctx.put('appFav', on ? [...all, { key, udid, pkg, name }] : all.filter(f => !(f.key === key && f.pkg === pkg)));
  return on;
}

/** Favourites, then the latest others, at most `n`. */
export function quick(key, n = 6) {
  const f = favs(key).map(a => ({ ...a, fav: true })), seen = new Set(f.map(a => a.pkg));
  const r = (ctx.set.appRecent || []).filter(a => a.key === key && !seen.has(a.pkg));
  return [...f, ...r].slice(0, n);
}

export const open = (udid, a, key) => host.openApp(udid, a.pkg, a.name, key);

/** A row of buttons that open apps in windows of their own; nothing when there are none. */
export function strip(udid, serial, n, after) {
  const key = keyOf(udid, serial), list = quick(key, n);
  if (!list.length) return null;
  return el('div', { className: 'chips' }, ...list.map(a => el('button', {
    type: 'button', className: 'chip' + (a.fav ? ' fav' : ''), textContent: (a.fav ? '★ ' : '') + a.name, title: 'เปิดในหน้าต่างแยก',
    onclick: e => { e.stopPropagation(); open(udid, a, key); after?.(); },
  })));
}
export { keyOf };
