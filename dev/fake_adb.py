"""An adb server with one Android phone behind it, for tests only. usage: fake_adb.py <log> ; prints the port.
Speaks the smart socket protocol and scrcpy 5.2's sockets: H.264 in its packets, and a log of the control messages."""
import json, os, re, shlex, socket, struct, subprocess, sys, threading, time
log = open(sys.argv[1], 'w', buffering=1); note = lambda *a: log.write(json.dumps(a) + '\n'); servers = {}; displays = {}; settings = {'stay': '0', 'timeout': '60000', 'touches': '0'}; state = ['unauthorized']; near = []; stuck = threading.Event(); code = ['123456']; may = dict(inject=True, uhid=True, recents=True, touch=True, lit=True)
phones = {'SER1': 'SER1'}
ids = {}  # an android_id of its own, by adb's serial
told = {}  # what the phone says is its serial, where that is not so
black = set(); locked = set()  # by adb's serial: no picture comes that way; it has not allowed this computer
leads = {}  # an address -> the phone that answers there
notes = []  # (pkg, title, text) in the shade  # serial that adb uses -> the phone's own
raw = subprocess.run('ffmpeg -v error -f lavfi -i testsrc2=s=864x1920:r=60:d=8 -c:v libx264 -preset ultrafast -tune zerolatency -g 9999 -sc_threshold 0 -pix_fmt yuv420p -f h264 -', shell=True, capture_output=True).stdout
land = subprocess.run('ffmpeg -v error -f lavfi -i testsrc2=s=1920x864:r=60:d=4 -c:v libx264 -preset ultrafast -tune zerolatency -g 9999 -sc_threshold 0 -pix_fmt yuv420p -f h264 -', shell=True, capture_output=True).stdout
def frames(b):
    out, cfg, cur = [], b'', b''
    for n in [x.rstrip(b'\0') for x in re.split(b'\0\0\1', b)][1:]:
        t = n[0] & 31; n = b'\0\0\0\1' + n
        if t in (7, 8): cfg += n
        elif t in (1, 5):
            if n[5] & 0x80 or not out: out.append((t == 5, n))  # the first slice of a picture
            else: out[-1] = (out[-1][0], out[-1][1] + n)
    return cfg, out
P, L = frames(raw), frames(land)
def opus():  # packets out of Ogg pages
    b = subprocess.run('ffmpeg -v error -f lavfi -i sine=440:r=48000:d=4 -ac 2 -c:a libopus -frame_duration 20 -f ogg -', shell=True, capture_output=True).stdout
    out, cur = [], b''
    while b:
        n = b[26]; seg = b[27:27 + n]; at = 27 + n
        for s in seg:
            cur += b[at:at + s]; at += s
            if s < 255: out.append(cur); cur = b''
        b = b[at:]
    return out[2:]
A = opus()
def t0(srv): return int((time.time() - srv['t0']) * 1e6) + 4294000000  # the 32-bit clock wraps during a test
def audio(s, srv):
    srv['ready'].wait(10)
    if srv['noaudio']: s.sendall(bytes(4)); return
    s.sendall(b'opus' + struct.pack('>QI', 1 << 62, 8) + b'OpusHead'); i = 0
    while True: s.sendall(struct.pack('>QI', t0(srv), len(A[i % len(A)])) + A[i % len(A)]); i += 1; time.sleep(max(0, srv['t0'] + i * .02 - time.time()))
def full(s, n):
    b = bytearray()
    while len(b) < n:
        x = s.recv(min(n - len(b), 1 << 20))
        if not x: raise EOFError
        b += x
    return bytes(b)
def past(s, n):  # reads a large one without keeping it
    while n: x = s.recv(min(n, 1 << 20)); n -= len(x); assert x
def ok(s, d=None): s.sendall(b'OKAY' + (b'' if d is None else b'%04x' % len(d) + d))
def fail(s, m): s.sendall(b'FAIL%04x' % len(m) + m); s.close()
def video(s, srv):
    srv['video'] = s; s.sendall(b'\0'); srv['ready'].wait(10); s.sendall(b'Test'.ljust(64, b'\0') + b'h264')
    while srv['own'] and 'display' not in srv: time.sleep(.05)  # as a real Android: nothing on the display, no picture
    while True:
        cfg, fr = (L if srv['land'] else P); w, h = (1920, 864) if srv['land'] else (864, 1920); srv['reset'] = False
        s.sendall(struct.pack('>III', 0x80000000, w, h) + struct.pack('>QI', 1 << 62, len(cfg)) + cfg)
        for i, (k, d) in enumerate(fr):
            if srv['reset']: break
            if srv.get('drop'): return s.close()
            while stuck.is_set() or srv['me'] in black: time.sleep(.1)
            s.sendall(struct.pack('>QI', (1 << 61 if k else 0) | t0(srv), len(d)) + d); time.sleep(1 / 62)
def inject(srv):
    if may['inject'] or time.time() - srv.get('told', 0) < 3: return
    srv['told'] = time.time(); srv['out'].sendall(b'[server] ERROR: Injecting input events requires the caller (or the source of the instrumentation, if any) to have the INJECT_EVENTS permission.\n[server] ERROR: Make sure you have enabled "USB debugging (Security Settings)" and then rebooted your device.\n')
def getevent():
    out = 'add device 1: /dev/input/event2\n  name:     "fts_ts"\n  events:\n    KEY (0001): 008f  014a\n    ABS (0003): 002f  : value 0, min 0, max 9, fuzz 0, flat 0, resolution 0\n  input props:\n    INPUT_PROP_DIRECT\n'
    keys = {1: '0001  000e  001c', 2: '0110  0111  0112', 12: '014a', 11: '0072  0073  0074  0087\n                009e  00ac' + ('  0244' if may['recents'] else '')}
    for i, n in servers['last']['uhid'].items(): out += f'add device {i + 5}: /dev/input/event{i + 5}\n  name:     "{n}"\n  events:\n    KEY (0001): {keys[i]}\n    MSC (0004): 0004\n  input props:\n    <none>\n'
    return out + '\n==layout\n# comment\nkey 1     ESCAPE\nkey 114   VOLUME_DOWN\nkey 115   VOLUME_UP\nkey 116   POWER\nkey 135   PASTE\nkey 158   BACK\nkey 172   HOME\nkey 580   APP_SWITCH\n'
def dumpsys(): # the lines that Krajok reads, as AOSP prints them (DisplayViewport.h, InputDevice.cpp, TouchInputMapper.cpp)
    srv = servers['last']; w, h = (2400, 1080) if srv['land'] else (1080, 2400); srv['asked'] = srv.get('asked', 0) + 1
    out = f"    Viewport INTERNAL: displayId=0, uniqueId=local:4630946, port=130, orientation={srv.get('turn', 1) if srv['land'] else 0}, logicalFrame=[0, 0, {w}, {h}], physicalFrame=[0, 0, {w}, {h}], deviceSize=[{w}, {h}], isActive=[{int(may['lit'])}]\n"
    out += "Event Hub State:\n  Devices:\n" + ''.join(f"    {i + 5}: {n}\n      Classes: \n" for i, n in srv['uhid'].items())
    out += "Input Reader State (Nums of device: 9):\n  Device 3: fts_ts\n    Touch Input Mapper (mode - DIRECT):\n"
    one = {}  # as Android 14 and later: devices with the same vendor and product are joined, under the name of one of them
    for i, n in sorted(srv['uhid'].items()): one.setdefault(srv['pid'][i], []).append((i, n))
    for l in one.values():
        out += f"  Device {l[0][0] + 5}: {l[0][1]}\n  EventHub Devices: [ {' '.join(str(i + 5) for i, _ in l)} ] \n    IsExternal: false\n"
        if any(i == 12 for i, _ in l): out += f"    Touch Input Mapper (mode - {'DISABLED' if not may['lit'] else 'DIRECT' if may['touch'] else 'POINTER'}):\n"
    return out
def control(s, srv):
    srv['ready'].set(); srv['ctl'] = s
    while True:
        t = full(s, 1)[0]
        if t == 0: note('key', *struct.unpack('>BIII', full(s, 13))); inject(srv)
        elif t == 2: a, i, x, y, w, h, p, _, _ = struct.unpack('>BQIIHHHII', full(s, 31)); note('touch', a, i, x, y, w, h, p); note('touch@', srv['id'], a); inject(srv)
        elif t == 9: q, p, n = struct.unpack('>QBI', full(s, 13)); note('text', p, full(s, n).decode()); p and inject(srv)
        elif t == 12: # as ControlMessageReader.java reads it
            i, v, p, n = struct.unpack('>HHHB', full(s, 7)); name = full(s, n).decode(); m = full(s, struct.unpack('>H', full(s, 2))[0]); note('uhid+', i, v, p, name, len(m))
            if not may['uhid']: note('died'); srv['out'].close(); srv['video'].close(); return s.close()  # what the real server does
            assert i not in srv['uhid']; srv['uhid'][i] = name; srv.setdefault('pid', {})[i] = p
        elif t == 13: i, n = struct.unpack('>HH', full(s, 4)); d = full(s, n); note('uhid', i, *d); assert i in srv['uhid']
        elif t == 14: i, = struct.unpack('>H', full(s, 2)); note('uhid-', i); del srv['uhid'][i]
        elif t == 10: on = full(s, 1)[0]; note('display', srv['id'], on); srv['dark'] = not on
        elif t == 16:
            name = full(s, full(s, 1)[0]).decode(); note('start', name); note('start@', srv['id'], name)
            if not srv.get('own'): srv['front'] = name
            if srv.get('own'):  # App Mode: the server says on which display, as the real one does
                n = srv.setdefault('display', 200 + len(displays)); displays[n] = srv; srv['empty'] = False
                srv['out'].sendall(f'[server] INFO: Starting app "{name}" [{name}] on display {n}...\n'.encode())
        elif t == 21: w, h = struct.unpack('>HH', full(s, 4)); note('resize', srv['id'], w, h)
        elif t == 17: note('reset'); srv['reset'] = True
        else: note('unknown', t)
def shell(s, c, me):
    if c.startswith('echo'):
        if stuck.is_set(): time.sleep(30)
        return s.close()
    note('exec', c)
    if c.startswith("sh -c '"):  # typed by the user
        t = shlex.split(c.split(' 2>&1')[0])[2]; note('typed', me, t); out, code = {'wm size': (b'Physical size: 1080x2400\n', 0), 'flood': (b'x' * 400000, 0), "echo 'a b'; exit 3": (b'a b\n', 3)}.get(t, (b'', 0))
        if t == 'forever': s.sendall(b'first\n'); s.recv(1); note('hung up'); return s.close()
        s.sendall(out + f'\x01krajok:{code}\n'.encode())
    elif 'getprop ro.product' in c: s.sendall(('Xiaomi จำลอง\n25128PNA1G\n16\nXiaomi\n' + (told.get(me, phones.get(me, '')) + '\n' if 'ro.serialno' in c else '')).encode())
    elif 'getprop ro.build' in c: s.sendall(f'16\n36\nPhysical size: 1080x2400\nPhysical density: 440\nuhid\nme={told.get(me, phones.get(me, ""))}/{ids.get(me, "id-" + phones.get(me, ""))}\n'.encode())
    elif 'ro.serialno' in c: s.sendall(told.get(me, phones.get(me, '')).encode() + b'\n')
    elif 'app_process / Icons' in c: note('icons'); s.sendall(b'jp.naver.line.android iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==\n' if files.pop('/data/local/tmp/krajok-icons.dex', None) else b'Aborted\n')
    elif 'list_apps' in c and not files.get(re.search(r'CLASSPATH=(\S+)', c)[1]): s.sendall(b'Aborted\n')  # as Android says when the file is not there
    elif 'list_apps' in c: s.sendall(b'[server] INFO: List of apps:\n * Settings                       com.android.settings\n - LINE                           jp.naver.line.android\n')
    elif c.startswith('ps '): s.sendall(b'NAME\njp.naver.line.android\n')
    elif 'package install' in c: n = int(re.search(r'-S (\d+)', c)[1]); past(s, n); note('apk', n); s.sendall(b'Success\n')
    elif 'uiautomator' in c:
        s.sendall('Physical size: 1440x3200\nOverride size: 1080x2400\n<?xml version="1.0" encoding="UTF-8"?><hierarchy rotation="0"><node class="android.widget.FrameLayout" text="" content-desc="" bounds="[0,0][1080,2400]" clickable="false" resource-id=""><node class="android.widget.Button" text="ส่ง &amp; ปิด" content-desc="" clickable="true" resource-id="a:id/ok" bounds="[440,1100][640,1300]"/></node></hierarchy>'.encode())
    elif 'krajok-uhid-ok' in c: s.sendall(b'krajok-uhid-ok\n' if may['uhid'] else b'')
    elif c.startswith('dumpsys notification'):
        s.sendall(('Current Notification Manager state:\n  Notification List:\n' + ''.join(f'    NotificationRecord(0x{i:x}: pkg={p} user=UserHandle{{0}} id={i} tag=null importance=4 key=0|{p}|{i}|null|10{i:03}: Notification(channel=c flags=0x10))\n      flags=0x10\n      extras={{\n        android.title=String ({t})\n        android.text=String ({x})\n      }}\n' for i, (p, t, x) in enumerate(notes)) + '  Snoozed notifications:\n').encode())
    elif c.startswith('dumpsys input'): time.sleep(.05); s.sendall(''.join(l for l in dumpsys().splitlines(True) if 'grep' not in c or 'Viewport INTERNAL:' in l).encode())
    elif 'getevent' in c: s.sendall(getevent().encode())
    elif 'ResumedActivity' in c: s.sendall(f"Display #0 (activities from top to bottom):\n  topResumedActivity=ActivityRecord{{1a u0 {servers['last'].get('front', 'com.miui.home')}/.Main t9}}\n".encode())
    elif c.startswith('dumpsys activity activities | grep -E'):  # as HyperOS has it: an empty line before the tasks of such a display
        s.sendall(b'Display #0 (activities from top to bottom):\n  * Task{1 #1 type=home}\n' + b''.join(f'Display #{n} (activities from top to bottom):\n\n'.encode() + (b'' if d['empty'] else b'  * Task{1 #2 type=standard}\n') for n, d in displays.items()))
    elif c.startswith('settings get global stay_on_while_plugged_in'): s.sendall(f"{settings['stay']}\n{settings['timeout']}\n{settings['touches']}\n".encode())
    elif 'wlan0' in c: s.sendall(b'3: wlan0\n    inet 192.168.1.77/24 brd x\n')
    elif 'scid=' in c:
        assert 'Server 5.2 ' in c and files.pop(re.search(r'CLASSPATH=(\S+)', c)[1], None); time.sleep(.5)  # it removes its own file as it starts
        if 'video_codec=h265' in c: s.sendall(b'[server] ERROR: Could not create default video encoder for h265\n'); return s.close()
        scid = re.search('scid=([0-9a-f]{8})', c)[1]
        note('via', scid, me); note('server', scid, 'new_display=' in c, 'vd_system_decorations=false' in c, 'audio=true' in c)  # App Mode: a display of its own
        opt = dict(re.findall(r' (stay_awake|keep_active|power_on|screen_off_timeout|show_touches|audio_source|audio_dup|capture_orientation)=(\S+)', c))  # the last of each counts, as in the server
        note('power', scid, opt)
        undo = {}  # as scrcpy's CleanUp: what it changed, put back when it ends; nothing if it was so already
        for k, v in (('stay', '7' if opt.get('stay_awake') == 'true' else None), ('timeout', opt.get('screen_off_timeout')), ('touches', '1' if opt.get('show_touches') == 'true' else None)):
            if v is not None and settings[k] != v: undo[k] = settings[k]; settings[k] = v
        srv = servers['scrcpy_' + scid] = dict(id=scid, me=me, own='new_display=' in c, n=0, ready=threading.Event(), reset=False, land=False, uhid={}, out=s, audio='audio=true' in c, noaudio=False, t0=time.time()); servers['last'] = srv
        s.sendall(b'[server] INFO: Device: [Xiaomi]\n')
        while s.recv(1): pass
        settings.update(undo); note('ended', scid, srv.get('dark', False))
    s.close()
files = {}
ports = {}   # by adb forward (False) and reverse (True): what listens to (whose, where to)
stored = {}  # what is on the phone to be listed and taken: path to (size, time); its bytes are its size's last digits over and over
def listing(s, d, wide):  # as adbd: '.' and '..' too, then DONE as long as an entry
    note('list', d, 'v2' if wide else 'v1'); l = {'.': (0o40770, 0, 1), '..': (0o40770, 0, 1)}
    for p, (n, t) in stored.items():
        if p.startswith(d): x, _, rest = p[len(d):].partition('/'); l[x] = (0o40770, 3452, t) if rest else (0o100660, n, t)
    for name, (mode, n, t) in l.items():
        b = name.encode()
        s.sendall((struct.pack('<4sIQQIIIIQqqqI', b'DNT2', 0, 1, 1, mode, 1, 0, 0, n, t, t, t, len(b)) if wide else struct.pack('<4sIIII', b'DENT', mode, n & 0xffffffff, t, len(b))) + b)
    s.sendall(b'DONE' + bytes(72 if wide else 16)); s.close()
def give(s, p):
    note('take', p)
    if p not in stored: w = b"open failed: No such file or directory"; s.sendall(struct.pack('<4sI', b'FAIL', len(w)) + w); return s.close()
    n = stored[p][0]; b = (str(n) * 65520)[:65520].encode()
    while n > 0:
        k = min(n, 65520); s.sendall(struct.pack('<4sI', b'DATA', k) + b[:k]); n -= k
        if 'slow' in p: time.sleep(.02)
    s.sendall(b'DONE\0\0\0\0'); s.close()
hang = threading.Event(); again = threading.Event()
def serve(s):
    me = ''
    try:
        while True:
            q = full(s, int(full(s, 4), 16)).decode()
            if hang.is_set() and q.startswith('host'): time.sleep(30); return
            if q == 'test:hang': hang.set(); return ok(s, b'')
            if q == 'test:unhang': hang.clear(); return ok(s, b'')
            if q == 'host:devices-l': return ok(s, ''.join(f'{p} {"unauthorized" if p in locked else state[0] if p == "SER1" else "device"} product:x model:y\n' for p in phones).encode()) or s.close()
            if q == 'host:version': return ok(s, b'0029')
            if q == 'host:mdns:check': return ok(s, b'mdns daemon version [Openscreen discovery 0.0.0]')
            if q == 'host:mdns:services': return ok(s, ''.join('\t'.join(n) + '\n' for n in near).encode())
            if q.startswith('host:pair:'):
                _, _, c, a = q.split(':', 3); note('pair', c, a)
                if c != code[0]: return ok(s, b'Failed: Wrong password or connection was dropped.')
                near[:] = [('adb-SER2-x', '_adb-tls-connect._tcp', '127.0.0.9:37001')]; return ok(s, f'Successfully paired to {a} [guid=adb-SER2-x]'.encode())
            if q.startswith('host:connect:'):
                a = q[13:]; note('connect', a)
                if a.startswith('127.0.0.8'): return ok(s, f'failed to connect to {a}'.encode())
                phones[a] = leads.get(a, 'SER2'); return ok(s, f'connected to {a}'.encode())
            if q.startswith('host:disconnect:'): note('disconnect', q[16:]); phones.pop(q[16:], None); return ok(s, b'')
            if q.startswith('test:scan:'): n, c = q[10:].split('|'); code[0] = c; near.append((n, '_adb-tls-pairing._tcp.', '127.0.0.9:40001')); return ok(s, b'')
            if q.startswith('test:phone:'): a, b = q[11:].split('|'); phones[a] = b; return ok(s, b'')
            if q.startswith('test:notify:'): notes.append(tuple(q[12:].split('|'))); return ok(s, b'')
            if q.startswith('test:gone:'): phones.pop(q[10:], None); return ok(s, b'')
            if q.startswith('test:near:'): near[:] = [('adb-NEW-y', '_adb-tls-connect._tcp', q[10:])] if q[10:] else []; return ok(s, b'')
            if q.startswith('test:clip:'): d = q[10:].encode(); servers['last']['ctl'].sendall(struct.pack('>BI', 0, len(d)) + d); return ok(s, b'')
            if q == 'test:appgone': servers['last']['empty'] = True; return ok(s, b'')
            if q == 'test:drop': servers['last']['drop'] = True; return ok(s, b'')
            if q.startswith('test:out:'):  # a cable out, or the Wi-Fi gone: that way ends with all that went over it
                a = q[9:]; phones.pop(a, None)
                for v in servers.values():
                    if v['me'] == a: v['drop'] = True
                return ok(s, b'')
            if q.startswith('test:id:'): a, b = q[8:].split('|'); ids[a] = b; return ok(s, b'')
            if q.startswith('test:told:'): a, b = q[10:].split('|'); told[a] = b; return ok(s, b'')
            if q.startswith('test:black:'): a, b = q[11:].split('|'); (black.add if b == '1' else black.discard)(a); return ok(s, b'')
            if q.startswith('test:locked:'): a, b = q[12:].split('|'); (locked.add if b == '1' else locked.discard)(a); return ok(s, b'')
            if q.startswith('test:mdns:'): n, a, b = q[10:].split('|'); near[:] = [(n, '_adb-tls-connect._tcp', a)] if a else []; leads[a] = b; return ok(s, b'')
            if q == 'test:freeze': stuck.set(); return ok(s, b'')
            if q == 'test:thaw': stuck.clear(); return ok(s, b'')
            if q == 'host:kill': note('kill'); ok(s); s.close(); again.set(); socket.create_connection(l.getsockname()).close(); return  # as the real one: it is gone, until <log>.start asks for a new one
            if q.startswith('host:transport:'):
                me = q[15:]
                if me not in phones: return fail(s, f"device '{me}' not found".encode())
                ok(s); continue
            if q == 'test:authorize': state[0] = 'device'; return ok(s, b'')
            if q.startswith('test:may '): _, k, v = q.split(); may[k] = v == '1'; return ok(s, b'')
            if q == 'test:turn': servers['last']['land'] ^= True; servers['last']['turn'] = 1; servers['last']['reset'] = True; return ok(s, b'')
            if q == 'test:half': servers['last']['turn'] = 4 - servers['last'].get('turn', 1); servers['last']['reset'] = True; return ok(s, b'')  # to the other side: the size stays
            if q.startswith('host-serial:') and q.endswith(':features'): return ok(s, b'shell_v2,cmd,stat_v2' + (b',ls_v2' if may.get('ls', True) else b''))
            m = re.fullmatch(r'host-serial:(.+?):(list-forward|(?:kill)?forward:.*)', q) or re.fullmatch(r'(reverse):(list-forward|(?:kill)?forward:.*)', q)
            if m:  # as adb: two answers for a change, a refusal in place of the first one from the server; the phone's list does not name the phone
                rev = m[1] == 'reverse'; who = '(reverse)' if rev else m[1]; have = ports.setdefault(rev, {}); a = m[2].split(':', 1)
                if a[0] == 'list-forward': return ok(s, ''.join(f'{w} {l} {r}\n' for l, (w, r) in have.items()).encode())
                if rev: ok(s)
                if a[0] == 'killforward':
                    if a[1] not in have: return fail(s, f"listener '{a[1]}' not found".encode())
                    del have[a[1]]
                else:
                    l, r = a[1].removeprefix('norebind:').split(';')
                    if l == 'tcp:7777': return fail(s, b'cannot bind listener: Address already in use')
                    if l in have and a[1].startswith('norebind:'): return fail(s, b'cannot rebind existing socket')
                    have[l] = (who, r)
                note(('reverse ' if rev else '') + a[0], who, a[1]); s.sendall(b'OKAY' * (1 if rev else 2)); return s.close()
            if q.startswith('test:file:'): p, n, t = q[10:].split('|'); stored[p] = (int(n), int(t)); return ok(s, b'')
            if q.startswith('exec:'): ok(s); return shell(s, q[5:], me)
            if q == 'sync:':
                ok(s); b = []; size = 0; what, n = struct.unpack('<4sI', full(s, 8)); path = full(s, n).decode()
                if what in (b'LIST', b'LIS2'): return listing(s, path, what == b'LIS2')
                if what == b'RECV': return give(s, path)
                while True:
                    i, n = struct.unpack('<4sI', full(s, 8))
                    if i == b'DONE': break
                    d = full(s, n); size += n
                    if size < 1 << 24: b.append(d)
                files[re.sub(r',\d+$', '', path)] = b''.join(b); note('push', path, size); note('time', n); s.sendall(b'OKAY\0\0\0\0'); return s.close()
            if q.startswith('localabstract:'):
                srv = servers.get(q[14:])
                if not srv: return fail(s, b'closed')
                ok(s); srv['n'] += 1; return (video if srv['n'] == 1 else audio if srv['audio'] and srv['n'] == 2 else control)(s, srv)
            return fail(s, b'unknown ' + q.encode())
    except (EOFError, OSError, ValueError): pass
def alone(test=os.getppid()):  # a test that was stopped cannot end this: it ends itself
    while os.getppid() == test: time.sleep(1)
    os._exit(0)
threading.Thread(target=alone, daemon=True).start()
l = socket.create_server(('127.0.0.1', 0)); print(l.getsockname()[1], flush=True)
while True:
    c = l.accept()[0]
    if not again.is_set(): threading.Thread(target=serve, args=(c,), daemon=True).start(); continue
    c.close(); at = l.getsockname(); l.close(); start = sys.argv[1] + '.start'
    for p in [p for p in phones if ':' in p]: del phones[p]  # a new server knows only the phones on a cable
    while not os.path.exists(start): time.sleep(.05)
    l = socket.create_server(at); again.clear(); note('started'); os.remove(start)
