"""An adb server with one Android phone behind it, for tests only. usage: fake_adb.py <log> ; prints the port.
Speaks the smart socket protocol and scrcpy 5.1's sockets: H.264 in its packets, and a log of the control messages."""
import json, re, socket, struct, subprocess, sys, threading, time
log = open(sys.argv[1], 'w', buffering=1); note = lambda *a: log.write(json.dumps(a) + '\n'); servers = {}; state = ['unauthorized']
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
def full(s, n):
    b = b''
    while len(b) < n:
        x = s.recv(n - len(b))
        if not x: raise EOFError
        b += x
    return b
def ok(s, d=None): s.sendall(b'OKAY' + (b'' if d is None else b'%04x' % len(d) + d))
def fail(s, m): s.sendall(b'FAIL%04x' % len(m) + m); s.close()
def video(s, srv):
    s.sendall(b'\0'); srv['ready'].wait(10); s.sendall(b'Test'.ljust(64, b'\0') + b'h264')
    while True:
        cfg, fr = (L if srv['land'] else P); w, h = (1920, 864) if srv['land'] else (864, 1920); srv['reset'] = False
        s.sendall(struct.pack('>III', 0x80000000, w, h) + struct.pack('>QI', 1 << 62, len(cfg)) + cfg)
        for i, (k, d) in enumerate(fr):
            if srv['reset']: break
            s.sendall(struct.pack('>QI', (1 << 61 if k else 0) | i * 16667, len(d)) + d); time.sleep(1 / 62)
def control(s, srv):
    srv['ready'].set()
    while True:
        t = full(s, 1)[0]
        if t == 0: note('key', *struct.unpack('>BIII', full(s, 13)))
        elif t == 2: a, i, x, y, w, h, p, _, _ = struct.unpack('>BQIIHHHII', full(s, 31)); note('touch', a, i, x, y, w, h, p)
        elif t == 9: q, p, n = struct.unpack('>QBI', full(s, 13)); note('text', p, full(s, n).decode())
        elif t == 16: note('start', full(s, full(s, 1)[0]).decode())
        elif t == 17: note('reset'); srv['reset'] = True
        else: note('unknown', t)
def shell(s, c):
    note('exec', c)
    if 'getprop ro.product' in c: s.sendall('Xiaomi จำลอง\n25128PNA1G\n16\n'.encode())
    elif 'getprop ro.build' in c: s.sendall(b'16\n')
    elif 'list_apps' in c: s.sendall(b'[server] INFO: List of apps:\n * Settings                       com.android.settings\n - LINE                           jp.naver.line.android\n')
    elif c.startswith('ps '): s.sendall(b'NAME\njp.naver.line.android\n')
    elif 'package install' in c: n = int(re.search(r'-S (\d+)', c)[1]); note('apk', len(full(s, n))); s.sendall(b'Success\n')
    elif 'uiautomator' in c:
        s.sendall('Physical size: 1440x3200\nOverride size: 1080x2400\n<?xml version="1.0" encoding="UTF-8"?><hierarchy rotation="0"><node class="android.widget.FrameLayout" text="" content-desc="" bounds="[0,0][1080,2400]" clickable="false" resource-id=""><node class="android.widget.Button" text="ส่ง &amp; ปิด" content-desc="" clickable="true" resource-id="a:id/ok" bounds="[440,1100][640,1300]"/></node></hierarchy>'.encode())
    elif 'wlan0' in c: s.sendall(b'3: wlan0\n    inet 192.168.1.77/24 brd x\n')
    elif 'scid=' in c:
        assert 'Server 5.1 ' in c and 'jar' in files; time.sleep(.5)
        srv = servers['scrcpy_' + re.search('scid=([0-9a-f]{8})', c)[1]] = dict(n=0, ready=threading.Event(), reset=False, land=False); servers['last'] = srv
        s.sendall(b'[server] INFO: Device: [Xiaomi]\n')
        while s.recv(1): pass
    s.close()
files = {}
def serve(s):
    try:
        while True:
            q = full(s, int(full(s, 4), 16)).decode()
            if q == 'host:devices-l': return ok(s, f'SER1 {state[0]} product:x model:y\n'.encode()) or s.close()
            if q == 'host:kill': note('kill'); return ok(s, b'')
            if q.startswith('host:transport:'): ok(s); continue
            if q == 'test:authorize': state[0] = 'device'; return ok(s, b'')
            if q == 'test:turn': servers['last']['land'] ^= True; servers['last']['reset'] = True; return ok(s, b'')
            if q.startswith('exec:'): ok(s); return shell(s, q[5:])
            if q == 'sync:':
                ok(s); b = b''; _, n = struct.unpack('<4sI', full(s, 8)); path = full(s, n).decode()
                while True:
                    i, n = struct.unpack('<4sI', full(s, 8))
                    if i == b'DONE': break
                    b += full(s, n)
                files['jar'] = b; note('push', path, len(b)); s.sendall(b'OKAY\0\0\0\0'); return s.close()
            if q.startswith('localabstract:'):
                srv = servers.get(q[14:])
                if not srv: return fail(s, b'closed')
                ok(s); srv['n'] += 1; return (video if srv['n'] == 1 else control)(s, srv)
            return fail(s, b'unknown ' + q.encode())
    except (EOFError, OSError, ValueError): pass
l = socket.create_server(('127.0.0.1', 0)); print(l.getsockname()[1], flush=True)
while True: threading.Thread(target=serve, args=(l.accept()[0],), daemon=True).start()
