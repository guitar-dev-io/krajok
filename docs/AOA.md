# USB Companion (Android Open Accessory)

Mirror and control an Android phone over the USB cable alone: no adb, no USB debugging, no developer options, no
Wi-Fi, no root, no accessibility service, no server.

**Status: experimental. NOT TESTED on any physical phone or computer with a phone attached.** Everything below that
speaks of behaviour of a real device is what the Android documentation says, not what was seen.

## Parts

| Where | What |
|---|---|
| `core/src/aoa/usb.rs` | finds phones, switches to accessory mode (AOA requests 51–53), reads the descriptors, moves bytes over the bulk endpoints (nusb, pure Rust) |
| `core/src/aoa/hid.rs` | turns the reports of `uhid.rs` and `android/pad.rs` into AOA 2.0 HID requests 54–57 |
| `core/src/aoa/proto.rs` | the stream format |
| `core/src/aoa/mod.rs` | the session: handshake, heartbeat, video and sound into the hub, input |
| `android-companion/` | Kajok Companion (Kotlin, framework only, no INTERNET permission) |

The window is the same: the same decoder, recording, screenshots, device frames, pointer calibration and game
controllers. Nothing is decoded or encoded again on the computer.

## Stream format

Header, 18 bytes, big endian: `"KJ"`, version (1), kind, flags, 0, payload length (u32), timestamp in µs (u64).

| Kind | Name | Direction | Payload |
|---|---|---|---|
| 1 | HOST_HELLO | to phone | JSON `{version, stream: {size, fps, mbps, hevc, audio}}`, each second until answered |
| 2 | HELLO | from phone | JSON `{version, name, maker, model, android, sdk, screen: [w, h], audio}` |
| 3 | STATE | from phone | JSON `{capture: waiting\|running\|stopped, control, audio, hevc, touch, message}` |
| 4 | SIZE | from phone | width u16, height u16, rotation u8 (quarters) |
| 5 | CONFIG | from phone | parameter sets, Annex B; flag 2: H.265 |
| 6 | VIDEO | from phone | one access unit; flag 1: key frame, flag 2: H.265 |
| 7 | AUDIO | from phone | one Opus packet, 48 kHz stereo |
| 8 | ERROR | from phone | JSON `{code, message}` (reserved; the app reports through STATE) |
| 9 / 10 | PING / PONG | to / from phone | empty; 6 s of silence ends the session |
| 11 | KEYFRAME | to phone | empty |
| 12 | STOP | to phone | empty; the capture ends 10 s later unless the computer says hello again |
| 13 | CLIPBOARD | to phone | UTF-8 text, taken only while control is allowed |

Bounds: a payload is at most 8 MiB from the phone and 1 MiB to it. The phone queues at most about 2 MiB of video
before it skips to the next key frame, and half a second of sound. The computer holds 32 USB reads before it stops
reading.

## Input

Remote input exists only while the screen is shared and the user's switch in the app is on. Otherwise the session is
view only and no HID device is registered. On disconnect the keys and buttons are let go and the devices unregistered;
on the next connection any leftovers are unregistered first.

- **Direct Pointer**: a HID touch screen is registered. The companion reports whether Android lists an external touch
  screen; if it does not within 5 seconds, a mouse that is led by measured steps replaces it (calibrate with 3 clicks).
- **Relative Pointer**: a HID mouse; the computer's mouse is captured.
- Multi-touch and absolute touch are not promised: one finger is offered until a real phone shows more.
- Which buttons a phone obeys is not known without adb. Back, Home, volume and lock are consumer usages; recent apps
  is Meta+Tab on Android 14 and later.
- Text in any language goes through the phone's clipboard and Ctrl+V.

## Not supported over this way

App list, install, notifications, file sending, shared clipboard from the phone, reading the screen's elements for AI.
These need adb. Screens protected with `FLAG_SECURE` or DRM stay black, and apps that refuse playback capture are
silent. The phone keeps playing its own sound while the computer plays it too.

## Safety with adb and other programs

Listing asks nothing of a phone. A phone is switched only on Connect, and not when the local adb server has it or
another program holds one of its interfaces, unless the user presses “Switch anyway”. A phone that adb lists is not
offered for USB Companion in Automatic mode. No USB driver is installed or changed. Accessory mode lasts until the
cable is unplugged, and file transfer (MTP) may be gone meanwhile.

## Platforms

| | State |
|---|---|
| macOS Apple silicon / Intel | built by CI; NOT TESTED with a phone |
| Windows x64 | NOT SUPPORTED yet: needs a WinUSB driver for the phone before and after the switch, which Kajok will not install by itself (phase D) |
| Linux | builds; needs permission on the USB device (udev); NOT TESTED |

## Testing without a phone

```bash
cd core && cargo test && cargo build --features fake-aoa && node ../dev/e2e_aoa.js
```

`dev/fake_aoa.py` plays the phone over TCP. It proves the core's side of the protocol and the HID requests; it proves
nothing about USB or Android.

## Checklist for real phones (none done)

Phones: Xiaomi 12, Samsung Galaxy, Google Pixel. For each, with USB debugging, Wi-Fi and accessibility services off:

| Check | Xiaomi 12 | Galaxy | Pixel |
|---|---|---|---|
| Phone appears, switches to accessory mode, app opens | NOT TESTED | NOT TESTED | NOT TESTED |
| Picture, orientation and rotation | NOT TESTED | NOT TESTED | NOT TESTED |
| Sound | NOT TESTED | NOT TESTED | NOT TESTED |
| HID keyboard and mouse | NOT TESTED | NOT TESTED | NOT TESTED |
| HID touch screen (Direct Pointer), all four rotations | NOT TESTED | NOT TESTED | NOT TESTED |
| Back, Home, recent apps, volume | NOT TESTED | NOT TESTED | NOT TESTED |
| Unplug and plug in, disconnect and connect again | NOT TESTED | NOT TESTED | NOT TESTED |
| No key stuck after unplugging during a press | NOT TESTED | NOT TESTED | NOT TESTED |
| One hour without stopping | NOT TESTED | NOT TESTED | NOT TESTED |
| Latency, FPS, CPU, memory (computer and phone) | NOT TESTED | NOT TESTED | NOT TESTED |

For latency, film the phone and the window together with a camera at 120 FPS or more while a millisecond clock runs on
the phone. FPS is in the window's toolbar. CPU and memory: Activity Monitor on the Mac.
