'use strict';
// AI control: a door for `krajok-core mcp` while the user allows it, and its entry in the AI programs' own settings.
const net = require('net'), fs = require('fs'), path = require('path'), crypto = require('crypto');

/** Answers one line of JSON per connection. The token is in a file that only this user can read. */
function door(file, run) {
  let server = null;
  const close = () => { server?.close(); server = null; try { fs.unlinkSync(file); } catch { /* not there */ } };
  return {
    close,
    open: () => new Promise((ok, no) => {
      if (server) return ok();
      const token = crypto.randomBytes(32).toString('hex'), s = server = net.createServer(c => {
        let buf = '', done = false;
        c.setEncoding('utf8'); c.on('error', () => {});
        c.on('data', async d => {
          if (done) return;
          buf += d;
          if (buf.length > 1e5) return c.destroy();
          const i = buf.indexOf('\n');
          if (i < 0) return;
          done = true;
          let q; try { q = JSON.parse(buf.slice(0, i)); } catch { return c.destroy(); }
          if (q?.token !== token || server !== s) return c.destroy();
          let r; try { r = await run(String(q.tool), q.args && typeof q.args === 'object' ? q.args : {}); } catch (e) { r = { error: e.message }; }
          c.end(JSON.stringify(r) + '\n');
        });
      });
      s.on('error', no);
      s.listen(0, '127.0.0.1', () => {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.rmSync(file, { force: true });
          fs.writeFileSync(file, JSON.stringify({ port: s.address().port, token }), { mode: 0o600 });
          ok();
        } catch (e) { close(); no(e); }
      });
    }),
  };
}

// ---- the programs that can use it ----

const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };
/** Whole or not at all, with the old file kept beside it the first time. */
function write(f, text) {
  let mode = 0o600;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  try { f = fs.realpathSync(f); mode = fs.statSync(f).mode & 0o777; if (!fs.existsSync(f + '.krajok-backup')) fs.copyFileSync(f, f + '.krajok-backup'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.writeFileSync(f + '.krajok-new', text, { mode }); fs.renameSync(f + '.krajok-new', f);
}
const same = (a, cmd, args) => a?.command === cmd && JSON.stringify(a.args) === JSON.stringify(args);
const json = {
  get(text) { const o = JSON.parse(text.trim() || '{}'); if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('not an object'); return o; },
  state(text, cmd, args) { const e = this.get(text).mcpServers?.krajok; return !e ? 'off' : same(e, cmd, args) ? 'on' : 'old'; },
  command(text) { return this.get(text).mcpServers?.krajok?.command; },
  put(text, cmd, args) { const o = this.get(text); o.mcpServers = { ...o.mcpServers, krajok: { command: cmd, args } }; return JSON.stringify(o, null, 2) + '\n'; },
  drop(text) { const o = this.get(text); if (o.mcpServers) delete o.mcpServers.krajok; return JSON.stringify(o, null, 2) + '\n'; },
};
/** JSON with comments, which people keep in Kiro's file: only our own entry is written, every other character stays. */
const jsonc = {
  // the same length without comments; and without the commas that JSON does not allow
  bare: text => text.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[^]*?\*\//g, m => (m[0] === '"' ? m : m.replace(/[^\n]/g, ' '))),
  get(text) { return json.get(this.bare(text).replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, m => (m === ',' ? ' ' : m))); },
  /** Where the entry `name` of the object that begins at `i` is, and the commas on both sides of it. */
  find(s, i, name) {
    const past = j => { while (/\s/.test(s[j])) j++; return j; }, text = j => { while (s[++j] !== '"') if (s[j] === '\\') j++; return j + 1; };
    let before = -1, hit = null;
    for (i = past(i + 1); s[i] !== '}';) {
      const key = i, e = text(i), at = past(past(e) + 1);
      let j = at, deep = 0;
      do { if (s[j] === '"') j = text(j); else { deep += '{['.includes(s[j]) ? 1 : '}]'.includes(s[j]) ? -1 : 0; j++; } } while (deep || !/[\s,}]/.test(s[j]));
      const c = past(j), comma = s[c] === ',' ? c : -1;
      if (JSON.parse(s.slice(key, e)) === name) hit = { key, at, end: j, before, comma };
      if (comma < 0) break;
      before = comma; i = past(comma + 1);
    }
    return hit;
  },
  servers(text) { const s = this.bare(text), m = this.find(s, s.indexOf('{'), 'mcpServers'); if (m && s[m.at] !== '{') throw new Error('mcpServers is not an object'); return { s, m, ours: m && this.find(s, m.at, 'krajok') }; },
  state(text, cmd, args) { const e = this.get(text).mcpServers?.krajok; return !e ? 'off' : same(e, cmd, args) ? 'on' : 'old'; },
  command(text) { return this.get(text).mcpServers?.krajok?.command; },
  put(text, cmd, args) {
    const o = this.get(text), body = v => JSON.stringify(v, null, 2).replace(/\n/g, '\n    ');
    if (!text.trim()) return json.put(text, cmd, args);
    const { s, m, ours } = this.servers(text), into = (i, t, end) => text.slice(0, i + 1) + t + (/^\s*}/.test(s.slice(i + 1)) ? end : ',') + text.slice(i + 1);
    // what the user allowed in Kiro (autoApprove, disabled) stays with it
    if (ours) return text.slice(0, ours.at) + body({ ...o.mcpServers.krajok, command: cmd, args }) + text.slice(ours.end);
    const e = '\n    "krajok": ' + body({ command: cmd, args });
    return m ? into(m.at, e, '\n  ') : into(s.indexOf('{'), `\n  "mcpServers": {${e}\n  }`, '\n');
  },
  drop(text) {
    this.get(text);
    const { ours } = this.servers(text);
    if (!ours) return text;
    let a = ours.key, b = ours.comma < 0 ? ours.end : ours.comma + 1;
    const line = /\n[ \t]*$/.exec(text.slice(0, a)); if (line && /^[ \t]*\r?(\n|$)/.test(text.slice(b))) a = line.index; // its lines whole
    const head = text.slice(0, a);
    return (ours.comma < 0 && ours.before >= 0 ? head.slice(0, ours.before) + head.slice(ours.before + 1) : head) + text.slice(b);
  },
};
const toml = {
  // our own table, and those under it, up to the next table
  part: /(^|\n)[ \t]*\[mcp_servers\.krajok(?:\.[^\]]*)?\][^\n]*(?:\n(?![ \t]*\[)[^\n]*)*/g,
  body: (cmd, args) => `[mcp_servers.krajok]\ncommand = ${JSON.stringify(cmd)}\nargs = ${JSON.stringify(args)}\n`,
  state(text, cmd, args) { return !text.match(this.part) ? 'off' : text.includes(this.body(cmd, args)) ? 'on' : 'old'; },
  command(text) { const m = /(?:^|\n)[ \t]*\[mcp_servers\.krajok\][^\n]*(?:\n(?![ \t]*\[)[^\n]*)*?\n[ \t]*command[ \t]*=[ \t]*("[^\n]*")/.exec(text); return m && JSON.parse(m[1]); },
  drop(text) { const t = text.replace(this.part, '').trimEnd(); return t ? t + '\n' : ''; },
  put(text, cmd, args) {
    if (/^[ \t]*mcp_servers[ \t]*=/m.test(text)) throw new Error('config.toml เขียน mcp_servers แบบบรรทัดเดียว เพิ่มเองไม่ได้');
    const t = this.drop(text); return (t ? t + '\n' : '') + this.body(cmd, args);
  },
};
/** Only programs that are here: `there` is a sign of each. */
function clients(home, env, platform) {
  const desk = platform === 'darwin' ? [path.join(home, 'Library/Application Support/Claude')]
    : platform === 'win32' ? [path.join(env.LOCALAPPDATA || '', 'Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude'), path.join(env.APPDATA || '', 'Claude')] : [path.join(home, '.config/Claude')];
  const dir = desk.find(d => fs.existsSync(d)) || desk[0], codex = env.CODEX_HOME || path.join(home, '.codex'), kiro = env.KIRO_HOME || path.join(home, '.kiro');
  return [
    { name: 'Claude Desktop', file: path.join(dir, 'claude_desktop_config.json'), there: dir, as: json },
    { name: 'Claude Code', file: path.join(home, '.claude.json'), there: path.join(home, '.claude.json'), as: json },
    { name: 'Codex', file: path.join(codex, 'config.toml'), there: codex, as: toml },
    { name: 'Kiro', file: path.join(kiro, 'settings/mcp.json'), there: kiro, as: jsonc }, // the IDE and the CLI
  ].filter(c => fs.existsSync(c.there));
}
/** It starts a Kajok that was moved or deleted. */
const gone = c => { try { const p = c.as.command(read(c.file)); return typeof p === 'string' && path.isAbsolute(p) && !fs.existsSync(p); } catch { return false; } };
const status = (list, cmd, args) => list.map(c => { try { const state = c.as.state(read(c.file), cmd, args); return { name: c.name, state, gone: state === 'old' && gone(c) }; } catch (e) { return { name: c.name, state: 'bad', why: e.message }; } });
const change = (list, f) => list.map(c => { try { const old = read(c.file), t = f(c.as, old); if (t !== old) write(c.file, t); return null; } catch (e) { return `${c.name}: ${e.message}`; } }).filter(Boolean);
const install = (list, cmd, args) => change(list, (as, t) => (as.state(t, cmd, args) === 'on' ? t : as.put(t, cmd, args)));
const remove = list => change(list, (as, t) => (as.state(t) === 'off' ? t : as.drop(t)));

module.exports = { door, clients, status, gone, install, remove };
