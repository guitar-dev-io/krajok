import { el, host, ctx } from './base.js';

// App Mode's launcher: the apps of an Android that are opened in windows of their own, those that were starred.
// What was only opened is not shown anywhere. A phone is known by its serial, which stays when it moves from the cable to
// Wi-Fi; the udid it has now opens it.

const keyOf = (udid, serial) => serial || udid;
export const favs = key => (ctx.set.appFav || []).filter(f => f.key === key);
export const isFav = (key, pkg) => favs(key).some(f => f.pkg === pkg);

export function toggleFav(key, udid, pkg, name) {
  const all = ctx.set.appFav || [], on = !isFav(key, pkg);
  ctx.put('appFav', on ? [...all, { key, udid, pkg, name }] : all.filter(f => !(f.key === key && f.pkg === pkg)));
  return on;
}

export const open = (udid, a, key) => host.openApp(udid, a.pkg, a.name, key);

/** A row of buttons that open the starred apps in windows of their own; nothing when there are none. */
export function strip(udid, serial, n, after) {
  const key = keyOf(udid, serial), list = favs(key).slice(0, n);
  if (!list.length) return null;
  return el('div', { className: 'chips' }, ...list.map(a => el('button', {
    type: 'button', className: 'chip fav', textContent: '★ ' + a.name, title: 'เปิดในหน้าต่างแยก',
    onclick: e => { e.stopPropagation(); open(udid, a, key); after?.(); },
  })));
}
export { keyOf };
