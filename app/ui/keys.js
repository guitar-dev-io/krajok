// Sets of game controls: which keys stand for which places on the phone's screen. Each game can have a set of its own.
// Only what they are and how they are read; game.js shows them, input.js presses them.

/** How a tap button takes its key: a finger as long as the key is down; down at one press and up at the next; or one short tap. */
export const PRESSES = ['hold', 'toggle', 'once'];
const MOST = 40, SETS = 60;
const num = (v, lo, hi, or) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or);
const code = v => (typeof v === 'string' && /^[A-Za-z0-9]{1,24}$/.test(v) ? v : null);

const WASD = ['KeyW', 'KeyA', 'KeyS', 'KeyD'], ARROWS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
const tap = (x, y, key, press) => ({ type: 'tap', x, y, key, ...(press ? { press } : {}) });
/** To start from. Every game has its buttons elsewhere: these are to be dragged to where they belong. */
export const PRESETS = {
  shooter: { name: 'เดินและยิง (WASD)', keys: () => [{ type: 'stick', x: .16, y: .7, r: .08, keys: [...WASD] }, { type: 'look', x: .62, y: .42, r: .18, speed: 1 },
    tap(.86, .62, 'Mouse0'), tap(.93, .4, 'Mouse2', 'toggle'), tap(.93, .8, 'Space'), tap(.82, .86, 'KeyC', 'toggle'), tap(.7, .88, 'KeyR', 'once')] },
  arrows: { name: 'ลูกศรและปุ่มแตะ', keys: () => [{ type: 'stick', x: .16, y: .7, r: .08, keys: [...ARROWS] }, tap(.88, .75, 'Space'), tap(.78, .85, 'KeyZ'), tap(.88, .5, 'KeyX')] },
};

/** One control as it may be kept, or null. What comes from the clipboard or a file is not trusted. */
export function control(c) {
  if (!c || typeof c !== 'object') return null;
  const x = num(c.x, 0, 1, null), y = num(c.y, 0, 1, null);
  if (x === null || y === null) return null;
  if (c.type === 'tap') return tap(x, y, code(c.key), PRESSES.indexOf(c.press) > 0 ? c.press : '');
  if (c.type === 'stick') return Array.isArray(c.keys) && c.keys.length === 4 && c.keys.every(code) ? { type: 'stick', x, y, r: num(c.r, .02, .45, .12), keys: [...c.keys] } : null;
  if (c.type === 'look') return { type: 'look', x, y, r: num(c.r, .05, .45, .2), speed: num(c.speed, .1, 10, 1) };
  return null;
}
const controls = l => (Array.isArray(l) ? l.slice(0, MOST).map(control).filter(Boolean) : []);
const title = s => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, 40) : '');
const fresh = () => Math.random().toString(36).slice(2, 10);

/** A name that no set in the list has: “x”, “x 2”, “x 3”. */
export function named(list, name) {
  const has = n => list.some(s => s.name === n);
  let n = name = title(name) || 'ชุดปุ่ม';
  for (let i = 2; has(n); i++) n = `${name} ${i}`;
  return n;
}
export const make = (list, name, keys = []) => ({ id: fresh(), name: named(list, name), apps: [], keys: controls(keys) });

/** The sets in the settings. Up to 1.6.4 there was one for all games, `layout`: it becomes the first. */
export function read(set) {
  if (!Array.isArray(set?.layouts)) { const old = controls(set?.layout); return old.length ? [{ id: 'first', name: 'ชุดปุ่ม', apps: [], keys: old }] : []; }
  const ids = new Set();
  return set.layouts.slice(0, SETS).flatMap(s => {
    const id = code(s?.id);
    if (!id || ids.has(id)) return [];
    ids.add(id);
    return [{ id, name: title(s.name) || 'ชุดปุ่ม', apps: Array.isArray(s.apps) ? s.apps.filter(a => typeof a === 'string') : [], keys: controls(s.keys) }];
  });
}
/** As they are kept: without what input.js and the editor note on a control while it is used. */
export const plain = list => list.map(s => ({ id: s.id, name: s.name, apps: [...s.apps], keys: controls(s.keys) }));

export const forApp = (list, app) => (app ? list.find(s => s.apps.includes(app)) : undefined);
/** An app has one set: given to this one, it is taken from the others. */
export function give(list, set, app, on) {
  for (const s of list) s.apps = s.apps.filter(a => a !== app);
  if (on) set.apps.push(app);
}

/** A set as text, to be sent to somebody. Not for which apps: that is the owner's own choice. */
export const write = s => JSON.stringify({ kajok: 'keys', v: 1, name: s.name, keys: controls(s.keys) });
/** The name and controls in such a text, or null. */
export function parse(text) {
  if (typeof text !== 'string' || text.length > 100_000) return null;
  try {
    const s = JSON.parse(text), keys = s?.kajok === 'keys' && s.v === 1 ? controls(s.keys) : [];
    return keys.length ? { name: title(s.name), keys } : null;
  } catch { return null; }
}
