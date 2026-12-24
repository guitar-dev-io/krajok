"""An iOS 16 phone as usbmuxd shows it, for tests only: usbmux, lockdown with TLS, image mounter,
screenshotr, installation_proxy. usage: fake_ios16.py <log> ; prints the port."""
import json, os, plistlib, socket, ssl, struct, subprocess, sys, tempfile, threading, time
log = open(sys.argv[1], 'w', buffering=1); D = tempfile.mkdtemp(); U = '0123456789abcdef0123456789abcdef01234567'
subprocess.run(f'openssl req -x509 -newkey rsa:2048 -nodes -keyout {D}/k -out {D}/c -days 9 -subj /CN=x -addext basicConstraints=CA:FALSE', shell=True, check=True, capture_output=True)
C, K = open(D + '/c', 'rb').read(), open(D + '/k', 'rb').read()
REC = plistlib.dumps(dict(DeviceCertificate=C, HostCertificate=C, HostPrivateKey=K, RootCertificate=C, RootPrivateKey=K, HostID='H', SystemBUID='B', WiFiMACAddress='00:00:00:00:00:00', EscrowBag=b'x'))
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(D + '/c', D + '/k')
png = subprocess.run('ffmpeg -v error -f lavfi -i testsrc2=s=750x1334:r=8:d=2 -f image2pipe -c:v png -', shell=True, capture_output=True).stdout
pics = [b'\x89PNG' + x for x in png.split(b'\x89PNG')[1:]]
APPS = {'com.apple.Preferences': dict(CFBundleDisplayName='Settings', CFBundleExecutable='Preferences', ApplicationType='System', CFBundleShortVersionString='1.0'),
        'com.example.notes': dict(CFBundleDisplayName='Notes X', CFBundleExecutable='NotesX', ApplicationType='User', CFBundleShortVersionString='2.1'),
        'com.apple.hidden': dict(CFBundleName='Hidden', ApplicationType='System', SBAppTags=['hidden'])}
VALUES = dict(ProductVersion='16.7.16', DeviceName='iPhone 8 จำลอง', ProductType='iPhone10,1', UniqueDeviceID=U)
PORTS = {'com.apple.mobile.mobile_image_mounter': 1001, 'com.apple.mobile.screenshotr': 1002, 'com.apple.mobile.installation_proxy': 1003}
def full(s, n):
    b = b''
    while len(b) < n:
        x = s.recv(n - len(b))
        if not x: raise EOFError
        b += x
    return b
def rd(s): return plistlib.loads(full(s, struct.unpack('>I', full(s, 4))[0]))
def wr(s, v, f=plistlib.FMT_XML): b = plistlib.dumps(v, fmt=f); s.sendall(struct.pack('>I', len(b)) + b)
def lockdown(s):
    while True:
        q = rd(s); r = q['Request']
        if r == 'GetValue': wr(s, dict(Request=r, Value=VALUES[q['Key']]) if q.get('Key') in VALUES else dict(Request=r, Error='MissingValue'))
        elif r == 'SetValue': log.write(json.dumps(['set', q['Domain'], q['Key'], q['Value']]) + '\n'); wr(s, dict(Request=r))
        elif r == 'StartSession': wr(s, dict(Request=r, EnableSessionSSL=True, SessionID='S')); s = ctx.wrap_socket(s, server_side=True)
        elif r == 'StartService':
            p = PORTS.get(q['Service']); log.write(json.dumps(['start', q['Service']]) + '\n')
            wr(s, dict(Request=r, Port=p, Service=q['Service'], EnableServiceSSL=True) if p else dict(Request=r, Error='InvalidService'))
        else: wr(s, dict(Request=r))
def mounter(s):
    while True:
        c = rd(s)['Command']; wr(s, dict(DeveloperModeStatus=True) if c == 'QueryDeveloperModeStatus' else dict(ImageSignature=[b'sig'], Status='Complete'))
def shots(s):
    B = plistlib.FMT_BINARY; wr(s, ['DLMessageVersionExchange', 400, 0], B); rd(s); wr(s, ['DLMessageDeviceReady'], B); i = 0
    while True:
        rd(s); time.sleep(.12); wr(s, ['DLMessageProcessMessage', dict(MessageType='ScreenShotReply', ScreenShotData=pics[i % len(pics)])], B); i += 1
def inst(s):
    while True:
        q = rd(s); c = q['Command']
        if c == 'Lookup':
            ids = q['ClientOptions'].get('BundleIDs'); wr(s, dict(LookupResult={k: v for k, v in APPS.items() if not ids or k in ids}, Status='Complete'))
        elif c == 'Uninstall': APPS.pop(q['ApplicationIdentifier']); log.write(json.dumps(['uninstall', q['ApplicationIdentifier']]) + '\n'); wr(s, dict(Status='Complete'))
def mux(s):
    try:
        while True:
            n, ver, typ, tag = struct.unpack('<IIII', full(s, 16)); q = plistlib.loads(full(s, n - 16)); m = q['MessageType']; r = dict(MessageType='Result', Number=0); port = None
            if m == 'ListDevices': r = dict(DeviceList=[dict(DeviceID=7, MessageType='Attached', Properties=dict(ConnectionType='USB', DeviceID=7, SerialNumber=U, ConnectionSpeed=480000000, LocationID=1, ProductID=4776))])
            elif m == 'ReadBUID': r = dict(BUID='B')
            elif m == 'ReadPairRecord': r = dict(PairRecordData=REC)
            elif m == 'Connect': port = socket.ntohs(q['PortNumber'])
            b = plistlib.dumps(r); s.sendall(struct.pack('<IIII', len(b) + 16, 1, 8, tag) + b)
            if port:
                if port == 62078: return lockdown(s)
                return {1001: mounter, 1002: shots, 1003: inst}[port](ctx.wrap_socket(s, server_side=True))
    except (EOFError, OSError): pass
def alone(test=os.getppid()):  # a test that was stopped cannot end this: it ends itself
    while os.getppid() == test: time.sleep(1)
    os._exit(0)
threading.Thread(target=alone, daemon=True).start()
l = socket.create_server(('127.0.0.1', 0)); print(l.getsockname()[1], flush=True)
while True: threading.Thread(target=mux, args=(l.accept()[0],), daemon=True).start()
