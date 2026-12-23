#!/usr/bin/env python3
"""Stands in for UxPlay 1.74 as a receiver that stays up: says what it says, as told by the lines added to $KAJOK_AIR/do. For tests only."""
import os, subprocess, sys, time
a = sys.argv[1:]; at = os.environ['KAJOK_AIR']; say = lambda t: print(t, flush=True)
if '-h' in a:
    say('UxPlay 1.74: An open-source AirPlay mirroring server.\nOptions:\n-n name   Specify network name\n-p2p      Peer-to-peer\n-pin[xxxx]Use a PIN\n-reg [fn] Keep a register\n-key [fn] Store a key\n-m [mac]  Set the MAC address'); sys.exit()
open(at + '/args', 'a').write('\t'.join(a) + '\n'); do = at + '/do'; open(do, 'a').close(); f = open(do); f.seek(0, 2); video = None
say('Initialized server socket(s)')
who = lambda n: say(f'connection request from {n} (iPhone15,2) with deviceID = AA:BB:CC:DD:EE:01')
while True:
    l = f.readline().split()
    if not l: time.sleep(.05); continue
    if l[0] == 'pin': say('Accepted IPv4 client on socket 9, port 7000'); who('Ann'); say('*** CLIENT MUST NOW ENTER PIN = "4821" AS AIRPLAY PASSWORD')
    elif l[0] == 'wrong': say('*** client authentication failed'); say('Connection closed on socket 9')
    elif l[0] == 'right':
        open(a[a.index('-reg') + 1], 'a').write('A' * 43 + '=,2026-12-20 10:00:00,AA:BB:CC:DD:EE:01,Ann\n'); say('registered new client: Ann DeviceID = AA:BB:CC:DD:EE:01 PK = '); say('A' * 43 + '=')
    elif l[0] == 'play':
        say('Accepted IPv4 client on socket 9, port 7000'); who('Ann'); port = next(x for x in a if 'udpsink' in x).split('port=')[1]
        video = subprocess.Popen(['ffmpeg', '-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=s=498x1080:r=60', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '99999', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-bsf:v', 'dump_extra', '-f', 'rtp', f'rtp://127.0.0.1:{port}?pkt_size=1200'])
        subprocess.Popen(['sh', '-c', f'cat > /dev/null; kill {video.pid} 2> /dev/null'], stdin=subprocess.PIPE)  # the encoder ends with this program, also when that is killed outright
    elif l[0] in ('stop', 'crash'):
        if video: video.kill(); video.wait(); video = None
        if l[0] == 'crash': say('*** ERROR: something broke'); sys.exit(1)
        say('Connection closed on socket 9')
