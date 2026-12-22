// What a click becomes on this phone now. The way in (the provider) and what the mouse does (the mode) are two things:
// the core says what the phone gives, and this says what can be done with it.

const ONE = ['tap', 'double', 'long', 'drag', 'swipe', 'scroll'], MANY = [...ONE, 'multi'];
const way = (provider, mode, coordinates, precision, gestures, more) => ({ provider, mode, coordinates, precision, gestures, capture: mode === 'relative', calibration: false, experimental: false, state: 'active', ...more });

/**
 * live: what the core told about the phone. bt: { on, curve } where a pointer is led there (`curve` is set for one that
 * goes by measured steps), `here` whether this computer has Bluetooth input.
 * state: active, check (Android is being asked), calibrate, unsupported
 */
export function pointerOf(live, bt = {}, here = true) {
  if (!live) return null;
  if (live.mode === 'aoa') {
    switch (live.input?.pointer) {
      case 'touch': return way('aoa-touch', 'direct', 'absolute-hid', 'exact', ONE, { experimental: true });
      case 'check': return way('aoa-touch', 'direct', 'absolute-hid', 'none', [], { experimental: true, state: 'check' });
      case 'steps': return way('aoa-mouse', 'direct', 'relative-hid', bt.on ? 'calibrated' : 'none', bt.on ? ONE : [], { calibration: true, experimental: true, state: bt.on ? 'active' : 'calibrate' });
      case 'capture': return way('aoa-mouse', 'relative', 'relative-hid', 'none', [...ONE, 'right'], { experimental: true });
    }
    return way('none', 'direct', 'none', 'none', [], { state: 'unsupported' }); // view only
  }
  if (live.os === 'android') {
    switch (live.input?.pointer) {
      case 'touch': return way('uhid-touch', 'direct', 'absolute-hid', 'exact', MANY, { experimental: true });
      case 'check': return way('uhid-touch', 'direct', 'absolute-hid', 'none', [], { experimental: true, state: 'check' });
      case 'steps': return way('uhid-mouse', 'direct', 'relative-hid', bt.on ? 'calibrated' : 'none', bt.on ? ONE : [], { calibration: true, experimental: true, state: bt.on ? 'active' : 'calibrate' });
      case 'capture': return way('uhid-mouse', 'relative', 'relative-hid', 'none', [...ONE, 'right']);
    }
    return way('sdk', 'direct', 'absolute-touch', 'exact', MANY);
  }
  if (live.caps?.touch) return way('coredevice', 'direct', 'native', 'exact', MANY);
  if (!here) return way('none', 'direct', 'none', 'none', [], { state: 'unsupported' });
  return way('bluetooth', 'direct', bt.on && !bt.curve ? 'absolute-hid' : 'relative-hid', !bt.on ? 'none' : bt.curve ? 'calibrated' : 'exact', bt.on ? ONE : [], { calibration: true, state: bt.on ? 'active' : 'calibrate' });
}

export const PROVIDERS = { sdk: 'SDK', 'uhid-touch': 'UHID Touchscreen (ทดลอง)', 'uhid-mouse': 'UHID Mouse', 'aoa-touch': 'AOA HID Touchscreen (ทดลอง)', 'aoa-mouse': 'AOA HID Mouse (ทดลอง)', coredevice: 'CoreDevice HID', bluetooth: 'Bluetooth HID', none: '-' };
export const stateOf = p => ({ check: 'กำลังตรวจกับ Android', calibrate: 'Calibration Required', unsupported: 'Unsupported' })[p.state] ?? (p.mode === 'relative' ? 'Relative Pointer Active' : 'Direct Pointer Active');
