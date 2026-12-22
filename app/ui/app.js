import { Screen } from './video.js';
import { Input } from './input.js';

const $ = id => document.getElementById(id), host = window.host, mac = host.platform === 'darwin';
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
let lastName = '', set = {}, ws, seq = 0, live = null, connecting = false, devTimer, lastReq = null;
const calls = new Map();

// ---- the core ----

function send(m) { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); }
function call(op, m = {}) {
  return new Promise((ok, no) => {
    if (ws?.readyState !== 1) return no(new Error('ส่วนเชื่อมต่อกำลังเริ่มทำงาน ลองอีกครั้ง'));
    const id = ++seq; calls.set(id, { ok, no }); send({ ...m, op, id });
  });
}
async function open() {
  let e;
  try { e = await host.endpoint(); } catch (x) { toast('เริ่มส่วนเชื่อมต่อไม่ได้: ' + x.message); return; }
  const s = ws = new WebSocket(`ws://127.0.0.1:${e.port}/ws?token=${e.token}`);
  s.binaryType = 'arraybuffer';
  s.onopen = () => { if (!live) refresh(); };
  s.onclose = () => {
    if (ws !== s) return;
    for (const c of calls.values()) c.no(new Error('ส่วนเชื่อมต่อหยุดทำงาน'));
    calls.clear();
    if (live) leave('ส่วนเชื่อมต่อหยุดทำงาน');
  };
  s.onmessage = m => {
    if (typeof m.data !== 'string') {
      const b = new Uint8Array(m.data);
      if (live) screen.push(b[0], b[1] === 1, 0, b.subarray(6));
      return;
    }
    const d = JSON.parse(m.data);
    if (d.id) {
      const c = calls.get(d.id); calls.delete(d.id);
      if (c) d.ok ? c.ok(d.result) : c.no(Object.assign(new Error(d.error), { code: d.code }));
    } else on[d.ev]?.(d.data);
  };
}
const on = {
  stage: t => { $('stage').textContent = t; },
  display: d => { screen.crop = d; screen.repaint(); },
  rotation: r => { screen.auto = r; input.release(); screen.repaint(); },
  warn: t => toast(t),
  bt: d => btEvent(d),
  lost: t => { if (live) leave(t); },
  log: t => console.info(t),
  airplay: a => {
    if (a.error) toast(a.error);
    if (a.on && !a.live) toast(`บน iPhone เปิดศูนย์ควบคุม แตะสะท้อนหน้าจอ แล้วเลือก ${a.name}`, null, 20000);
    if (a.live) { toast('รับภาพจาก AirPlay แล้ว'); screen.reset(); screen.upright = true; }
    if (!a.on && screen.upright) { screen.reset(); screen.upright = false; send({ op: 'keyframe' }); }
    press('air', !!a.on);
  },
};

// ---- home ----

async function refresh() {
  clearTimeout(devTimer);
  if (!live && !connecting && ws?.readyState === 1) {
    try { devices(await call('devices')); } catch (e) { devices(null, e); }
  }
  devTimer = setTimeout(refresh, 2500);
}
let shownDevices = '', elsewhere = [];
function devices(list, err) {
  const key = JSON.stringify([list, err?.code, elsewhere]);
  if (key === shownDevices) return; // keeps focus and clicks steady
  shownDevices = key;
  const fresh = (list || []).filter(d => d.paired && d.os !== 'android' && !set.seen?.[d.udid]);
  if (fresh.length) { set.seen = { ...set.seen, ...Object.fromEntries(fresh.map(d => [d.udid, d.name])) }; host.set('seen', set.seen); }
  const box = $('devices');
  if (err) {
    const b = el('div', { className: 'empty' }, el('b', { textContent: err.message }), el('p', {
      textContent: mac ? 'รีสตาร์ต Mac แล้วเปิดโปรแกรมใหม่' : err.code === 'nomux' ? 'Windows ต้องมีแอป Apple Devices (หรือ iTunes) จึงจะคุยกับ iPhone ได้ ติดตั้งแล้วเปิดแอปนั้นหนึ่งครั้ง' : '',
    }));
    if (!mac && err.code === 'nomux') b.append(el('p', {}, el('button', { textContent: 'ดาวน์โหลด Apple Devices', onclick: () => host.link('itunes') })));
    return box.replaceChildren(b);
  }
  if (!list.length) return box.replaceChildren(el('div', { className: 'empty' }, el('b', { textContent: 'เสียบ iPhone หรือ Android เข้ากับคอมพิวเตอร์' }),
    el('p', { textContent: 'ครั้งแรกต้องใช้สาย iPhone ให้แตะ “เชื่อถือ” ส่วน Android ให้เปิดการแก้ไขจุดบกพร่อง USB ในตัวเลือกสำหรับนักพัฒนาก่อน' })));
  box.replaceChildren(...list.map(d => {
    const droid = d.os === 'android', how = { android: 'แตะและเล่นเกมได้', native: 'ภาพ 60 FPS สั่งงานได้ทันที', view: mac ? 'ภาพสดผ่านสาย แตะผ่าน Bluetooth' : 'ดูภาพและจัดการแอป', old: 'เวอร์ชันนี้เก่าเกินไป' }[d.mode];
    const row = el('div', { className: 'dev' },
      el('div', {}, el('b', { textContent: d.name }), el('small', { textContent: d.paired ? `${droid ? 'Android' : 'iOS'} ${d.version} · ${d.conn === 'Network' ? 'WiFi' : 'สาย USB'} · ${how}` : droid ? 'ปลดล็อกมือถือ แล้วแตะอนุญาตการแก้ไขจุดบกพร่อง USB' : 'ยังไม่ได้จับคู่ กดเชื่อมต่อแล้วแตะ “เชื่อถือ” บน iPhone' })),
      elsewhere.includes(d.udid) ? el('button', { className: 'go', textContent: 'ไปที่หน้าต่าง', onclick: () => host.showPhone(d.udid) })
        : el('button', { className: 'main go', textContent: 'เชื่อมต่อ', disabled: d.mode === 'old' || (droid && !d.paired), onclick: () => connect({ udid: d.udid }, d.name) }));
    if (d.paired && d.conn !== 'Network') {
      const c = el('input', { type: 'checkbox', checked: !!set.wifi?.[d.udid] });
      c.onchange = async () => {
        try {
          await call('wifi', { udid: d.udid, on: c.checked });
          set.wifi = { ...set.wifi, [d.udid]: c.checked }; host.set('wifi', set.wifi);
          toast(c.checked ? 'เปิดแล้ว ถอดสายได้เมื่ออยู่ WiFi เดียวกัน' : 'ปิดการต่อผ่าน WiFi แล้ว');
        } catch (e) { c.checked = !c.checked; toast(e.message); }
      };
      row.append(el('label', {}, c, 'ให้ต่อผ่าน WiFi ได้'));
    }
    return row;
  }));
}

const guides = {
  trust: { t: 'รอการอนุญาตบน iPhone', s: ['ปลดล็อก iPhone', 'แตะ “เชื่อถือ” แล้วใส่รหัสผ่านเครื่อง', 'กดลองอีกครั้ง'] },
  devmode: { t: 'เปิดโหมดนักพัฒนาบน iPhone', s: ['ไปที่ การตั้งค่า → ความเป็นส่วนตัวและความปลอดภัย → โหมดนักพัฒนา (อยู่ล่างสุด)', 'เปิดสวิตช์ แล้วเลือกรีสตาร์ต', 'หลังเปิดเครื่อง ปลดล็อกแล้วแตะเปิดเพื่อยืนยัน'], n: 'โหมดนี้ให้คอมพิวเตอร์ที่เชื่อถือสั่งงานเครื่องได้ ปิดกลับได้เมื่อเลิกใช้' },
  adbauth: { t: 'รอการอนุญาตบน Android', s: ['ปลดล็อกมือถือ', 'แตะอนุญาตการแก้ไขจุดบกพร่อง USB แล้วติ๊กให้อนุญาตเสมอ', 'กดลองอีกครั้ง'] },
  noadb: { t: 'ไม่พบ adb', s: ['ติดตั้ง Android platform-tools (บน Mac ใช้ brew install android-platform-tools)', 'กดลองอีกครั้ง'] },
  locked: { t: 'iPhone ล็อกอยู่', s: ['ปลดล็อก iPhone แล้วเปิดจอค้างไว้', 'กดลองอีกครั้ง'] },
};
function guide(e) {
  const g = guides[e.code] ?? { t: 'เชื่อมต่อไม่สำเร็จ', s: [] }, box = $('help'), acts = el('div', { className: 'acts' });
  box.replaceChildren(el('h2', { textContent: g.t }));
  if (!g.s.length) box.append(el('p', { textContent: e.message }));
  else box.append(el('ol', {}, ...g.s.map(s => el('li', { textContent: s }))));
  if (g.n) box.append(el('p', { textContent: g.n }));
  acts.append(el('button', { className: 'main', textContent: 'ลองอีกครั้ง', onclick: () => connect(lastReq) }));
  acts.append(el('button', { className: 'quiet', textContent: 'ปิด', onclick: () => { box.hidden = true; } }));
  box.append(acts); box.hidden = false;
  box.scrollIntoView({ block: 'nearest' });
}

async function connect(req, name) {
  if (connecting) return;
  if (name || req !== lastReq) lastName = name || req.addr || '';
  const id = req.udid || req.addr;
  if ((await host.phones())?.includes(id)) return host.showPhone(id);
  host.phone(id, lastName);
  lastReq = req; connecting = true;
  $('help').hidden = true; $('devices').hidden = true; $('busy').hidden = false; $('stage').textContent = 'กำลังเชื่อมต่อ';
  screen.reset(); screen.crop = null; screen.auto = 0; screen.turn = 0; screen.upright = false;
  live = { caps: {} }; // the first pictures may arrive before the answer
  try {
    live = await call('connect', { args: { known: Object.keys(set.seen || {}), ...req } });
    enter();
  } catch (e) {
    live = null;
    host.phone(null);
    if (e.code !== 'canceled') guide(e);
  }
  connecting = false;
  $('devices').hidden = false; $('busy').hidden = true;
  if (!live) refresh();
}

const isDroid = () => live?.os === 'android', osName = () => (isDroid() ? 'Android' : 'iOS');
const sideOf = (w, h) => (w > h ? 92 : 54) + ($('bt').hidden ? 0 : 300); // the toolbar takes two columns in a low window
function enter() {
  document.body.className = 'live';
  $('wait').hidden = screen.first;
  input.on = true; host.live(true);
  if (screen.w) host.fit(screen.w, screen.h, sideOf(screen.w, screen.h));
  showCaps();
  if (isDroid()) $('bt').hidden = true;
  else if (!live.caps.touch && btHere) {
    if (set.bt?.[phoneKey()]) btStart(true); else toast(`iOS ${live.ios} แตะผ่านสายไม่ได้ แต่ควบคุมผ่าน Bluetooth ได้`, ['ตั้งค่า', () => btOpen()], 15000);
  } else if (!live.caps.touch) toast(`iOS ${live.ios} ดูภาพและจัดการแอปได้ แต่แตะหรือพิมพ์จากคอมพิวเตอร์ไม่ได้`, null, 9000);
  setGame(false); $('screen').focus();
}
async function leave(why) {
  if (!live) return;
  await stopRec();
  setGame(false); input.release(); input.on = false; live = null;
  btStop();
  call('airplay', { on: false }).catch(() => {}); call('disconnect').catch(() => {});
  screen.reset(); screen.upright = false; $('wait').hidden = false;
  document.body.className = 'home'; host.live(false); host.fit(); host.phone(null);
  shownDevices = ''; refresh();
  if (why) toast(why, null, 8000);
}

// ---- picture and input ----

const screen = new Screen($('screen'), {
  needKey: () => {
    if (!screen.upright) return send({ op: 'keyframe' });
    call('airplay', { on: false }).catch(() => {}); // it has no other key frame to go on from
    toast('ภาพ AirPlay สะดุด กลับมาใช้ภาพผ่านสายแล้ว กดปุ่ม AirPlay เพื่อเริ่มใหม่', null, 9000);
  },
  onSize: (w, h) => {
    input.release();
    if (document.body.className === 'live') host.fit(w, h, sideOf(w, h));
    if (rec) stopRec().then(startRec); // one file cannot change shape
    placeKeys();
  },
  onFirst: () => { $('wait').hidden = true; },
  onError: e => leave(e === 'hevc' ? 'การ์ดจอนี้ถอดรหัสภาพ HEVC ไม่ได้ อัปเดตไดรเวอร์การ์ดจอแล้วลองใหม่' : 'ถอดรหัสภาพไม่ได้: ' + e),
});
const input = new Input($('screen'), screen, send, {
  mac, can, unsupported, repeats: isDroid, alt: () => (isDroid() ? 'back' : 'home'), pointer: () => bt.on && !live?.caps.touch,
  button: name => call('button', { name }).catch(e => toast(e.message)),
  paste: async () => { const t = await host.paste(); if (t) sendText(t); else toast('คลิปบอร์ดไม่มีข้อความ'); },
  shortcut: code => { const b = bar.find(x => x && x.code === code); if (!b || !live || document.querySelector('dialog[open]')) return false; use(b); return true; },
  onLock: on => toast(on ? 'ล็อกเมาส์แล้ว กด ` เพื่อปล่อย' : 'ปล่อยเมาส์แล้ว'),
});
const sendText = t => call('text', { text: t }).then(r => { if (!r.pasted) toast('คัดลอกไว้ใน iPhone แล้ว แตะช่องข้อความค้างไว้แล้วเลือกวาง'); }).catch(e => toast(e.message));
let saidAt = 0;
function unsupported(what) { if (Date.now() - saidAt > 3000) { saidAt = Date.now(); if (btHere && live && !live.caps.touch && !bt.on && !/เกม/.test(what)) return bt.state === 'ready' ? undefined : btOpen(); toast(`Unsupported Feature: ${what} ใช้ไม่ได้บน ${osName()} ${live?.ios ?? ''}`); } }

// ---- Bluetooth: this computer as the phone's mouse and keyboard ----

const btHere = host.platform !== 'win32';
const bt = { on: false, state: 'stopped', phone: null, busy: 0 };
const phoneKey = () => lastReq?.udid || lastReq?.addr || '';
function can(k) {
  const c = live?.caps || {};
  if (k === 'multi') return !!c.touch;
  if (k === 'air') return !!live && !isDroid() && !c.live;
  return !!c[k] || (bt.on && ['touch', 'keys', 'buttons', 'clipboard'].includes(k));
}
function showCaps() {
  for (const b of bar) if (b?.need) $('b-' + b.id).classList.toggle('off', !can(b.need));
  $('b-back').hidden = !isDroid(); $('b-bt').hidden = isDroid(); $('b-air').hidden = isDroid() || !!live?.caps.live;
  press('bt', bt.on);
}
function typeHint() { $('typeHint').textContent = isDroid() ? 'แตะช่องข้อความบนมือถือก่อน แล้วพิมพ์ที่นี่ได้ทุกภาษา' : live?.caps.clipboard ? 'แตะช่องข้อความบน iPhone ก่อน แล้วพิมพ์ที่นี่ได้ทุกภาษา' : 'แตะช่องข้อความบน iPhone ก่อน ผ่าน Bluetooth ส่งได้เฉพาะภาษาอังกฤษ และแป้นพิมพ์บน iPhone ต้องเป็น English (US)'; }
async function btStart(polite) {
  bt.on = false;
  if (!await host.bluetooth(true, polite)) return toast('Bluetooth กำลังควบคุมเครื่องในอีกหน้าต่าง', ['ย้ายมาที่นี่', () => btOpen()], 9000);
  return call('bt', { on: true, name: set.bt?.[phoneKey()]?.phone || '' }).catch(e => { btShow(false); host.bluetooth(false); toast(e.message, null, 8000); });
}
function btStop() {
  bt.busy++; input.pick = null; btShow(false);
  if (bt.state !== 'stopped') { call('bt', { on: false }).catch(() => {}); host.bluetooth(false); }
  bt.on = false; bt.state = 'stopped'; showCaps();
}
// The panel stands beside the picture: during calibration the whole picture has to be clickable.
function btShow(on) {
  if ($('bt').hidden === !on) return;
  $('bt').hidden = !on;
  if (screen.w && document.body.className === 'live') host.fit(screen.w, screen.h, sideOf(screen.w, screen.h));
}
function btOpen() {
  if (!live || live.caps.touch) return toast('เครื่องนี้แตะผ่านสายได้อยู่แล้ว ไม่ต้องใช้ Bluetooth');
  btShow(true);
  if (bt.state === 'ready' && !bt.on) return; // in the middle of a test
  btDraw();
  if (bt.state === 'stopped') btStart();
}
async function btEvent(d) {
  if (!live) return;
  bt.state = d.state; bt.why = d.why; bt.phone = d.phone || null;
  const p = set.bt?.[phoneKey()];
  if (d.state !== 'ready') {
    if (bt.on) toast('Bluetooth หลุด กำลังรอ iPhone ต่อกลับ');
    bt.on = false; bt.busy++; input.pick = null; showCaps();
    if (['denied', 'off', 'error'].includes(d.state) && live) btShow(true);
    return btDraw();
  }
  if (p?.phone === d.phone) { // this phone passed the pointer test before
    try { await call('btmode', { curve: p.curve }); bt.on = true; showCaps(); btShow(false); toast('ควบคุมผ่าน Bluetooth พร้อมแล้ว'); } catch (e) { toast(e.message); }
    return;
  }
  btShow(true); btCheck(null);
}
function btPanel(title, body, ...acts) {
  $('toast').classList.remove('on'); // it would lie over the title
  $('bt').replaceChildren(el('h2', { textContent: title }), ...[].concat(body).map(b => (typeof b === 'string' ? el('p', { textContent: b }) : b)),
    el('div', { className: 'acts' }, ...acts.map(([t, f, c = 'quiet']) => el('button', { textContent: t, className: c, onclick: f }))));
}
const hide = ['ซ่อน', () => { btShow(false); $('screen').focus(); }], off = ['ปิด Bluetooth', () => btStop()];
function btDraw() {
  if ($('bt').hidden) return;
  if (bt.on) return btPanel('ควบคุมผ่าน Bluetooth อยู่', 'คลิกคือแตะ ลากคือปัด หมุนล้อคือเลื่อน และพิมพ์จากคีย์บอร์ดได้เลย', ['ปรับจุดชี้ใหม่', () => btCheck(set.bt?.[phoneKey()]?.curve ?? null)], off, [...hide, 'main']);
  const why = {
    denied: ['อนุญาต Bluetooth ให้ Krajok', 'ไปที่ การตั้งค่าระบบ → ความเป็นส่วนตัวและความปลอดภัย → Bluetooth แล้วเปิดสวิตช์ Krajok จากนั้นกดลองอีกครั้ง'],
    off: ['Bluetooth ของ Mac ปิดอยู่', 'เปิด Bluetooth บน Mac แล้วจะทำต่อให้เอง'], error: ['ใช้ Bluetooth ไม่ได้', bt.why || ''],
  }[bt.state];
  if (why) return btPanel(why[0], why[1], ['ลองอีกครั้ง', () => btStart(), 'main'], off);
  btPanel('จับคู่ iPhone ด้วย Bluetooth', [el('ol', {}, ...[
    'ถ้า Mac ถามเรื่อง Bluetooth ให้กดอนุญาต',
    'บน iPhone เปิด การตั้งค่า → การช่วยการเข้าถึง → สัมผัส → AssistiveTouch แล้วเปิดสวิตช์',
    'ในหน้าเดียวกัน แตะ อุปกรณ์ → อุปกรณ์บลูทูธ แล้วเลือก “Krajok” หรือชื่อ Mac เครื่องนี้',
    'ยืนยันการจับคู่ทั้งบน iPhone และ Mac',
  ].map(t => el('li', { textContent: t }))), bt.state === 'waiting' ? 'กำลังรอ iPhone…' : 'กำลังเปิด Bluetooth…'], off, hide);
}
// Shows the pointer in the middle and asks: only the person can see whether this is the right phone and place.
async function btCheck(curve) {
  const run = ++bt.busy, now = () => run === bt.busy;
  bt.on = false; showCaps();
  btPanel('กำลังทดสอบจุดชี้', 'รอสักครู่');
  try { await call('btmode', { curve }); await call('bttest', { n: 3 }); } catch (e) { if (now()) btFail(e); return; }
  if (!now()) return;
  btPanel('วงกลมจุดชี้อยู่กลางจอ iPhone ไหม', 'ดูที่ตัวเครื่องหรือบนภาพก็ได้ จุดชี้เป็นวงกลมเล็กที่ขยับเบา ๆ ไม่ใช่ปุ่มเมนูลอยของ AssistiveTouch',
    ['อยู่กลางจอ', async () => {
      if (!now()) return;
      set.bt = { ...set.bt, [phoneKey()]: { phone: bt.phone, curve } }; host.set('bt', set.bt);
      bt.on = true; showCaps(); btDraw();
    }, 'main'],
    ['ไม่อยู่กลางจอ', () => now() && btTune()], off);
}
async function btTune() {
  const run = ++bt.busy, now = () => run === bt.busy, p = [];
  try {
    for (let n = 0; n < 3; n++) {
      btPanel(`ปรับเทียบ ${n + 1} จาก 3`, 'จุดชี้กำลังขยับ รอสักครู่ ยังไม่ต้องคลิก');
      await call('bttest', { n });
      if (!now()) return;
      btPanel(`ปรับเทียบ ${n + 1} จาก 3`, 'คลิกบนภาพให้ตรงกลางวงกลมจุดชี้ ถ้าไม่เห็นในภาพ ให้ดูบน iPhone แล้วคลิกตำแหน่งเดียวกัน', off);
      p.push(await new Promise(r => { input.pick = r; }));
      if (!now()) return;
    }
    const curve = await call('btmeasure', { p, aspect: screen.rot % 180 ? screen.h / screen.w : screen.w / screen.h });
    if (now()) btCheck(curve);
  } catch (e) { if (now()) btFail(e); }
}
function btFail(e) { btPanel('ทดสอบจุดชี้ไม่สำเร็จ', [e.message, 'ตรวจว่าเปิด AssistiveTouch อยู่ และ iPhone ไม่ได้ล็อก'], ['ปรับเทียบใหม่', () => btTune(), 'main'], ['ทดสอบใหม่', () => btCheck(null)], off); }

// ---- screenshot and recording ----

let rec = null;
async function shot() {
  if (!screen.first) return;
  const b = await new Promise(r => $('screen').toBlob(r, 'image/png'));
  const f = await host.png(await b.arrayBuffer());
  toast('บันทึกภาพแล้ว', ['เปิดโฟลเดอร์', () => host.reveal(f)]);
}
async function startRec() {
  if (rec || !screen.first) return;
  const type = ['video/mp4;codecs=avc1.640033', 'video/mp4;codecs=avc1.42E033', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
  const r = rec = { chain: Promise.resolve(), stream: $('screen').captureStream(60) };
  try {
    r.id = await host.recOpen(type.startsWith('video/mp4') ? 'mp4' : 'webm');
    r.mr = new MediaRecorder(r.stream, { mimeType: type, videoBitsPerSecond: 14e6 });
    r.mr.ondataavailable = e => { if (e.data.size) r.chain = r.chain.then(async () => host.recData(r.id, await e.data.arrayBuffer())).catch(x => toast('เขียนไฟล์วิดีโอไม่ได้: ' + x.message)); };
    r.mr.start(1000); screen.repaint();
    r.t0 = Date.now(); press('rec', true);
  } catch (e) { rec = null; if (r.id) host.recClose(r.id); toast('อัดหน้าจอไม่ได้: ' + e.message); }
}
async function stopRec() {
  const r = rec;
  if (!r?.mr) return;
  rec = null; press('rec', false);
  await new Promise(ok => { r.mr.onstop = ok; r.mr.stop(); });
  await r.chain;
  r.stream.getTracks().forEach(t => t.stop());
  const f = await host.recClose(r.id);
  toast('บันทึกวิดีโอแล้ว', ['เปิดโฟลเดอร์', () => host.reveal(f)]);
}

// ---- toolbar ----

const I = {
  more: '<rect x="2.5" y="6" width="11" height="11" rx="2"/><path d="M7 3.500A1.500 1.500 0 0 1 8.500 2.500h7A2 2 0 0 1 17.500 4.500v7a1.500 1.500 0 0 1-1 1.500M8 9v5M5.500 11.500h5"/>',
  back: '<path d="M12.500 4 6.500 10l6 6"/>',
  bt: '<path d="m5 6 10 8-5 4V2l5 4L5 14"/>',
  list: '<rect x="3" y="3" width="5.5" height="5.5" rx="1.4"/><rect x="11.5" y="3" width="5.5" height="5.5" rx="1.4"/><rect x="3" y="11.5" width="5.5" height="5.5" rx="1.4"/><path d="M14.200 11.500v5.500M11.500 14.200H17"/>',
  home: '<circle cx="10" cy="10" r="7.5"/><rect x="7.3" y="7.3" width="5.4" height="5.4" rx="1.2"/>', apps: '<rect x="2.5" y="5" width="8" height="12" rx="1.8"/><path d="M13 4.5h2.7A1.8 1.8 0 0 1 17.5 6.300v8.400a1.8 1.8 0 0 1-1.8 1.800H13"/>',
  lock: '<path d="M10 2.500v7M6 5a6.7 6.7 0 1 0 8 0"/>', up: '<path d="M3 8v4h2.500L9.5 15.500v-11L5.5 8zM15 7.500v5M12.5 10h5"/>', down: '<path d="M3 8v4h2.500L9.5 15.500v-11L5.5 8zM12.5 10h5"/>',
  turn: '<rect x="3" y="8" width="8" height="9.5" rx="1.5"/><path d="M9 3h4a4 4 0 0 1 4 4v3M14.8 8 17 10.3 19.2 8"/>', type: '<rect x="1.8" y="4.5" width="16.4" height="11" rx="2"/><path d="M5 8h.01M8.3 8h.01M11.7 8h.01M15 8h.01M6 12h8"/>',
  shot: '<path d="M2.5 7.500A1.5 1.5 0 0 1 4 6h2l1.5-2h5L14 6h2a1.5 1.5 0 0 1 1.5 1.500v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.500z"/><circle cx="10" cy="10.8" r="2.8"/>',
  rec: '<circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="3" fill="currentColor"/>', game: '<path d="M6 6h8a4.5 4.5 0 0 1 4.4 5.300l-.4 2.200a2 2 0 0 1-3.5.9L13 12.500H7l-1.5 1.900a2 2 0 0 1-3.5-.9l-.4-2.200A4.5 4.5 0 0 1 6 6zM6.5 8v3M5 9.500h3M13.5 9.500h.01"/>',
  edit: '<path d="m4 16 .8-3.500L13 4.300a1.6 1.6 0 0 1 2.3 0l.4.4a1.6 1.6 0 0 1 0 2.300L7.5 15.200z"/>', air: '<path d="M5 14.500H4A1.5 1.5 0 0 1 2.5 13V5.500A1.5 1.5 0 0 1 4 4h12a1.5 1.5 0 0 1 1.5 1.500V13a1.5 1.5 0 0 1-1.5 1.500h-1M10 11.500l4 5H6z"/>',
  full: '<path d="M3 7.500V3h4.500M12.5 3H17v4.500M17 12.500V17h-4.500M7.5 17H3v-4.5"/>', out: '<path d="M12 6V4.500A1.5 1.5 0 0 0 10.5 3h-6A1.5 1.5 0 0 0 3 4.500v11A1.5 1.5 0 0 0 4.5 17h6a1.5 1.5 0 0 0 1.5-1.500V14M8 10h9.500M15 7.500l2.5 2.5-2.5 2.5"/>',
};
const btn = name => () => call('button', { name }).catch(e => toast(e.message));
const bar = [
  ['back', 'ย้อนกลับ', btn('back'), 'KeyB', 'back'], ['home', 'หน้าโฮม', btn('home'), 'KeyH', 'buttons'], ['apps', 'สลับแอป', btn('switcher'), 'KeyA', 'buttons'], ['lock', 'ล็อกหรือปลุกหน้าจอ', btn('lock'), 'KeyL', 'buttons'],
  ['up', 'เพิ่มเสียง', btn('volumeUp'), null, 'buttons'], ['down', 'ลดเสียง', btn('volumeDown'), null, 'buttons'], ['turn', 'หมุนภาพ', () => { input.release(); screen.turn = (screen.turn + 90) % 360; screen.repaint(); }, 'KeyO'], 0,
  ['list', 'แอปในเครื่อง', () => appList(), 'KeyP'], ['type', 'พิมพ์ข้อความ', () => typeHint() || ask('typing', () => { const t = $('typeText').value; $('typeText').value = ''; if (t) sendText(t); }), 'KeyT', 'clipboard'],
  ['shot', 'จับภาพหน้าจอ', () => shot(), 'KeyS'], ['rec', 'อัดหน้าจอ', () => (rec ? stopRec() : startRec()), 'KeyR'], 0,
  ['game', 'โหมดเกม: ใช้คีย์บอร์ดแทนปุ่มบนจอ', () => setGame(!input.game), 'KeyG', 'multi'], ['edit', 'วางปุ่มเกม', () => edit(!input.editing), 'KeyE', 'multi'],
  ['bt', 'ควบคุมผ่าน Bluetooth', () => btOpen(), 'KeyU'], ['air', 'ภาพ 60 FPS ผ่าน AirPlay', () => airplay(), null, 'air'], 0,
  ['more', 'เปิดอีกเครื่องในหน้าต่างใหม่', () => host.newWindow(), 'KeyN'], ['full', 'เต็มจอ', () => host.fullscreen(), 'KeyF'], ['out', 'ตัดการเชื่อมต่อ', () => leave(), 'KeyD'],
].map(b => b && ({ id: b[0], label: b[1], run: b[2], code: b[3], need: b[4] }));
function use(b) { if (b.need && !can(b.need)) unsupported(b.label); else b.run(); }
for (const b of bar) {
  if (!b) { $('bar').append(el('hr')); continue; }
  const key = b.code ? ` (${mac ? '⌘⇧' : 'Ctrl+Shift+'}${b.code.slice(3)})` : '';
  const x = el('button', { id: 'b-' + b.id, title: b.label + key, onclick: () => { use(b); if (!document.querySelector('dialog[open]')) $('screen').focus(); } });
  x.setAttribute('aria-label', b.label);
  x.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true">${I[b.id]}</svg>`;
  if (b.id === 'rec') x.className = 'rec';
  $('bar').append(x);
}
$('bar').append(el('div', { id: 'fps' }));
function press(id, on) { $('b-' + id)?.setAttribute('aria-pressed', String(on)); }
setInterval(() => {
  const n = screen.shown; screen.shown = 0;
  if (!live) return;
  const s = rec?.t0 ? Math.floor((Date.now() - rec.t0) / 1000) : -1;
  $('fps').replaceChildren(el('b', { textContent: n }), 'FPS', ...(s >= 0 ? [el('div', { textContent: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` })] : []));
}, 1000);

async function airplay() {
  const isOn = $('b-air').getAttribute('aria-pressed') === 'true';
  try { await call('airplay', { on: !isOn, name: number > 1 ? `Krajok ${number}` : 'Krajok', on2: number > 1, text: set.uxplay || '' }); } catch (e) {
    if (e.code !== 'nouxplay') return toast(e.message, null, 9000);
    toast(e.message, ['เลือกไฟล์', async () => {
      const f = await host.pick('โปรแกรม uxplay');
      if (f) { host.set('uxplay', set.uxplay = f); airplay(); }
    }], 15000);
  }
}

// ---- game controls ----

let layout = [], sel = null;
const nameOf = c => ({ Space: 'Space', Mouse0: 'คลิกซ้าย', Mouse1: 'คลิกกลาง', Mouse2: 'คลิกขวา', ShiftLeft: 'Shift', ControlLeft: 'Ctrl', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[c] ?? c?.replace(/^Key|^Digit/, '') ?? 'กดคีย์');
function setGame(on) {
  if (on && !layout.length) { edit(true); return; }
  input.setGame(on ? layout : null); press('game', on); placeKeys();
  if (on && layout.some(c => c.type === 'look')) toast('กด ` เพื่อล็อกเมาส์และหันกล้อง', null, 6000);
}
function edit(on) {
  if (on) input.release();
  input.editing = on; sel = null;
  $('editor').hidden = !on; document.body.classList.toggle('editing', on); press('edit', on);
  if (!on) { host.set('layout', layout.map(({ on: _, ...c }) => c)); if (layout.length) setGame(true); else setGame(false); }
  placeKeys();
}
function placeKeys() {
  const m = $('keymap'), show = input?.game || input?.editing;
  m.hidden = !show;
  if (!show) return;
  const c = $('screen'), w = c.clientWidth, h = c.clientHeight;
  Object.assign(m.style, { left: c.offsetLeft + 'px', top: c.offsetTop + 'px', width: w + 'px', height: h + 'px' });
  m.replaceChildren(...layout.map(k => {
    const d = k.type === 'tap' ? 40 : k.r * 2 * w;
    const e = el('div', { className: `ctl ${k.type}${k === sel ? ' sel' : ''}`, textContent: k.type === 'stick' ? k.keys.map(nameOf).join(' ') : k.type === 'look' ? 'เมาส์' : nameOf(k.key) });
    Object.assign(e.style, { left: k.x * w + 'px', top: k.y * h + 'px', width: d + 'px', height: d + 'px' });
    e.onpointerdown = p => {
      if (!input.editing) return;
      p.preventDefault(); sel = k; if (k.type === 'stick') k.next = 0;
      hint(); placeKeys();
      const mv = q => { const r = c.getBoundingClientRect(); k.x = Math.min(1, Math.max(0, (q.clientX - r.left) / r.width)); k.y = Math.min(1, Math.max(0, (q.clientY - r.top) / r.height)); placeKeys(); };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    };
    e.onwheel = q => { if (k.type !== 'tap') { k.r = Math.min(.45, Math.max(.05, k.r - Math.sign(q.deltaY) * .01)); placeKeys(); } };
    return e;
  }));
}
function hint() {
  $('editHint').textContent = !sel ? 'ลากเพื่อย้าย หมุนล้อเมาส์เพื่อปรับขนาด คลิกแล้วกดคีย์ที่ต้องการ'
    : sel.type === 'look' ? 'ลากไปวางตรงพื้นที่หันกล้องของเกม กด Delete เพื่อลบ'
      : sel.type === 'stick' ? `กดคีย์สำหรับ${['ขึ้น', 'ซ้าย', 'ลง', 'ขวา'][sel.next ?? 0]} หรือกด Delete เพื่อลบ` : 'กดคีย์หรือคลิกขวาเพื่อผูก กด Delete เพื่อลบ';
}
$('editor').addEventListener('click', e => {
  const t = e.target.dataset.add;
  if (!t) return;
  sel = { tap: { type: 'tap', x: .8, y: .7, key: null }, stick: { type: 'stick', x: .2, y: .72, r: .12, keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'], next: 0 }, look: { type: 'look', x: .65, y: .45, r: .2, speed: 1 } }[t];
  layout.push(sel); e.target.blur(); hint(); placeKeys();
});
$('editDone').onclick = () => edit(false);
window.addEventListener('keydown', e => {
  if (!input.editing) return;
  if (e.code === 'Escape') return edit(false);
  if (!sel || e.repeat || e.code === 'Backquote') return;
  e.preventDefault(); e.stopPropagation();
  if (e.code === 'Delete' || e.code === 'Backspace') { layout.splice(layout.indexOf(sel), 1); sel = null; } else if (sel.type === 'tap') sel.key = e.code;
  else if (sel.type === 'stick') { sel.next ??= 0; sel.keys[sel.next] = e.code; sel.next = (sel.next + 1) % 4; }
  hint(); placeKeys();
}, true);
window.addEventListener('pointerdown', e => { if (input.editing && sel?.type === 'tap' && e.button) { sel.key = 'Mouse' + e.button; placeKeys(); } }, true);
new ResizeObserver(() => placeKeys()).observe($('stageBox'));

// ---- dialogs ----

let toastT;
function toast(t, act, ms = 4500) {
  $('toast').replaceChildren(el('span', { textContent: t }), ...(act ? [el('button', { textContent: act[0], onclick: act[1] })] : []));
  $('toast').classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('on'), ms);
}
function ask(id, ok) {
  const d = $(id); input.release();
  d.returnValue = ''; d.onclose = () => { if (d.returnValue === 'ok') ok(); if (live) $('screen').focus(); };
  d.showModal();
}
$('cancel').onclick = () => call('disconnect').catch(() => {});
$('byAddress').onclick = () => { $('addr').value = set.addr || ''; ask('address', () => { const a = $('addr').value.trim(); if (!a) return; set.addr = a; host.set('addr', a); connect({ addr: a }); }); };
for (const id of ['address']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $(id).close('ok'); } });
$('openSettings').onclick = () => {
  $('sPinned').checked = !!set.pinned; $('sUx').value = set.uxplay || '';
  $('settings').onclose = () => {
    const v = { pinned: $('sPinned').checked, uxplay: $('sUx').value.trim() };
    for (const k in v) if (set[k] !== v[k]) host.set(k, set[k] = v[k]);
  };
  $('settings').showModal();
};
// ---- apps ----

let appsAll = [];
async function appList() {
  $('appsTitle').textContent = isDroid() ? 'แอปใน Android' : 'แอปใน iPhone'; $('appInstall').textContent = isDroid() ? 'ติดตั้งไฟล์ .apk' : 'ติดตั้งไฟล์ .ipa';
  $('appFind').value = ''; $('appRows').replaceChildren(el('p', { textContent: 'กำลังอ่านรายการแอป' }));
  if (!$('apps').open) { input.release(); $('apps').onclose = () => $('screen').focus(); $('apps').showModal(); }
  try { appsAll = await call('apps'); drawApps(); } catch (e) { $('appRows').replaceChildren(el('p', { textContent: e.message })); }
}
function drawApps() {
  const q = $('appFind').value.trim().toLowerCase(), rows = appsAll.filter(a => (a.name + ' ' + a.id).toLowerCase().includes(q));
  $('appRows').replaceChildren(...(rows.length ? rows.map(a => {
    const row = el('div', { className: 'app' }), act = (label, name, cls = '') => el('button', { type: 'button', textContent: label, className: cls, onclick: async e => {
      if (name === 'uninstall' && !e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = 'ลบแอปและข้อมูล?'; return; }
      row.querySelectorAll('button').forEach(b => { b.disabled = true; });
      try { await call('app', { name, text: a.id }); if (name === 'launch') $('apps').close(); else setTimeout(appList, 600); } catch (x) { toast(x.message); drawApps(); }
    } });
    row.append(el('span', {}, el('b', { textContent: a.name }), el('small', { textContent: `${a.version} ${a.id}` })));
    if (live?.caps.launch) row.append(act('เปิด', 'launch'), ...(a.running ? [act('ปิดแอป', 'stop', 'quiet')] : []));
    if (!a.system) row.append(act('ลบ', 'uninstall', 'quiet'));
    return row;
  }) : [el('p', { textContent: 'ไม่พบแอป' })]));
}
$('appFind').oninput = drawApps;
$('appInstall').onclick = async () => {
  const f = await host.pick(isDroid() ? 'ไฟล์แอป Android' : 'ไฟล์แอปที่เซ็นแล้ว', [isDroid() ? 'apk' : 'ipa']);
  if (!f) return;
  toast('กำลังติดตั้ง', null, 120000);
  try { await call('app', { name: 'install', text: f }); toast('ติดตั้งแล้ว'); appList(); } catch (e) { toast('ติดตั้งไม่สำเร็จ: ' + e.message, null, 9000); }
};
host.onCoreRestart(open);
host.onPhones(p => { elsewhere = p; if (!live) refresh(); });
host.onSettings(s => { set = s; layout = s.layout || []; }); // changed in another window
host.onBluetoothTaken(() => { if (bt.state === 'stopped') return; btStop(); if (live) toast('Bluetooth ย้ายไปควบคุมเครื่องในอีกหน้าต่างแล้ว', ['เอากลับมา', () => btOpen()], 9000); });
const number = await host.number();
elsewhere = await host.phones();
$('newWindow').onclick = () => host.newWindow();
set = { ...await host.settings() };
layout = set.layout || [];
open();
globalThis.krajok = { screen, input, call, get live() { return live; } }; // for the tests
