// The window in Thai or in English. The page and the code are written in Thai; in English each Thai text is looked up
// as it is put on the page, by the page itself: whole, then as a pattern with parts that change, then piece by piece for
// texts joined from several (“could not …: ” + a message from the core). What was Thai is kept, to go back to it.
import PAIRS from './lang-en.js';

const THAI = /[\u0E00-\u0E7F]/;
const exact = new Map(PAIRS.filter(([k]) => !/\{\d\}/.test(k)).map(([k, v]) => [k, v]));
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// with parts that change: a regular expression from the Thai, the parts in the order of the Thai
const patterns = PAIRS.filter(([k]) => /\{\d\}/.test(k)).map(([k, v]) => {
  const order = [...k.matchAll(/\{(\d)\}/g)].map(m => +m[1]);
  return { re: new RegExp('^' + k.split(/\{\d\}/).map(esc).join('([\\s\\S]*?)') + '$'), v, order };
}).sort((a, b) => b.re.source.length - a.re.source.length);
// pieces long enough not to be found inside other words, the longest first
const pieces = [...exact.keys()].filter(k => [...k].length >= 5).sort((a, b) => b.length - a.length);

/** English for a Thai text; the same text when there is none. */
export function english(text) {
  if (!text || !THAI.test(text)) return text;
  const lead = text.match(/^\s*/)[0], tail = text.match(/\s*$/)[0], t = text.trim();
  const done = s => lead + s + tail;
  if (exact.has(t)) return done(exact.get(t));
  for (const p of patterns) {
    const m = t.match(p.re);
    if (m) return done(p.v.replace(/\{(\d)\}/g, (_, i) => english(m[p.order.indexOf(+i) + 1] ?? '')));
  }
  let s = t;
  for (const k of pieces) if (s.includes(k)) s = s.split(k).join(exact.get(k));
  return done(s);
}

const ATTRS = ['title', 'aria-label', 'placeholder', 'data-drop'];
const was = new WeakMap(); // node or element → its Thai: text, or attributes
let now = 'th', watch = null, title = '';

export const langOf = () => now;
/** Text for code that does not go through the page, such as a system notification. */
export const tr = t => (now === 'en' ? english(t) : t);

/** What programs print in a terminal is theirs, and so are licences and the notes of a release. */
const raw = n => !!(n.nodeType === 1 ? n : n.parentElement)?.closest('.xterm, .asis');

function text(n) {
  if (!THAI.test(n.data) || raw(n)) return;
  const e = english(n.data);
  if (e !== n.data) { was.set(n, n.data); n.data = e; }
}
function attrs(el) {
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (!v || !THAI.test(v)) continue;
    const e = english(v);
    if (e === v) continue;
    const old = was.get(el) || {};
    old[a] = v; was.set(el, old); el.setAttribute(a, e);
  }
}
function walk(root) {
  if (root.nodeType === 3) return text(root);
  if (root.nodeType !== 1 && root.nodeType !== 9) return;
  if (root.nodeType === 1) attrs(root);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeType === 3 ? text(n) : attrs(n);
}
function restore(root) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const old = was.get(n);
    if (old === undefined) continue;
    if (n.nodeType === 3) n.data = old; else for (const [a, v] of Object.entries(old)) n.setAttribute(a, v);
    was.delete(n);
  }
}

/** Puts the page in `lang` ('th' or 'en'), and keeps what comes on it later in that language. */
export function setLang(lang) {
  now = lang === 'en' ? 'en' : 'th';
  document.documentElement.lang = now;
  watch?.disconnect(); watch = null;
  if (now === 'th') { restore(document.documentElement); if (title) document.title = title; return; }
  walk(document.documentElement);
  if (THAI.test(document.title)) { title = document.title; document.title = english(title); }
  watch = new MutationObserver(list => {
    for (const m of list) {
      if (raw(m.target)) continue;
      if (m.type === 'characterData') text(m.target);
      else if (m.type === 'attributes') attrs(m.target);
      else for (const n of m.addedNodes) walk(n);
    }
  });
  watch.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
