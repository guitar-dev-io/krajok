// Text that comes from elsewhere, taken apart for the page: the licences in THIRD_PARTY.txt and the notes of a release on GitHub.

/** `==== name version (licence) address`, one or more of them, and the text for all of these. */
export function notices(text) {
  const all = [];
  let open = [], body = [];
  const end = () => { const t = body.join('\n').trim(); for (const n of open) n.text = t; body = []; };
  let head = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^==== [^=]/.test(l)) {
      if (!head) { end(); open = []; }
      const m = l.slice(5).match(/^(.+?) \((.+?)\) (https:\/\/\S+)/);
      const n = m ? { name: m[1], licence: m[2], url: m[3] } : { name: l.slice(5), licence: '', url: '' };
      open.push(n); all.push(n); head = true;
    } else { body.push(l); head = false; }
  }
  end();
  return all;
}

/** Release notes: the little Markdown that they are written in, as blocks of plain text. The page makes elements of it and never
 *  HTML, for what is in there was written elsewhere. A link becomes its words: the page itself must not go anywhere. */
export function blocks(md) {
  const out = [], plain = s => s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/(\d+)/g, '#$1')
    .replace(/<[^>]*>/g, '').trim();
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => plain(c));
  let code = null, para = null;
  for (const l of String(md ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    if (/^\s*```/.test(l)) { if (code) code = null; else out.push(code = { type: 'code', text: '' }); para = null; continue; }
    if (code) { code.text += (code.text ? '\n' : '') + l; continue; }
    if (!l.trim() || /^\s*([-*_])(\s*\1){2,}\s*$/.test(l) || /^\s*\*\*Full Changelog\*\*/i.test(l)) { para = null; continue; }
    let m;
    if ((m = l.match(/^\s*#{1,6}\s+(.*?)\s*#*$/))) out.push({ type: 'head', text: plain(m[1]) });
    else if ((m = l.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/))) { out.push(para = { type: 'item', deep: Math.min(3, m[1].length >> 1), text: plain(m[2]) }); continue; }
    else if (/^\s*\|.*\|\s*$/.test(l)) {
      const last = out.at(-1), row = cells(l);
      if (!row.every(c => /^:?-+:?$/.test(c))) { if (last?.type === 'table' && para === last) last.rows.push(row); else { out.push(para = { type: 'table', rows: [row] }); } }
      continue;
    } else if (para && para.type !== 'table') { para.text += ' ' + plain(l); continue; } else { out.push(para = { type: 'text', text: plain(l) }); continue; }
    para = null;
  }
  return out;
}
/** `**bold**` and `code` inside a text: [kind, words] one after the other. */
export const spans = t => t.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map(s => (/^\*\*.+\*\*$/.test(s) ? ['b', s.slice(2, -2)] : /^`.+`$/.test(s) ? ['code', s.slice(1, -1)] : ['', s]));
