// Every Thai text of the window and of the core has its English: each string in the sources is put through the
// translation as the window would get it, with sample values in the parts that change.
const fs = require('fs'), path = require('path'), assert = require('assert');
const ok = t => console.log('ok  ' + t);
(async () => {
  const { english } = await import('../app/ui/lang.js');
  const TH = /[\u0E00-\u0E7F]/, root = path.join(__dirname, '..');
  const files = ['app/ui/index.html', 'app/ui/term.html', ...fs.readdirSync(root + '/app/ui').filter(f => f.endsWith('.js') && f !== 'lang-en.js').map(f => 'app/ui/' + f),
    ...fs.readdirSync(root + '/desktop/src').filter(f => f.endsWith('.rs')).map(f => 'desktop/src/' + f),
    ...fs.readdirSync(root + '/core/src').filter(f => f.endsWith('.rs')).map(f => 'core/src/' + f), ...fs.readdirSync(root + '/core/src/aoa').map(f => 'core/src/aoa/' + f)];
  const left = [];
  for (const f of files) {
    let s = fs.readFileSync(path.join(root, f), 'utf8');
    if (f.startsWith('desktop')) s = s.split('#[cfg(test)]')[0];
    let texts;
    if (f.endsWith('.html')) {
      s = s.replace(/<small class="tech">[^<]*<\/small>/g, '');
      texts = [...s.matchAll(/>([^<>]+)</g)].map(m => m[1]).concat([...s.matchAll(/(?:title|aria-label|placeholder|data-drop)="([^"]*)"/g)].map(m => m[1]));
    } else {
      s = s.replace(/^\s*\/\/.*$/gm, '').replace(/ \/\/ [^'"`\n]*$/gm, '');
      texts = f.endsWith('.rs') ? [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1].replace(/\{[^}]*\}/g, 'X1'))
        : [...s.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].flatMap(m => {
          const t = m[1] ?? m[2] ?? m[3];
          // the strings inside ${…} are texts of their own
          const inner = m[3] ? [...t.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)].flatMap(x => [...x[1].matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)].map(y => y[1] ?? y[2])) : [];
          return [t.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, 'X1'), ...inner];
        });
    }
    for (const t of texts) if (TH.test(t) && !/^[\s·]*(ไทย|ภาษา · Language|อัตโนมัติ · Auto)[\s·]*$/.test(t) && TH.test(english(t.trim()))) left.push(`${f}: ${t.trim()} → ${english(t.trim())}`);
  }
  if (left.length) console.log(left.join('\n'));
  assert.equal(left.length, 0, left.length + ' Thai texts without English'); ok('every Thai text in the sources has its English');

  assert.equal(english('ติดตั้ง game.apk ไม่สำเร็จ: Android ไม่ตอบ'), 'Installing game.apk failed: The Android does not answer'); // a pattern, with a message of the core inside
  assert.equal(english('ติดตั้งไม่สำเร็จ: ไฟล์ใหญ่เกิน 2 GB'), 'Install failed: The file is over 2 GB'); // joined from two
  assert.equal(english('  ยกเลิก '), '  Cancel '); assert.equal(english('Krajok 1.5.0'), 'Krajok 1.5.0');
  assert.equal(english('iOS 15 เก่าเกินไป รองรับตั้งแต่ iOS 16'), 'iOS 15 is too old; iOS 16 and later are supported');
  ok('patterns, messages inside them, and texts joined from pieces');
})().catch(e => { console.log('FAIL', e.message); process.exitCode = 1; });
