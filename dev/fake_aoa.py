#!/usr/bin/env python3
"""A phone with Kajok Companion, for dev/e2e_aoa.js: speaks core/src/aoa/proto.rs, and writes down what it is told.

The core has to be built with --features fake-aoa, and started with KRAJOK_AOA_FAKE=127.0.0.1:<port>.
usage: fake_aoa.py PORT LOG [--view-only] [--no-touch] [--decline]
"""
import json, socket, struct, sys, threading, time

PORT, LOG, FLAGS = int(sys.argv[1]), sys.argv[2], set(sys.argv[3:])
HOST_HELLO, HELLO, STATE, SIZE, CONFIG, VIDEO, AUDIO, ERROR, PING, PONG, KEYFRAME, STOP, CLIPBOARD = range(1, 14)
log_lock = threading.Lock()


def log(**k):
    with log_lock, open(LOG, "a") as f:
        f.write(json.dumps(k) + "\n")


def message(kind, data=b"", flags=0, pts=0):
    return b"KJ" + struct.pack(">BBBBIQ", 1, kind, flags, 0, len(data), pts) + data


def serve(sock):
    send_lock, got, buf, state = threading.Lock(), b"", b"", {"control": "--view-only" not in FLAGS, "touch": False}
    alive, want_key = threading.Event(), threading.Event()
    alive.set()

    def send(*m):
        with send_lock:
            try:
                sock.sendall(message(*m))
            except OSError:
                alive.clear()

    def tell(capture, why=""):
        send(STATE, json.dumps({"capture": capture, "control": state["control"], "audio": True, "hevc": False,
                                "touch": state["touch"], "message": why}).encode())

    def pictures():
        n = 0
        while alive.is_set():
            pts = int(time.monotonic() * 1e6)
            key = n % 30 == 0 or want_key.is_set()
            want_key.clear()
            send(VIDEO, b"\0\0\0\1\x65KEY" if key else b"\0\0\0\1\x41P", 1 if key else 0, pts)
            send(AUDIO, b"opus", 0, pts)
            n += 1
            time.sleep(1 / 30)

    def capture():
        tell("waiting")
        time.sleep(0.2)
        if "--decline" in FLAGS:
            return tell("stopped", "ไม่ได้อนุญาตให้จับภาพหน้าจอบนมือถือ")
        tell("running")
        send(SIZE, struct.pack(">HHB", 1080, 2400, 0))
        send(CONFIG, b"\0\0\0\1\x67\x42\xc0\x1f\0\0\0\1\x68\xce")
        pictures()

    started = False
    while True:
        try:
            chunk = sock.recv(65536)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
        while len(buf) >= 5:
            kind, n = buf[0], struct.unpack(">I", buf[1:5])[0]
            if len(buf) < 5 + n:
                break
            data, buf = buf[5:5 + n], buf[5 + n:]
            if kind == 1:  # a control request
                request, value, index = data[0], *struct.unpack(">HH", data[1:5])
                log(control=request, id=value, index=index, data=data[5:].hex())
                if request == 56 and value == 12 and "--no-touch" not in FLAGS and not state["touch"]:
                    state["touch"] = True
                    tell("running")
                continue
            got += data
            while len(got) >= 18:
                size = struct.unpack(">I", got[6:10])[0]
                if len(got) < 18 + size:
                    break
                what, body, got = got[3], got[18:18 + size], got[18 + size:]
                if what == PING:
                    send(PONG)
                    continue
                log(message=what, data=body.decode("utf-8", "replace"))
                if what == KEYFRAME:
                    want_key.set()
                if what == HOST_HELLO and not started:
                    started = True
                    send(HELLO, json.dumps({"name": "Pixel Fake", "maker": "Google", "model": "Pixel 8", "android": "15", "sdk": 35,
                                            "screen": [1080, 2400], "audio": True}).encode())
                    threading.Thread(target=capture, daemon=True).start()
    alive.clear()
    log(closed=True)


server = socket.create_server(("127.0.0.1", PORT))
print("ready", flush=True)
while True:
    threading.Thread(target=serve, args=(server.accept()[0],), daemon=True).start()
