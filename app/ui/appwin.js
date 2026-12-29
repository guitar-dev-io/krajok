import { $, toast, ctx } from './base.js';

// App Mode in its window: the app's display takes the window's shape (scrcpy's flex display), and an app that ended on it
// (Back on its first page, or it stopped) can be started again. Only for a window of an app: the phone's own screen keeps its size.

let k = 0, t = 0, gone = false, asked = null;
const own = () => !!ctx.live?.app && !!ctx.live.caps?.resize;

/** A new stream: the phone's pixels to one of the window's are learnt again from its first picture. */
export function appStart() { k = 0; gone = false; asked = null; clearTimeout(settling); settling = 0; }
/** A picture of the size that the window asked for: it was made for the window as it is, which is not to be fitted to it again. */
export const appAsked = (w, h) => !!asked && Math.abs(asked[0] - w) <= 8 && Math.abs(asked[1] - h) <= 8;

/** The first picture: the window is fitted to it, and once it rests, how many of the phone's pixels go to one of the window's. */
export function appPicture() {
  if (own() && !k && !settling) settle();
}
let settling = 0;
function settle() {
  clearTimeout(settling);
  settling = setTimeout(() => {
    settling = 0;
    const b = $('stageBox');
    if (own() && b.offsetHeight && ctx.screen.h) k = Math.max(ctx.screen.w / b.offsetWidth, ctx.screen.h / b.offsetHeight); // the picture fits inside
  }, 600);
}

/** The window was made larger or smaller, or of another shape: so is the app's display, once it rests. */
export function appResized() {
  if (!own() || ctx.input.editing) return; // the strip that places game controls takes some of the room for a while
  if (!k) { if (settling) settle(); return; } // still being fitted to its first picture
  clearTimeout(t);
  t = setTimeout(() => {
    const b = $('stageBox'); if (!ctx.live || !b.offsetWidth || !b.offsetHeight) return;
    let w = b.offsetWidth * k, h = b.offsetHeight * k;
    const big = Math.max(w, h) / 2560, small = Math.min(w, h) / 320;
    if (big > 1) { w /= big; h /= big; }
    if (small < 1) { w /= small; h /= small; }
    w = Math.round(w / 8) * 8; h = Math.round(h / 8) * 8;
    if (Math.abs(w - ctx.screen.w) <= 16 && Math.abs(h - ctx.screen.h) <= 16) return; // as it is, give or take its rounding
    asked = [w, h]; ctx.call('resize', { x: w, y: h }).catch(e => toast(e.message));
  }, 400);
}
addEventListener('resize', appResized);

/** The core looked at the app's display: an app on it, or none any more. */
export function appState(d) {
  if (!own()) return;
  if (!d.open && !gone) {
    gone = true;
    toast(`${ctx.live.appName || 'แอป'} ปิดไปแล้ว`, ['เปิดอีกครั้ง', () => appAgain()], 3600000);
  } else if (d.open && gone) { gone = false; $('toast').classList.remove('on'); }
}
export const appAgain = () => ctx.call('app', { name: 'launch', text: ctx.live.app }).catch(e => toast(e.message));
