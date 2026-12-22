// What a phone looks like from the front, as data: which phone it is (from what its provider says, or else from its
// screen), and the shape, camera and buttons of a frame drawn around its picture. No pictures of real devices.
//
// The iPhone and iPad models, their screens, corner radii, camera shapes and released finishes are taken from BezelCast
// (MIT, Copyright (c) 2026 Vignesh Iyer, https://github.com/vgnshiyer/BezelCast): Sources/BezelCast/Bezel/DeviceProfile.swift,
// DisplayCutout.swift, BezelFinishCatalog.swift, LegacyIPhoneFinishes.swift, IPadFinishes.swift and Documentation/. Its
// colors are approximations for drawn artwork, not Apple's. The Android and foldable models, and every model identifier,
// are Krajok's own approximations.

/** Material colors of the rails (BezelFinish.railColor). */
export const FINISHES = {
  black: 0x242526, white: 0xE4E5E1, silver: 0xC9C9C7, gold: 0xDBC8AD, graphite: 0x4A4947, blue: 0x90AABB, green: 0x9EBEA8,
  pink: 0xD8A8B5, purple: 0xB2A7C2, yellow: 0xE6CD87, coral: 0xEF7861, burgundy: 0x643840, glacier: 0xC0D0DB, lavender: 0xB8B2CD,
  sage: 0xABB9A3, teal: 0x86A8A4, ultramarine: 0x737CB8, starlight: 0xE9DFD0, midnight: 0x303840, 'space-black': 0x353534,
  'space-gray': 0x77787C, 'rose-gold': 0xD6AAA1, 'cosmic-orange': 0xC77643, 'deep-blue': 0x384451, 'sky-blue': 0xB3CADC,
  'cloud-white': 0xE6E5DF, 'light-gold': 0xDED4B8, 'soft-pink': 0xEBCED1, 'mist-blue': 0xA8B7C8, 'natural-titanium': 0xACA69A,
  'black-titanium': 0x454647, 'white-titanium': 0xD6D4CF, 'blue-titanium': 0x414A57, 'desert-titanium': 0xC3AD96,
  'deep-purple': 0x60576B, 'alpine-green': 0x556454, 'sierra-blue': 0x9FB4C6, 'pacific-blue': 0x41616E, 'product-red': 0xB82735,
  // Krajok's own, for frames that are not of one model (the six of the first frame)
  dark: 0x3B3C40, light: 0xCFD1D4, titanium: 0xA39E96, sand: 0xDCC6A6, navy: 0x3F5167, snow: 0xE6E6E8,
};
const THAI = { dark: 'ดำ', light: 'เงิน', titanium: 'ไทเทเนียม', sand: 'ทอง', navy: 'น้ำเงิน', snow: 'ขาว' };
export const finishName = k => THAI[k] ?? (k === 'product-red' ? '(PRODUCT)RED' : k.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' '));
export const GENERIC_FINISHES = ['dark', 'light', 'titanium', 'sand', 'navy', 'snow'];
/** The finish keys of the first frame, as they were saved. */
export const OLD_FINISH = { black: 'dark', silver: 'light', titanium: 'titanium', gold: 'sand', blue: 'navy', white: 'snow' };

// ---- camera shapes (DisplayCutout), in points of the portrait screen; times the display's scale for its pixels ----

const pt = (type, w, h, y = 0) => s => ({ type, w: w * s, h: h * s, y: y * s, shoulder: 6 * s, corner: 10 * s });
const CUT = {
  none: () => ({ type: 'none' }),
  wideNotch: pt('notch', 210, 30), notch: pt('notch', 160, 34),
  island: pt('island', 100, 28, 32 / 3), compactIsland: pt('island', 80, 25, 32 / 3),
};
/** A round camera in the screen: its diameter and centre as shares of the screen's width, from the top-left. */
const hole = (d, x = .5, y = d * 1.25) => () => ({ type: 'hole', d, x, y });

// ---- buttons: on which edge of the frame in its own orientation, where along it (a share), and how long (px) ----

const B = (name, edge, at, len, press = true) => ({ name, edge, at, len, press });
const BUTTONS = {
  iphone: [B('action', 'left', .19, 82, false), B('volumeUp', 'left', .245, 120), B('volumeDown', 'left', .3, 120), B('lock', 'right', .25, 190)],
  iphoneHome: [B('mute', 'left', .17, 60, false), B('volumeUp', 'left', .23, 110), B('volumeDown', 'left', .29, 110), B('lock', 'right', .22, 150), B('home', 'chin')],
  ipad: [B('lock', 'top', .8, 140), B('volumeUp', 'right', .09, 120), B('volumeDown', 'right', .15, 120)],
  ipadHome: [B('lock', 'top', .83, 140), B('volumeUp', 'right', .11, 120), B('volumeDown', 'right', .17, 120), B('home', 'chin')],
  pixel: [B('lock', 'right', .2, 110), B('volumeUp', 'right', .29, 95), B('volumeDown', 'right', .33, 95)],
  galaxy: [B('volumeUp', 'right', .2, 95), B('volumeDown', 'right', .24, 95), B('lock', 'right', .31, 110)],
  tablet: [B('lock', 'top', .1, 110), B('volumeUp', 'top', .17, 95), B('volumeDown', 'top', .215, 95)],
  keys: [B('lock', 'right', .25, 120), B('volumeUp', 'left', .22, 100), B('volumeDown', 'left', .28, 100), B('back', 'chin'), B('home', 'chin'), B('switcher', 'chin')],
};

// ---- the catalog ----

const profile = (p) => {
  const [w, h] = p.screen, short = Math.min(w, h), long = Math.max(w, h), tablet = p.family === 'tablet';
  const home = p.buttons.some(b => b.edge === 'chin' && b.name === 'home'), keys = p.buttons.some(b => b.name === 'back');
  const side = (tablet ? 64 : 42) * (p.unit ?? 1), vertical = home ? (tablet ? 180 : 190) * (p.unit ?? 1) : keys ? 150 * (p.unit ?? 1) : side;
  return {
    id: p.id, manufacturer: p.maker, model: p.name, modelIdentifiers: p.ids || [], platform: p.platform, family: p.family,
    screenBounds: { w, h }, screenAspectRatio: short / long, cornerRadius: p.radius, bezelThickness: { side, top: vertical, bottom: vertical },
    cameraCutout: p.cut, hardwareButtons: p.buttons, supportedFinishes: p.finishes, orientation: w > h ? 'landscape' : 'portrait',
    railColors: p.rails || {}, lightFront: !!p.light, homeButton: home, hinge: !!p.hinge, unit: p.unit ?? 1, generic: !!p.generic,
  };
};
const iPhone = (id, name, ids, screen, radius, cut, finishes, rails, scale = 3) =>
  profile({ id, name, ids, maker: 'Apple', platform: 'ios', family: 'phone', screen, radius, cut: CUT[cut](scale), buttons: BUTTONS.iphone, finishes, rails });
const iPad = (id, name, ids, screen, radius, finishes, rails, light) =>
  profile({ id, name, ids, maker: 'Apple', platform: 'ios', family: 'tablet', screen, radius, cut: CUT.none(), buttons: radius ? BUTTONS.ipad : BUTTONS.ipadHome, finishes, rails, light });
const droid = (id, maker, name, ids, family, screen, radius, cut, buttons, finishes = GENERIC_FINISHES, more = {}) =>
  profile({ id, maker, name, ids, platform: 'android', family, screen, radius, cut: cut(), buttons, finishes, ...more });
const ip = (...a) => a.map(n => 'iPhone' + n), pad = (...a) => a.map(n => 'iPad' + n);

// Finish lists: the first is the model's default (BezelFinishCatalog and its legacy and iPad parts).
const F = {
  p18: ['black', 'silver', 'glacier', 'burgundy'], p17: ['silver', 'cosmic-orange', 'deep-blue'], i17: ['black', 'white', 'mist-blue', 'sage', 'lavender'],
  air: ['space-black', 'cloud-white', 'light-gold', 'sky-blue'], e17: ['black', 'white', 'soft-pink'],
  p16: ['black-titanium', 'white-titanium', 'natural-titanium', 'desert-titanium'], i16: ['black', 'white', 'pink', 'teal', 'ultramarine'], e16: ['black', 'white'],
  p15: ['black-titanium', 'white-titanium', 'blue-titanium', 'natural-titanium'], i15: ['black', 'blue', 'green', 'yellow', 'pink'],
  p14: ['space-black', 'silver', 'gold', 'deep-purple'], i14: ['midnight', 'purple', 'starlight', 'product-red', 'blue', 'yellow'],
  p13: ['graphite', 'gold', 'silver', 'sierra-blue', 'alpine-green'], i13: ['midnight', 'starlight', 'product-red', 'blue', 'pink', 'green'],
  p12: ['graphite', 'silver', 'gold', 'pacific-blue'], i12: ['black', 'white', 'product-red', 'green', 'blue', 'purple'],
};
const R = {
  i15: { black: 0x3C4142, blue: 0xA5BFCC, green: 0xA7BFA7, yellow: 0xD3C985, pink: 0xD7A6AC }, i14: { blue: 0x6586A5, purple: 0xABA3C2, yellow: 0xD8B92C },
  i13: { blue: 0x2E667F, pink: 0xDFC2BE, green: 0x3A5745 }, i12: { blue: 0x245D7A, green: 0xA8CFC2, purple: 0xA49BCC, 'product-red': 0xD94148 },
  air: { blue: 0xABBAC8, purple: 0xC3BDD3 },
};
const PM = [1320, 2868], PRO = [1206, 2622], PM2796 = [1290, 2796], STD = [1179, 2556], PMN = [1284, 2778], STDN = [1170, 2532], MINI = [1080, 2340];

/** Newest first. Where models share a screen, the first one is what its screen alone stands for. */
export const CATALOG = [
  iPhone('iphone-18-pro-max', 'iPhone 18 Pro Max', [], PM, 186, 'compactIsland', F.p18),
  iPhone('iphone-18-pro', 'iPhone 18 Pro', [], PRO, 186, 'compactIsland', F.p18),
  iPhone('iphone-17-pro-max', 'iPhone 17 Pro Max', ip('18,2'), PM, 186, 'island', F.p17),
  iPhone('iphone-17-pro', 'iPhone 17 Pro', ip('18,1'), PRO, 186, 'island', F.p17),
  iPhone('iphone-air', 'iPhone Air', ip('18,4'), [1260, 2736], 186, 'island', F.air),
  iPhone('iphone-17', 'iPhone 17', ip('18,3'), PRO, 186, 'island', F.i17),
  iPhone('iphone-17e', 'iPhone 17e', [], STDN, 142, 'notch', F.e17),
  iPhone('iphone-16-pro-max', 'iPhone 16 Pro Max', ip('17,2'), PM, 186, 'island', F.p16),
  iPhone('iphone-16-pro', 'iPhone 16 Pro', ip('17,1'), PRO, 186, 'island', F.p16),
  iPhone('iphone-16-plus', 'iPhone 16 Plus', ip('17,4'), PM2796, 165, 'island', F.i16),
  iPhone('iphone-16', 'iPhone 16', ip('17,3'), STD, 165, 'island', F.i16),
  iPhone('iphone-16e', 'iPhone 16e', ip('17,5'), STDN, 142, 'notch', F.e16),
  iPhone('iphone-15-pro-max', 'iPhone 15 Pro Max', ip('16,2'), PM2796, 165, 'island', F.p15),
  iPhone('iphone-15-pro', 'iPhone 15 Pro', ip('16,1'), STD, 165, 'island', F.p15),
  iPhone('iphone-15-plus', 'iPhone 15 Plus', ip('15,5'), PM2796, 165, 'island', F.i15, R.i15),
  iPhone('iphone-15', 'iPhone 15', ip('15,4'), STD, 165, 'island', F.i15, R.i15),
  iPhone('iphone-14-pro-max', 'iPhone 14 Pro Max', ip('15,3'), PM2796, 165, 'island', F.p14),
  iPhone('iphone-14-pro', 'iPhone 14 Pro', ip('15,2'), STD, 165, 'island', F.p14),
  iPhone('iphone-14-plus', 'iPhone 14 Plus', ip('14,8'), PMN, 160, 'notch', F.i14, R.i14),
  iPhone('iphone-14', 'iPhone 14', ip('14,7'), STDN, 142, 'notch', F.i14, R.i14),
  iPhone('iphone-13-pro-max', 'iPhone 13 Pro Max', ip('14,3'), PMN, 160, 'notch', F.p13),
  iPhone('iphone-13-pro', 'iPhone 13 Pro', ip('14,2'), STDN, 142, 'notch', F.p13),
  iPhone('iphone-13', 'iPhone 13', ip('14,5'), STDN, 142, 'notch', F.i13, R.i13),
  iPhone('iphone-13-mini', 'iPhone 13 mini', ip('14,4'), MINI, 132, 'notch', F.i13, R.i13),
  iPhone('iphone-12-pro-max', 'iPhone 12 Pro Max', ip('13,4'), PMN, 160, 'wideNotch', F.p12),
  iPhone('iphone-12-pro', 'iPhone 12 Pro', ip('13,3'), STDN, 142, 'wideNotch', F.p12),
  iPhone('iphone-12', 'iPhone 12', ip('13,2'), STDN, 142, 'wideNotch', F.i12, R.i12),
  iPhone('iphone-12-mini', 'iPhone 12 mini', ip('13,1'), MINI, 132, 'wideNotch', F.i12, R.i12),
  iPhone('iphone-11', 'iPhone 11', ip('12,1'), [828, 1792], 83, 'wideNotch', ['black', 'green', 'yellow', 'purple', 'product-red', 'white'], {}, 2),
  iPhone('iphone-xr', 'iPhone XR', ip('11,8'), [828, 1792], 83, 'wideNotch', ['black', 'white', 'blue', 'yellow', 'coral', 'product-red'], {}, 2),
  profile({ id: 'iphone-se', name: 'iPhone SE', ids: ip('14,6', '12,8', '10,1', '10,4', '9,1', '9,3', '8,1'), maker: 'Apple', platform: 'ios', family: 'phone',
    screen: [750, 1334], radius: 0, cut: CUT.none(), buttons: BUTTONS.iphoneHome, finishes: ['midnight', 'starlight', 'product-red'] }),

  iPad('ipad-pro-13', 'iPad Pro 13-inch (M4/M5)', pad('16,5', '16,6'), [2064, 2752], 36, ['space-black', 'silver']),
  iPad('ipad-pro-12-9-air-13', 'iPad Pro 12.9-inch (2018-2022)', pad('8,5', '8,6', '8,7', '8,8', '8,11', '8,12', '13,8', '13,9', '13,10', '13,11', '14,5', '14,6'), [2048, 2732], 36, ['space-gray', 'silver']),
  iPad('ipad-air-13', 'iPad Air 13-inch (M2/M3/M4)', pad('14,10', '14,11', '15,5', '15,6'), [2048, 2732], 36, ['space-gray', 'starlight', 'blue', 'purple'], R.air),
  iPad('ipad-pro-12-9-home-button', 'iPad Pro 12.9-inch (1st/2nd gen)', pad('6,7', '6,8', '7,1', '7,2'), [2048, 2732], 0, ['space-gray', 'silver', 'gold'], {}, true),
  iPad('ipad-pro-11-m4', 'iPad Pro 11-inch (M4/M5)', pad('16,3', '16,4'), [1668, 2420], 36, ['space-black', 'silver']),
  iPad('ipad-pro-11', 'iPad Pro 11-inch (2018-2022)', pad('8,1', '8,2', '8,3', '8,4', '8,9', '8,10', '13,4', '13,5', '13,6', '13,7', '14,3', '14,4'), [1668, 2388], 36, ['space-gray', 'silver']),
  iPad('ipad-11-air-11', 'iPad (A16 / 10th gen)', pad('13,18', '13,19', '15,7', '15,8'), [1640, 2360], 36, ['silver', 'blue', 'pink', 'yellow'], { blue: 0x7BA7BF, pink: 0xDE93AC, yellow: 0xE7CE64 }),
  iPad('ipad-air-11', 'iPad Air 11-inch (M2/M3/M4)', pad('14,8', '14,9', '15,3', '15,4'), [1640, 2360], 36, ['space-gray', 'starlight', 'blue', 'purple'], R.air),
  iPad('ipad-air-10-9-5', 'iPad Air 10.9-inch (5th gen)', pad('13,16', '13,17'), [1640, 2360], 36, ['space-gray', 'starlight', 'pink', 'purple', 'blue'], { blue: 0x91B3C7, purple: 0xB5ADD0, pink: 0xE7CDD0 }),
  iPad('ipad-air-10-9-4', 'iPad Air 10.9-inch (4th gen)', pad('13,1', '13,2'), [1640, 2360], 36, ['space-gray', 'silver', 'rose-gold', 'green', 'sky-blue'], { green: 0xC6D6CC, 'sky-blue': 0xB8CEDB }),
  iPad('ipad-mini-8-3', 'iPad mini (A17 Pro)', pad('16,1', '16,2'), [1488, 2266], 36, ['space-gray', 'starlight', 'blue', 'purple'], { blue: 0xB7C9D3, purple: 0xC9C4DB }),
  iPad('ipad-mini-8-3-6', 'iPad mini 8.3-inch (6th gen)', pad('14,1', '14,2'), [1488, 2266], 36, ['space-gray', 'starlight', 'pink', 'purple'], { pink: 0xE7D2CE, purple: 0xBEBACD }),
  iPad('ipad-10-2', 'iPad 10.2-inch (9th gen)', pad('12,1', '12,2'), [1620, 2160], 0, ['space-gray', 'silver']),
  iPad('ipad-10-2-7-8', 'iPad 10.2-inch (7th/8th gen)', pad('7,11', '7,12', '11,6', '11,7'), [1620, 2160], 0, ['space-gray', 'silver', 'gold'], {}, true),
  iPad('ipad-air-10-5-pro-10-5', 'iPad Air 10.5-inch (3rd gen)', pad('11,3', '11,4'), [1668, 2224], 0, ['space-gray', 'silver', 'gold'], {}, true),
  iPad('ipad-pro-10-5', 'iPad Pro 10.5-inch', pad('7,3', '7,4'), [1668, 2224], 0, ['space-gray', 'silver', 'gold', 'rose-gold'], {}, true),
  iPad('ipad-9-7-mini-retina', 'iPad 9.7-inch (5th/6th gen)', pad('6,11', '6,12', '7,5', '7,6'), [1536, 2048], 0, ['space-gray', 'silver', 'gold'], {}, true),
  iPad('ipad-pro-9-7', 'iPad Pro 9.7-inch', pad('6,3', '6,4'), [1536, 2048], 0, ['space-gray', 'silver', 'gold', 'rose-gold'], {}, true),
  iPad('ipad-air-2', 'iPad Air 2', pad('5,3', '5,4'), [1536, 2048], 0, ['space-gray', 'silver', 'gold'], {}, true),
  iPad('ipad-mini-7-9', 'iPad mini 7.9-inch (4th/5th gen)', pad('5,1', '5,2', '11,1', '11,2'), [1536, 2048], 0, ['space-gray', 'silver', 'gold'], {}, true),

  // Android: Krajok's approximations; `ids` are ro.product.model (a trailing * takes every region's letters)
  droid('pixel-9-pro-xl', 'Google', 'Pixel 9 Pro XL', ['Pixel 9 Pro XL'], 'phone', [1344, 2992], 150, hole(.034), BUTTONS.pixel),
  droid('pixel-9-pro', 'Google', 'Pixel 9 Pro', ['Pixel 9 Pro'], 'phone', [1280, 2856], 145, hole(.035), BUTTONS.pixel),
  droid('pixel-9', 'Google', 'Pixel 9', ['Pixel 9'], 'phone', [1080, 2424], 120, hole(.04), BUTTONS.pixel),
  droid('pixel-8-pro', 'Google', 'Pixel 8 Pro', ['Pixel 8 Pro'], 'phone', [1344, 2992], 130, hole(.034), BUTTONS.pixel),
  droid('pixel-8', 'Google', 'Pixel 8', ['Pixel 8', 'Pixel 8a'], 'phone', [1080, 2400], 110, hole(.04), BUTTONS.pixel),
  droid('pixel-7-pro', 'Google', 'Pixel 7 Pro', ['Pixel 7 Pro'], 'phone', [1440, 3120], 120, hole(.032), BUTTONS.pixel),
  droid('pixel-7', 'Google', 'Pixel 7', ['Pixel 7', 'Pixel 7a'], 'phone', [1080, 2400], 100, hole(.04), BUTTONS.pixel),
  droid('pixel-9-pro-fold', 'Google', 'Pixel 9 Pro Fold', ['Pixel 9 Pro Fold'], 'foldable', [2076, 2152], 60, hole(.024, .78, .03), BUTTONS.pixel, GENERIC_FINISHES, { hinge: true }),
  droid('pixel-9-pro-fold-cover', 'Google', 'Pixel 9 Pro Fold (cover)', ['Pixel 9 Pro Fold'], 'phone', [1080, 2424], 110, hole(.04), BUTTONS.pixel),
  droid('pixel-fold', 'Google', 'Pixel Fold', ['Pixel Fold'], 'foldable', [2208, 1840], 50, hole(0), BUTTONS.tablet, GENERIC_FINISHES, { hinge: true }),
  droid('pixel-fold-cover', 'Google', 'Pixel Fold (cover)', ['Pixel Fold'], 'phone', [1080, 2092], 100, hole(.04), BUTTONS.pixel),
  droid('pixel-tablet', 'Google', 'Pixel Tablet', ['Pixel Tablet'], 'tablet', [2560, 1600], 40, hole(0), BUTTONS.tablet),
  droid('galaxy-s24-ultra', 'Samsung', 'Galaxy S24 Ultra', ['SM-S928*'], 'phone', [1440, 3120], 40, hole(.032, .5, .04), BUTTONS.galaxy),
  droid('galaxy-s24-plus', 'Samsung', 'Galaxy S24+', ['SM-S926*'], 'phone', [1440, 3120], 130, hole(.032, .5, .04), BUTTONS.galaxy),
  droid('galaxy-s24', 'Samsung', 'Galaxy S24', ['SM-S921*'], 'phone', [1080, 2340], 100, hole(.036, .5, .042), BUTTONS.galaxy),
  droid('galaxy-s23-ultra', 'Samsung', 'Galaxy S23 Ultra', ['SM-S918*'], 'phone', [1440, 3088], 60, hole(.032, .5, .04), BUTTONS.galaxy),
  droid('galaxy-s23', 'Samsung', 'Galaxy S23', ['SM-S911*', 'SM-S916*'], 'phone', [1080, 2340], 100, hole(.036, .5, .042), BUTTONS.galaxy),
  droid('galaxy-z-fold6', 'Samsung', 'Galaxy Z Fold6', ['SM-F956*'], 'foldable', [1856, 2160], 40, hole(.024, .78, .03), BUTTONS.galaxy, GENERIC_FINISHES, { hinge: true }),
  droid('galaxy-z-fold6-cover', 'Samsung', 'Galaxy Z Fold6 (cover)', ['SM-F956*'], 'phone', [968, 2376], 80, hole(.04, .5, .045), BUTTONS.galaxy),
  droid('galaxy-z-fold5', 'Samsung', 'Galaxy Z Fold5', ['SM-F946*'], 'foldable', [1812, 2176], 40, hole(.024, .78, .03), BUTTONS.galaxy, GENERIC_FINISHES, { hinge: true }),
  droid('galaxy-z-fold5-cover', 'Samsung', 'Galaxy Z Fold5 (cover)', ['SM-F946*'], 'phone', [904, 2316], 80, hole(.04, .5, .045), BUTTONS.galaxy),
  droid('galaxy-z-flip5', 'Samsung', 'Galaxy Z Flip5', ['SM-F731*'], 'foldable', [1080, 2640], 100, hole(.036, .5, .04), BUTTONS.galaxy, GENERIC_FINISHES, { hinge: 'across' }),
  droid('galaxy-tab-s9', 'Samsung', 'Galaxy Tab S9', ['SM-X710*', 'SM-X716*'], 'tablet', [2560, 1600], 40, hole(0), BUTTONS.tablet),
];
const BY_ID = new Map(CATALOG.map(p => [p.id, p]));
export const profileById = id => BY_ID.get(id) ?? null;

// ---- generic frames: shaped from the picture itself, as the first frame was ----

/** The frame of a phone that is not in the catalog, from the shape of its w×h picture (in its px). */
export function genericOf(w, h, platform, keys = false) {
  const S = Math.min(w, h), L = Math.max(w, h), ratio = L / S, ios = platform === 'ios';
  const tablet = ratio <= 1.7, home = ios && !tablet && ratio < 1.9, u = S / (tablet ? 1640 : 1179); // 16:10 (1.6) tablets are tablets; 16:9 (1.78) phones stay phones
  const screen = tablet && !ios ? [L, S] : [S, L]; // how it is held by itself: phones and iPads upright, Android tablets on their side
  const base = { id: 'generic', maker: '', ids: [], platform, unit: u, generic: true, finishes: GENERIC_FINISHES, screen };
  if (tablet) return profile({ ...base, name: ios ? 'iPad' : 'แท็บเล็ต Android', family: 'tablet', radius: (ios ? .035 : .03) * S, cut: CUT.none(), buttons: ios ? BUTTONS.ipad : BUTTONS.tablet });
  if (home) return profile({ ...base, name: 'iPhone ที่มีปุ่มโฮม', family: 'phone', radius: 0, cut: CUT.none(), buttons: BUTTONS.iphoneHome });
  if (ios) return profile({ ...base, name: 'iPhone', family: 'phone', radius: .14 * S, cut: { type: 'island', w: .32 * S, h: .094 * S, y: .028 * S }, buttons: BUTTONS.iphone });
  if (keys) return profile({ ...base, name: 'Android มีปุ่มใต้จอ', family: 'phone', radius: .03 * S, cut: CUT.none(), buttons: BUTTONS.keys });
  return profile({ ...base, name: 'Android', family: 'phone', radius: .08 * S, cut: hole(.034, .5, .04)(), buttons: BUTTONS.pixel });
}

// ---- which one it is ----

const norm = s => String(s || '').trim().toLowerCase();
const idMatch = (want, have) => { want = norm(want); have = norm(have); return want.endsWith('*') ? have.startsWith(want.slice(0, -1)) : want === have; };
const shapeOf = (w, h) => Math.min(w, h) / Math.max(w, h);

/**
 * The profile of the phone that is open. What its provider said goes first: `model` is the ProductType of an iPhone
 * ("iPhone15,2") or ro.product.model of an Android ("Pixel 8", "SM-S918B"), `name` its market name. Models that share
 * an identifier (a foldable's two screens) are told apart by the shape of the picture. Only then the phone's own screen
 * size `native` (or the picture's size) in px, among the models of its `maker` when that is known (many Androids share
 * a screen), and at last a generic frame. `how` says which way it was found.
 */
export function matchProfile({ platform, model, name, maker, w, h, native } = {}) {
  const same = CATALOG.filter(p => p.platform === platform), shape = w && h ? shapeOf(w, h) : 0;
  const nearest = list => list.reduce((a, p) => (!a || Math.abs(p.screenAspectRatio - shape) < Math.abs(a.screenAspectRatio - shape) ? p : a), null);
  for (const key of [model, name]) {
    if (!norm(key)) continue;
    const byId = same.filter(p => p.modelIdentifiers.some(i => idMatch(i, key)));
    if (byId.length) return { profile: shape ? nearest(byId) : byId[0], how: 'model' };
    const byName = same.filter(p => norm(p.model) === norm(key));
    if (byName.length) return { profile: byName[0], how: 'model' };
  }
  const kin = norm(maker) ? same.filter(p => norm(p.manufacturer) === norm(maker)) : same;
  for (const [a, b] of [native || [], [w, h]]) {
    if (!(a > 0 && b > 0)) continue;
    const p = kin.find(p => (p.screenBounds.w === a && p.screenBounds.h === b) || (p.screenBounds.w === b && p.screenBounds.h === a));
    if (p) return { profile: p, how: 'resolution' };
  }
  return { profile: genericOf(w || 9, h || 19.5, platform), how: 'generic' };
}

/** Models whose frame fits a picture of this shape without squeezing it (DeviceProfile.compatible, tolerance .05). */
export function compatible(w, h, platform, tolerance = .05) {
  const s = shapeOf(w, h);
  return CATALOG.filter(p => p.platform === platform && Math.abs(p.screenAspectRatio - s) < tolerance);
}

/** The rail color of a finish on this profile (BezelPalette.components). */
export function railOf(profile, finish) {
  const k = profile.supportedFinishes.includes(finish) ? finish : profile.supportedFinishes[0];
  return profile.railColors[k] ?? FINISHES[k] ?? FINISHES.dark;
}
