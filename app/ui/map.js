// From the computer's mouse to a place on the phone. Every way of input uses these: between the window and the core
// a place is a share of the picture (0..1), and the core makes of it what its phone understands.

const clamp = v => Math.min(1, Math.max(0, v));
const SLACK = 1; // px: the edges of the picture lie between two pixels of the window

/**
 * Where a w×h picture lies in the box `r` (as getBoundingClientRect gives it, so zoom, the density of the display and
 * where the window is are in it already). It keeps its shape; what is left of the box are bars.
 */
export function lies(r, w, h) {
  if (!(r.width > 0 && r.height > 0)) return null;
  if (!(w > 0 && h > 0)) return { left: r.left, top: r.top, width: r.width, height: r.height };
  const k = Math.min(r.width / w, r.height / h), width = w * k, height = h * k;
  return { left: r.left + (r.width - width) / 2, top: r.top + (r.height - height) / 2, width, height };
}

/** The place on the shown picture. Outside of it: null, or with `held` the nearest place, as for a finger that is down. */
export function place(r, w, h, x, y, held = false) {
  const p = lies(r, w, h);
  if (!p || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const out = x < p.left - SLACK || y < p.top - SLACK || x > p.left + p.width + SLACK || y > p.top + p.height + SLACK;
  return out && !held ? null : [clamp((x - p.left) / p.width), clamp((y - p.top) / p.height)];
}

/** From the shown picture to the one that the phone sent, which was turned by `rot` degrees clockwise to be shown. */
export function turned(rot, x, y) {
  switch (rot) {
    case 90: return [y, 1 - x];
    case 180: return [1 - x, 1 - y];
    case 270: return [1 - y, x];
  }
  return [x, y];
}
