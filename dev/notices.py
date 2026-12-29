#!/usr/bin/env python3
"""Adds to THIRD_PARTY.txt the crates that are in the program and not yet in the file, with the licence texts of their packages.
What is there stays as it is, also what was written by hand. Run after a change of dependencies:  python3 dev/notices.py [--check]
One or more lines `==== name version (licence) address`, then the text for all of them. app/ui/notices.js reads this."""
import json, os, re, subprocess, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); path = root + '/THIRD_PARTY.txt'
text = open(path, encoding='utf8').read()
have = {tuple(l.split()[1:3]) for l in text.split('\n') if re.match(r'==== [^=]\S* \S', l)}
want = {}
for d in ('core', 'desktop'):
    about = {}
    for t in ('x86_64-pc-windows-msvc', 'aarch64-apple-darwin', 'x86_64-apple-darwin'):
        run = lambda *a: subprocess.run(['cargo', *a, '--locked'], cwd=f'{root}/{d}', capture_output=True, text=True, check=True).stdout
        about.update({(p['name'], p['version']): p for p in json.loads(run('metadata', '--format-version', '1', '--filter-platform', t))['packages']})
        for l in run('tree', '-e', 'normal', '--target', t, '--prefix', 'none', '-f', '{p}').split('\n'): # what is only used to build is not in the program
            m = re.match(r'(\S+) v(\S+)', l)
            if m: want[m[1], m[2]] = about[m[1], m[2]]
own = re.compile(r'(krajok-core|kajok|idevice|block2|dispatch2|objc2.*)$') # objc2 and its frameworks have one entry together
missing = {k: p for k, p in want.items() if k not in have and not own.match(k[0])}
groups, bare = {}, []
# packages without the text, whose authors have it in another package, or in the repository (webview2-rs)
BORROW = {'alloc-stdlib': 'alloc-no-stdlib', 'clipboard-win': 'error-code', 'selectors': 'cssparser'}
WEBVIEW2 = 'Copyright (c) 2021 Bill Avery' # https://github.com/wravery/webview2-rs/blob/main/LICENSE, the MIT License
texts = lambda at, l: '\n\n'.join(open(f'{at}/{f}', encoding='utf8', errors='replace').read().replace('\r\n', '\n').strip() for f in l)
for k, p in sorted(missing.items()):
    at = os.path.dirname(p['manifest_path']); lic = p['license'] or 'see the text'
    files = sorted(f for f in os.listdir(at) if re.match(r'(licen[cs]e|copying|copyright|notice|unlicense)', f, re.I) and os.path.isfile(f'{at}/{f}'))
    if p.get('license_file') and p['license_file'] not in files: files.append(p['license_file'])
    choice = re.search(r'\bOR\b|/', lic) and ' AND ' not in lic
    mit = [f for f in files if re.search(r'mit', f, re.I)]
    if choice and mit: files = [f for f in files if f in mit or re.match(r'(notice|copyright)', f, re.I)] # any of them may be chosen: the shortest
    body = texts(at, files)
    if not body and k[0] in BORROW: body = next(texts(os.path.dirname(q['manifest_path']), ['LICENSE']) for j, q in want.items() if j[0] == BORROW[k[0]])
    if not body and k[0].startswith('webview2-com'): body = 'MIT License\n\n' + WEBVIEW2 + '\n\n' + open(root + '/LICENSE', encoding='utf8').read().split('\n\n', 2)[2].strip()
    head = f"==== {k[0]} {k[1]} ({lic}) {p.get('repository') or p.get('homepage') or 'https://crates.io/crates/' + k[0]}"
    if not body: bare.append((k, lic, p['authors'])); body = f"The package has no licence text of its own. Licence: {lic}.\nAuthors: {', '.join(p['authors']) or 'as named at the address above'}"
    if 'MPL-2.0' in lic: body = f"Used unchanged. Its source is at https://crates.io/crates/{k[0]}/{k[1]}\n\n" + body
    groups.setdefault(body, []).append(head)
print(len(want), 'crates,', len(missing), 'missing')
for b in bare: print('no text:', *b)
if '--check' in sys.argv: sys.exit(bool(missing))
if missing: open(path, 'a', encoding='utf8').write(''.join('\n\n' + '\n'.join(h) + '\n' + re.sub(r'^==== ', '=====', b, flags=re.M) + '\n' for b, h in groups.items()))
