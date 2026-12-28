import { Screen } from './video.js';
import { Native } from './native.js';
import { Input } from './input.js';
import { Sound } from './audio.js';
import { Pads } from './pad.js';
import { pointerOf, stateOf, PROVIDERS } from './pointer.js';
import { BACKS, MODES as FRAME_MODES, EXPORTS, layoutOf, layoutCustom, roomOf, dress, drawFrame, drawCut, Composer, backCss, fits, loadFrame, openFrame, choiceOf } from './frame.js';
import { matchProfile, profileById, compatible, finishName, railOf } from './devices.js';
import { setLang } from './lang.js';
import { $, el, host, mac, root, toast, placeToast, ctx } from './base.js';
import { picker } from './picker.js';
import './update.js';
import { pathsSay } from './paths.js';
import { aiSays, aiLost } from './ai.js';
import { appList } from './apps.js';
import { sendFile, sentSays, draggedOut } from './drop.js';
import { lead, relay, groupAgain } from './group.js';
import { shellOpen } from './shell.js';
import { filesOpen, gotSays, save as saveFiles } from './files.js';
import { paneToggle, paneSays, paneHeight } from './termpane.js';
import { startNotes, stopNotes, notifyOn, readNotes } from './notes.js';
import { appStart, appPicture, appAsked, appState } from './appwin.js';
import { strip } from './launcher.js';
import { drawPhone } from './shelf.js';
import { waysStart, waysStop, askWays, waysRows, ready, rest, works, mayFall, badge, moveSays, moved, card as moveCard, cardGone, autoSwitch, preferred, canMove, otherWay, wayName } from './ways.js';
import { iosOpen, heard, stop as airStop } from './receiver.js';
import { powerWanted, powerStart, powerAgain, powerGame, powerPeers, powerSays, toggleDark, wake } from './power.js';
setLang(await window.host.lang()); // before anything else is shown

let openedApp = false, lastName = '', set = {}, launch = {}, ws, seq = 0, live = null, connecting = false, devTimer, lastReq = null;
const calls = new Map();
// what the parts in other files read and call, always as they are now
for (const [k, get] of Object.entries({ live: () => live, name: () => lastName, lead: () => lead, set: () => set, connecting: () => connecting, call: () => call, send: () => send, put: () => put, isDroid: () => isDroid,
  can: () => can, uhid: () => uhid, phoneKey: () => phoneKey, connect: () => connect, press: () => press, openSettings: () => openSettings, screen: () => screen, native: () => native, input: () => input, restream: () => restream, refit: () => refit, switching: () => () => !!switching, ready: () => () => ws?.readyState === 1, recording: () => () => !!rec, moveTo: () => moveTo, pairOpen: () => pairOpen, number: () => number })) Object.defineProperty(ctx, k, { get });

// ---- the core ----

function send(m) { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); }
function call(op, m = {}) {
  return new Promise((ok, no) => {
    if (ws?.readyState !== 1) return no(new Error('ส่วนเชื่อมต่อกำลังเริ่มทำงาน ลองอีกครั้ง'));
    const id = ++seq; calls.set(id, { ok, no }); send({ ...m, op, id });
  });
}
// A window out of sight (minimized, or its desktop elsewhere) decodes no picture: with several phones and apps open, the computer
// works only for those that are seen. Seen again, it starts from a key frame. Not while recording, nor for AirPlay or still pictures.
let unseen = false;
const resting = () => unseen && !rec && !screen.upright && screen.codec !== 3 && !!live?.caps.stream;
host.onSeen(seen => { unseen = !seen; if (seen && live && screen.waitKey) send({ op: 'keyframe' }); });

async function open() {
  let e;
  try { e = await host.endpoint(); } catch (x) { toast('เริ่มส่วนเชื่อมต่อไม่ได้: ' + x.message); return; }
  const s = ws = new WebSocket(`ws://127.0.0.1:${e.port}/ws?token=${e.token}`);
  s.binaryType = 'arraybuffer';
  s.onopen = () => {
    host.ready(); native.use(set.native, true);
    if (launch.app && !openedApp && !launch.app.udid) { openedApp = true; toOpen = launch.app; } // on which phone, the list will tell
    if (launch.app && !openedApp) { openedApp = true; return connect({ udid: launch.app.udid, app: launch.app.pkg, appName: launch.app.name }, launch.app.name); } // App Mode
    if (!live) refresh();
  };
  s.onclose = () => {
    if (ws !== s) return;
    for (const c of calls.values()) c.no(new Error('ส่วนเชื่อมต่อหยุดทำงาน'));
    calls.clear();
    if (live) leave('ส่วนเชื่อมต่อหยุดทำงาน', true);
  };
  s.onmessage = m => {
    if (typeof m.data !== 'string') {
      const b = new Uint8Array(m.data);
      if (!live) return;
      const ts = (b[2] << 24 | b[3] << 16 | b[4] << 8 | b[5]) >>> 0, data = b.subarray(6);
      if (b[0] === 5) { if (live.stream?.audio) sound.push(ts, data); } else if (b[0] === 6) sound.pcm(ts, data); else if (resting()) screen.waitKey = true; else if (!data.length) native.head(b[0], ts); else screen.push(b[0], b[1] === 1, ts, data);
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
  rotation: r => { screen.auto = r; input.release(); screen.repaint(); reshape(); },
  warn: t => toast(t),
  adbhung: on => { if (on === hung) return; hung = on; if (on && !live && !connecting) guide({ code: 'adbhung' }); else if (!on && $('help').dataset.code === 'adbhung') $('help').hidden = true; },
  bt: d => btEvent(d),
  input: d => takeInput(d),
  lost: t => { if (!live) return; if (moving) { moving.lost = t; return; } if (canMove() && !switching) failover(t); else leave(t, true); },
  handoff: d => moveStep(d),
  receiver: d => airEvent(d),
  net: d => netEvent(d),
  app: d => appState(d),
  clip: t => { if (set.clip && t && t !== lastClip) { lastClip = t; host.copy(t); } },
  audio: a => { if (!a.on && live) { live.stream = { ...live.stream, audio: false }; sound.close(); showCaps(); toast(a.why, null, 9000); } },
  pair: d => pairEvent(d),
  log: t => console.info(t),
  sent: d => sentSays(d),
  got: d => gotSays(d),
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
    let list = null;
    try { near = ['aoa', 'adb'].includes(connMode()) ? [] : await call('nearby'); } catch { near = []; }
    try { list = await call('devices', { text: connMode() }); devices(list); if (toOpen) openOn(list); } catch (e) { devices(null, e); }
    if (again) tryAgain(list || []);
  }
  clearTimeout(devTimer);
  devTimer = setTimeout(refresh, 2500);
}
/** --start-app without -s, for an app that was not opened before: on the phone that is here, or on the one that is then chosen. */
let toOpen = null;
function openOn(list) {
  const all = list.filter(d => d.os === 'android' && d.paired && d.conn !== 'AOA');
  if (all.length === 1) return connect({ udid: all[0].udid }, all[0].name);
  const say = all.length ? `มี Android หลายเครื่อง กดเชื่อมต่อเครื่องที่จะเปิด ${toOpen.name}` : `เสียบหรือเชื่อมต่อ Android เพื่อเปิด ${toOpen.name}`;
  if (toOpen.said !== say) { toOpen.said = say; toast(say, null, 12000); }
}
let shownDevices = '', elsewhere = [], near = [];
let listed = new Map(); // udid -> what the core said about it: an iPhone's ProductType, an Android's maker and model
const connMode = () => (['adb', 'wireless', 'aoa'].includes(set.conn) ? set.conn : 'auto');
function devices(list, err) {
  if (list) { listed = new Map(list.map(d => [d.udid, d])); learnSerials(list); }
  const key = JSON.stringify([list, err?.code, elsewhere, near, set.droids]);
  if (key === shownDevices) return; // keeps focus and clicks steady
  drawDevices(list, err);
  $('devices').append(...wireless(list || []));
  shownDevices = key;
}
/** What a phone announces on the network has its serial in the name: adb-<serial>-<more>. */
const itself = (n, serial) => !!serial && n.name.startsWith(`adb-${serial}-`);
/** Where the phone of this row is on Wi-Fi, when it is here by cable too. */
const onWifi = d => (d.conn !== 'USB' || d.os !== 'android' || !d.paired ? null : (d.also || []).find(u => /:\d+$|\._tcp/.test(u)) ?? (n => n && 'adb:' + n.addr)(near.find(n => itself(n, d.serial))));
const ipOf = a => a?.replace(/^adb:/, '').replace(/:\d+$/, '');
/** A remembered phone that is in the list already, at another address: by its serial. One saved without a serial goes by its
 *  name, and only against a phone that is on Wi-Fi itself: two phones of one model are not one phone. */
const sameAs = (d, list) => list.some(l => l.os === 'android' && l.paired && (d.serial && l.serial ? d.serial === l.serial : !d.serial && l.conn === 'Network' && d.name === l.name));
/** The serial of each remembered phone, once the list says it. */
function learnSerials(list) {
  let more = null;
  for (const [id, d] of Object.entries(set.droids || {})) {
    const l = !d.serial && list.find(l => l.serial && [l.udid, l.addr, ...(l.also || [])].some(a => a && a.replace(/^adb:/, '') === d.addr));
    if (l) (more ??= { ...set.droids })[id] = { ...d, serial: l.serial };
  }
  if (more) host.set('droids', set.droids = more);
}
/** Android phones on the network: those that were connected before, and those that announce themselves. */
function wireless(list) {
  if (['adb', 'aoa'].includes(connMode())) return [];
  const here = new Set(list.flatMap(d => [d.udid, d.addr, ...(d.also || [])].filter(Boolean).map(ipOf))), rows = [], known = Object.entries(set.droids || {}).filter(([, d]) => !here.has(ipOf(d.addr)) && !sameAs(d, list));
  const row = (name, text, addr, lit, ...more) => el('div', { className: 'dev' + (lit ? '' : ' away') }, el('div', { className: 'stand' }, drawPhone({ platform: 'android', name }, lit)), el('div', { className: 'who' }, el('b', { textContent: name }), el('small', { textContent: text, title: addr })),
    elsewhere.includes('adb:' + addr) ? el('button', { className: 'go', textContent: 'ไปที่หน้าต่าง', onclick: () => host.showPhone('adb:' + addr) })
      : el('button', { className: 'go', textContent: 'เชื่อมต่อ', onclick: () => connect({ udid: 'adb:' + addr, wireless: true }, name) }), ...more);
  for (const [id, d] of known) {
    const seen = near.find(n => itself(n, d.serial)) ?? near.find(n => ipOf(n.addr) === ipOf(d.addr) && !/^adb-.+-/.test(d.serial ? n.name : '')), addr = seen?.addr ?? d.addr; // the port changes when the phone restarts
    rows.push(row(d.name, 'Android · WiFi · เคยต่อไว้', addr, !!seen, el('button', { className: 'quiet forget', textContent: 'ลืมเครื่องนี้', onclick: () => {
      const { [id]: _, ...rest } = set.droids; host.set('droids', set.droids = rest); call('forget', { udid: 'adb:' + addr }).catch(() => {}); refresh();
    } })));
  }
  for (const n of near) if (!known.some(([, d]) => ipOf(d.addr) === ipOf(n.addr) || itself(n, d.serial)) && !list.some(l => itself(n, l.serial))) rows.push(row('Android ใน WiFi', `${n.addr} · ถ้ายังไม่เคยจับคู่ กด “Android ไร้สาย” ด้านล่างก่อน`, n.addr, true));
  return rows;
}
function drawDevices(list, err) {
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
    const droid = d.os === 'android', open = [d.udid, ...(d.also || [])].find(u => elsewhere.includes(u)), how = { aoa: 'USB Companion (ทดลอง)', old: 'เวอร์ชันนี้เก่าเกินไป' }[d.mode];
    const row = el('div', { className: 'dev' + (open ? ' open' : '') }, el('div', { className: 'stand' }, drawPhone({ platform: droid ? 'android' : 'ios', model: d.model, name: d.name, maker: d.maker }, d.paired && d.mode !== 'old')),
      el('div', { className: 'who' }, el('b', { textContent: d.name, title: d.name }), el('small', { title: d.mode === 'view' ? mac ? 'ภาพสดผ่านสาย แตะผ่าน Bluetooth' : 'ดูภาพและจัดการแอป' : '', textContent: d.paired ? d.conn === 'AOA' ? `Android · สาย USB · ${how}` : `${droid ? 'Android' : 'iOS'} ${d.version} · ${d.conn === 'Network' ? 'WiFi' : d.wifi ? 'สาย USB และ WiFi' : 'สาย USB'}${how ? ' · ' + how : ''}` : droid ? 'ปลดล็อกมือถือ แล้วแตะอนุญาตการแก้ไขจุดบกพร่อง USB' : 'ยังไม่ได้จับคู่ กดเชื่อมต่อแล้วแตะ “เชื่อถือ” บน iPhone' })),
      open ? el('button', { className: 'go', textContent: 'ไปที่หน้าต่าง', onclick: () => host.showPhone(open) })
        : el('button', { className: 'main go', textContent: 'เชื่อมต่อ', disabled: d.mode === 'old' || (droid && !d.paired), onclick: () => connect(preferred() === 'wifi' && onWifi(d) ? { udid: onWifi(d), wireless: true } : { udid: d.udid }, d.name) }));
    if (!open && onWifi(d)) { // both ways are there: the other one is a click away
      const usb = preferred() === 'wifi';
      row.append(el('button', { className: 'quiet via', textContent: `เชื่อมต่อผ่าน ${usb ? 'USB' : 'WiFi'}`, onclick: () => connect(usb ? { udid: d.udid } : { udid: onWifi(d), wireless: true }, d.name) }));
    }
    if (d.paired && !['Network', 'AOA'].includes(d.conn)) {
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
    // App Mode: its favourite apps open in windows of their own, without its whole screen first
    const q = droid && d.paired && d.conn !== 'AOA' && strip(d.udid, d.serial, 4);
    if (q) row.append(q);
    return row;
  }));
}

const guides = {
  trust: { t: 'รอการอนุญาตบน iPhone', s: ['ปลดล็อก iPhone', 'แตะ “เชื่อถือ” แล้วใส่รหัสผ่านเครื่อง', 'กดลองอีกครั้ง'] },
  devmode: { t: 'เปิดโหมดนักพัฒนาบน iPhone', s: ['ไปที่ การตั้งค่า → ความเป็นส่วนตัวและความปลอดภัย → โหมดนักพัฒนา (อยู่ล่างสุด)', 'เปิดสวิตช์ แล้วเลือกรีสตาร์ต', 'หลังเปิดเครื่อง ปลดล็อกแล้วแตะเปิดเพื่อยืนยัน'], n: 'โหมดนี้ให้คอมพิวเตอร์ที่เชื่อถือสั่งงานเครื่องได้ ปิดกลับได้เมื่อเลิกใช้' },
  adbauth: { t: 'รอการอนุญาตบน Android', s: ['ปลดล็อกมือถือ', 'แตะอนุญาตการแก้ไขจุดบกพร่อง USB แล้วติ๊กให้อนุญาตเสมอ', 'กดลองอีกครั้ง'] },
  noadb: { t: 'ไม่พบ adb', s: ['ติดตั้ง Android platform-tools (บน Mac ใช้ brew install android-platform-tools)', 'กดลองอีกครั้ง'] },
  wireless: { t: 'ต่อ Android ผ่าน WiFi ไม่ได้', s: ['ตรวจว่ามือถือกับคอมพิวเตอร์อยู่ WiFi เดียวกัน', 'บนมือถือ เปิดการแก้ไขจุดบกพร่องแบบไร้สาย หรือเสียบสายแล้วติ๊ก “ให้ต่อผ่าน WiFi ได้” ใหม่ ถ้ามือถือเพิ่งรีสตาร์ต', 'ถ้ายังไม่เคยจับคู่แบบไร้สาย กด “Android ไร้สาย” แล้วจับคู่ก่อน'] },
  adbhung: { t: 'adb ไม่ตอบ', s: ['adb ที่เปิดอยู่ในเครื่องค้าง จึงยังไม่เห็น Android', 'กด “รีสตาร์ต adb” แล้วรอสักครู่'], n: 'ถ้าใช้ Android Studio อยู่ มือถือในนั้นจะหลุดชั่วครู่', adb: true },
  tss: { t: 'ขอลายเซ็นจาก Apple ไม่ได้', s: ['iOS 17 ขึ้นไปต้องขอลายเซ็นจาก gs.apple.com ทุกครั้งที่เตรียมบริการนักพัฒนา (หลัง iPhone รีสตาร์ต)', 'ถ้าใช้เครือข่ายบริษัทหรือมีไฟร์วอลล์ (เช่น Fortinet) ให้เปลี่ยนไปใช้เน็ตอื่น เช่นฮอตสปอตมือถือ หรือขอให้ฝ่าย IT อนุญาต gs.apple.com', 'กดลองอีกครั้ง'] },
  aoaadb: { t: 'adb กำลังใช้มือถือเครื่องนี้อยู่', s: ['มือถือเปิด USB Debugging และต่อกับ adb อยู่ การสลับเป็น USB Companion จะตัดการเชื่อมต่อของ adb และ Android Studio ชั่วขณะ', 'เชื่อมต่อแบบ USB Debugging ตามเดิม หรือกด “สลับเลย”'], force: true },
  aoabusy: { t: 'โปรแกรมอื่นกำลังใช้มือถืออยู่', s: ['ปิดโปรแกรมที่ใช้มือถือผ่าน USB เช่นโปรแกรมโอนไฟล์', 'กดลองอีกครั้ง หรือกด “สลับเลย” ซึ่งจะตัดการทำงานของโปรแกรมนั้น'], force: true },
  noaoa: { t: 'อุปกรณ์นี้ใช้ USB Companion ไม่ได้', s: ['ตรวจว่าเป็นมือถือ Android และสายส่งข้อมูลได้', 'ปลดล็อกมือถือ แล้วถอดสายเสียบใหม่'] },
  aoagone: { t: 'ไม่พบมือถือบนสาย USB', s: ['ถอดสายแล้วเสียบใหม่', 'กดลองอีกครั้ง'] },
  aoacompanion: { t: 'รอ Kajok Companion บนมือถือ', s: ['ติดตั้ง Kajok Companion บนมือถือ โดยสแกนรหัสด้านล่างด้วยกล้องของมือถือ', 'เปิดแอป อนุญาตอุปกรณ์เสริม USB แล้วแตะ “เริ่มแชร์หน้าจอ”', 'กดลองอีกครั้ง'], qr: true },
  aoadriver: { t: 'USB Companion บน Windows ยังไม่รองรับ', s: ['ใช้ USB Debugging แทน ไม่ต้องติดตั้งแอปบนมือถือ', 'บนมือถือ เปิดตัวเลือกสำหรับนักพัฒนา (การตั้งค่า → เกี่ยวกับโทรศัพท์ → แตะหมายเลขบิวด์ 7 ครั้ง) แล้วเปิดการแก้ไขจุดบกพร่อง USB', 'เสียบสายใหม่ แล้วแตะอนุญาตบนมือถือ'], n: 'Kajok ไม่เปลี่ยนไดรเวอร์ USB ของเครื่องให้เอง' },
  locked: { t: 'iPhone ล็อกอยู่', s: ['ปลดล็อก iPhone แล้วเปิดจอค้างไว้', 'กดลองอีกครั้ง'] },
};
function guide(e) {
  const g = guides[e.code] ?? { t: 'เชื่อมต่อไม่สำเร็จ', s: [] }, box = $('help'), acts = el('div', { className: 'acts' });
  box.replaceChildren(el('h2', { textContent: g.t }));
  if (!g.s.length) box.append(el('p', { textContent: e.message }));
  else box.append(el('ol', {}, ...g.s.map(s => el('li', { textContent: s }))));
  if (g.n) box.append(el('p', { textContent: g.n }));
  if (g.qr) { const at = el('div', { className: 'apkqr' }); box.append(at); apkQr(at).then(() => box.scrollIntoView({ block: 'nearest' })); }
  if (g.adb) acts.append(el('button', { className: 'main', textContent: 'รีสตาร์ต adb', onclick: askAdb }));
  else acts.append(el('button', { className: 'main', textContent: 'ลองอีกครั้ง', onclick: () => connect(lastReq) }));
  if (g.force) acts.append(el('button', { textContent: 'สลับเลย', onclick: () => connect({ ...lastReq, force: true }) }));
  acts.append(el('button', { className: 'quiet', textContent: 'ปิด', onclick: () => { box.hidden = true; } }));
  box.append(acts); box.hidden = false; box.dataset.code = e.code || '';
  box.scrollIntoView({ block: 'nearest' });
}

/** Counts each coming to a phone and each going: an answer that was asked for before that is not for the phone of now. */
let stay = 0;
async function connect(req, name, quiet) {
  if (connecting) return;
  if (toOpen && /^adb:/.test(req.udid)) { req = { ...req, app: toOpen.pkg, appName: toOpen.name }; name = toOpen.name; }
  toOpen = null;
  if (!quiet) { stopAgain(); noSound = false; eased = null; }
  if (name || req !== lastReq) lastName = name || req.addr || '';
  const id = (req.udid || req.addr) + (req.app ? '#' + req.app : ''); // App Mode: a window of an app is not the phone's own window
  if ((await host.phones())?.includes(id)) { stopAgain(); return quiet ? undefined : host.showPhone(id); }
  titled(id, lastName);
  lastReq = req; connecting = true;
  $('help').hidden = true; $('devices').hidden = true; $('busy').hidden = false; $('stage').textContent = 'กำลังเชื่อมต่อ';
  screen.reset(); screen.crop = null; screen.auto = 0; screen.turn = 0; screen.upright = false; shape = 0;
  const mine = ++stay;
  live = { caps: {} }; // the first pictures may arrive before the answer
  powerStart(); appStart();
  try {
    const power = powerWanted();
    const l = await call('connect', { args: { known: Object.keys(set.seen || {}), air: set.source === 'air', input: asked = inputWanted(), ...req, stream: wanted(), power } });
    if (stay !== mine) { call('disconnect').catch(() => {}); connecting = false; return; } // left meanwhile
    live = { ...l, at: Date.now(), power };
    stopAgain();
    const row = listed.get(live.udid) || listed.get(id);
    if (row) live = { ...live, model: live.model ?? row.model, maker: live.maker ?? row.maker, serial: live.serial ?? row.serial };
    if (req.appName) live.appName = req.appName;
    if (live.name) lastName = req.app ? `${req.appName || req.app} · ${live.name}` : live.name;
    const own = live.udid && live.udid + (live.app ? '#' + live.app : '');
    if (own && (own !== id || lastName !== name || phoneKey() !== live.udid)) titled(own, lastName, windowKey());
    keepDroid(name);
    enter();
  } catch (e) {
    if (stay !== mine) { connecting = false; return; }
    live = null;
    titled(null);
    if (quiet && !['trust', 'adbauth', 'devmode', 'canceled'].includes(e.code)) { /* the next try follows */ } else {
      stopAgain();
      if (e.code !== 'canceled') guide(req.wireless && !e.code ? { ...e, code: 'wireless' } : e);
    }
  }
  connecting = false;
  $('devices').hidden = false; $('busy').hidden = true;
  if (!live) refresh();
}
/** On Wi-Fi: found again without a cable. */
function keepDroid(name) {
  if (/^adb:.*:\d+$/.test(live.udid)) {
    const old = Object.entries(set.droids || {}).filter(([k, d]) => k !== live.udid && ipOf(d.addr) !== ipOf(live.udid) && !(live.serial && d.serial === live.serial)), had = set.droids?.[live.udid]?.name;
    host.set('droids', set.droids = { ...Object.fromEntries(old), [live.udid]: { name: live.name || name || had || 'Android', addr: live.udid.slice(4), ...(live.serial ? { serial: live.serial } : {}) } });
  }
}

const isAoa = () => live?.mode === 'aoa';
const isDroid = () => live?.os === 'android', osName = () => (isDroid() ? 'Android' : 'iOS');
/** What the toolbar takes, [width, height]: one column at a side, one row at the top or bottom, nothing when it is hidden.
 *  The Bluetooth panel is beside the picture when the bar is at a side, and over it otherwise. */
const barSide = () => (['left', 'top', 'bottom'].includes(set.barSide) ? set.barSide : 'right');
const sideOf = () => {
  const hidden = root.contains('nobar') || root.contains('mini');
  if (['top', 'bottom'].includes(barSide())) return [0, (hidden ? 0 : Math.max(54, $('bar').offsetHeight)) + paneHeight()]; // a narrow window: two rows
  return [(hidden ? 0 : 54) + ($('bt').hidden ? 0 : 300), paneHeight()];
};
// a row that wraps in a narrow window takes more height: the window makes room for it, and what floats goes below it
let barRows = 0;
new ResizeObserver(() => {
  const h = $('bar').offsetHeight;
  document.documentElement.style.setProperty('--barh', h + 'px');
  if (!['top', 'bottom'].includes(barSide()) || Math.abs(h - barRows) < 4) return;
  const more = h > barRows; barRows = h;
  if (more && live && screen.w) refit(); // only when it grows: it does not go back and forth
}).observe($('bar'));
function placeBar() {
  for (const s of ['left', 'top', 'bottom']) root.toggle('bar-' + s, barSide() === s);
  $('bar').setAttribute('aria-orientation', ['top', 'bottom'].includes(barSide()) ? 'horizontal' : 'vertical');
  roomBar();
}

// ---- when a connection drops: wait for the phone, and go on ----

let again = null;
function startAgain(ms = 180000) {
  again = { req: lastReq, name: lastName, serial: lastSerial, until: Date.now() + ms, wait: 1500, next: Date.now() + 1200 };
  $('again').hidden = false; $('againText').textContent = `กำลังรอ ${lastName || 'มือถือ'} กลับมา`;
}
function stopAgain() { again = null; $('again').hidden = true; }
async function tryAgain(list) {
  const a = again;
  if (live || connecting || Date.now() < a.next) return;
  if (Date.now() > a.until) { stopAgain(); return toast(`${a.name || 'มือถือ'} ยังไม่กลับมา หยุดรอแล้ว`, null, 8000); }
  // the same phone, wherever it is now: on its cable, or at another address
  const row = a.serial && list.find(d => d.paired && d.serial === a.serial), n = near.find(n => itself(n, a.serial));
  if (a.req.udid && !(a.req.udid.startsWith('adb:') && row && [row.udid, ...(row.also || [])].includes(a.req.udid)) && (autoSwitch() || /:\d+$|\._tcp/.test(a.req.udid)) && (row || n)) a.req = { ...a.req, udid: row?.udid ?? 'adb:' + n.addr };
  const id = a.req.udid;
  // a phone at an address is not in the list until it is called; one on a cable is
  if (id && !/^adb:.*:\d+$/.test(id) && !list.some(d => d.udid === id && d.paired)) return;
  a.wait = Math.min(a.wait * 1.6, 15000);
  await connect(a.req, a.name, true);
  if (again === a) a.next = Date.now() + a.wait;
}

/** The cable came out of an iPhone that is still there on Wi-Fi: go on there, in the same window. An Android goes over by failover. */
async function handoff(was, gone) {
  if (/^(aoa|air|adb):/.test(was.udid)) return false; // USB Companion was chosen over adb: it does not move there by itself
  const mine = stay, list = (await Promise.all([call('devices').catch(() => []), gone]))[0]; // the old one ends before the new one starts
  const twin = list.find(d => d.paired && d.conn === 'Network' && d.udid === was.udid);
  if (!twin || live || stay !== mine) return false;
  $('wait').textContent = 'สายหลุด กำลังสลับไปใช้ WiFi';
  await connect({ udid: twin.udid, ...was.app }, was.name, true);
  $('wait').textContent = 'กำลังรอภาพ';
  if (!live) return false;
  if (was.rec) afterFirst = () => startRec(); // on, in a new file: the old one is saved
  toast('สายหลุด สลับไปใช้ WiFi แล้ว' + (was.rec ? ' อัดวิดีโอต่อในไฟล์ใหม่' : ''), null, 6000);
  return true;
}
let afterFirst = null;

function enter() {
  document.body.className = 'live'; paneSays();
  $('wait').hidden = screen.first;
  input.on = true; host.live(true);
  // the first picture came before the answer, when the window was not known to be an app's: what it measures, it measures once fitted
  if (screen.w) host.fit(screen.w, screen.h, sideOf(screen.w, screen.h), false, roomNow(screen.w, screen.h)).then(() => appPicture());
  showCaps();
  if (isDroid()) { $('bt').hidden = true; const d = live.input; live.input = null; takeInput(d); }
  else if (!live.caps.touch && btHere) {
    if (btSaved()) btStart(true); else if (live.mode === 'air') toast('ภาพมาทาง AirPlay ควบคุมผ่าน Bluetooth ได้', ['ตั้งค่า', () => btOpen()], 12000); else toast(`iOS ${live.ios} แตะผ่านสายไม่ได้ แต่ควบคุมผ่าน Bluetooth ได้`, ['ตั้งค่า', () => btOpen()], 15000);
  } else if (!live.caps.touch) toast(live.mode === 'air' ? 'ภาพมาทาง AirPlay ดูได้อย่างเดียว' : `iOS ${live.ios} ดูภาพและจัดการแอปได้ แต่แตะหรือพิมพ์จากคอมพิวเตอร์ไม่ได้`, null, 9000);
  setGame(false); $('screen').focus(); useCustom(); startNotes();
  if (set.source === 'air' && can('air')) airplay();
  layoutView(); applyVolume(); pads.wake(); cardGone(); waysStart(); lastSerial = live.serial || ''; groupAgain();
  host.paste().then(t => { lastClip = t; }); // what was there before stays on this computer
}
function atHome() {
  $('wait').textContent = 'กำลังรอภาพ';
  document.body.className = 'home'; host.live(false); host.fit(); titled(null);
  shownDevices = '';
}
async function leave(why, lost) {
  if (!live) { // it is lost, and another way to it is looked for: the person need not wait for that
    if (!why && !lost && document.body.className === 'live') { stay++; atHome(); refresh(); }
    return;
  }
  // some phones end the whole stream when their sound fails: the picture has to come without it
  const mute = lost && live.stream?.audio && Date.now() - live.at < 15000;
  const was = { udid: live.udid, serial: live.serial, droid: isDroid(), name: lastName, rec: !!rec, app: live.app ? { app: live.app, appName: lastReq?.appName } : {} };
  const now = stay; await stopRec().catch(e => toast('บันทึกวิดีโอไม่สำเร็จ: ' + e.message)); // whatever becomes of the file, the window is not held here
  if (!live || stay !== now) return;
  stay++;
  afterFirst = null;
  pads.stop(); sound.close(); if (root.contains('mini')) await mini(false);
  for (const d of ['view', 'picture', 'shell', 'phoneFiles', 'dropAsk']) if ($(d).open) $(d).close();
  setGame(false); input.uncapture(); input.on = false; input.still = false; press('still', false); lead(false); live = null; groupAgain(false); eased = null; customFrame = draft = null;
  btStop(); stopNotes(); waysStop(); cardGone();
  if (!was.udid?.startsWith('air:')) call('airplay', { on: false }).catch(() => {}); else if (!lost) airStop(); // its receiver waits for the phone to come back
  const gone = call('disconnect').catch(() => {});
  screen.reset(); screen.upright = false; $('wait').hidden = false;
  if (lost && (await handoff(was, gone) || live || document.body.className !== 'live')) return; // or the person went home meanwhile, or on to another
  if (!why && !lost && was.app.app) return host.close(); // a window of an app is for that app alone: left, it closes
  atHome();
  if (mute) { noSound = true; startAgain(20000); } else if (lost && !was.udid?.startsWith('air:') && (set.reconnect || was.app.app)) startAgain(); // a window of an app waits for it in any case
  refresh();
  if (was.udid?.startsWith('air:') && lost) { iosOpen(); if (why) toast(why); return; }
  if (why) toast(why, lost && !again ? ['ต่อใหม่ให้เองเมื่อหลุด', () => { host.set('reconnect', set.reconnect = true); if (!live) startAgain(); $('toast').classList.remove('on'); refresh(); }] : null, 8000);
}

// ---- quality of the stream, where the phone lets it be chosen ----

const PROFILES = { low: { size: 720, fps: 60, mbps: 4 }, balanced: { size: 1080, fps: 60, mbps: 8 }, high: { size: 1440, fps: 60, mbps: 16 }, game: { size: 1080, fps: 120, mbps: 16 } };
let eased = null, noSound = false, switching = null, net = null, slow = 0, hevc = false;
/** What to ask the core for. Without a profile it is all zeros, and everything is as it always was. */
function wanted() {
  const q = set.quality || {}, p = q.profile === 'custom' ? { size: +q.size || 0, fps: +q.fps || 0, mbps: +q.mbps || 0 } : PROFILES[q.profile] || { size: 0, fps: 0, mbps: 0 };
  return { ...p, ...eased, hevc: !!q.hevc && hevc, audio: !!set.audio && !set.muted && !noSound && Sound.here, clip: !!set.clip, dup: !!set.audioDup, lock: +set.lock || 0 };
}
/** Takes up a changed choice while the picture stays: the phone's server only reads it at its start.
 *  A choice made while a change is on its way is taken up by that one, and what comes back is when both are in. */
function restream() {
  if (!switching && live?.caps.quality) switching = switchStream().finally(() => { switching = null; applyVolume(); });
  return switching || Promise.resolve();
}
async function switchStream() {
  const mine = stay; let w, pw;
  do {
    w = wanted(); pw = powerWanted(); await stopRec(); input.release(); pads.stop(); sound.close();
    if (stay !== mine) break;
    try {
      const l = await call('connect', { args: { udid: live.udid, stream: w, input: asked, force: live.mode === 'aoa', app: live.app || '', power: pw } });
      if (stay !== mine) { if (!live) call('disconnect').catch(() => {}); break; }
      live = { ...l, input: live.input, model: live.model, maker: live.maker, appName: live.appName, at: Date.now(), power: pw }; takeInput(l.input); // the way in stays as it was chosen
      if (l.stream.hevc !== w.hevc || l.stream.audio !== w.audio || l.stream.size !== w.size) toast('มือถือไม่รับค่าที่เลือกบางอย่าง ใช้ค่าที่รับได้แทน', null, 7000);
    } catch (e) { return stay === mine ? leave(e.message, e.code !== 'canceled') : undefined; }
  } while (JSON.stringify([w, { ...pw, dark: 0, sleep: 0 }]) !== JSON.stringify([wanted(), { ...powerWanted(), dark: 0, sleep: 0 }]));
  slow = 0;
  if (stay === mine) { showCaps(); layoutView(); pads.wake(); powerAgain(); }
}

// ---- the same phone another way, while the window stays as it is ----

let moving = null, lastSerial = '';
function moveStep(d) {
  if (!moving) return;
  moving.steps.push(d.state); moveSays(d.state, d.to);
  if (d.state === 'reconnecting' || d.state === 'rollback') { // from here on the pictures and the sound are of the new stream
    screen.waitKey = true; sound.again();
    if (d.state === 'reconnecting') { screen.gap = 0; screen.at = performance.now(); }
  }
}
/** `auto`: not asked for by the person. `lost`: the old way is gone. `sure`: the person says that it is the same phone. */
async function moveTo(to, o = {}) {
  while (switching) await switching.catch(() => {});
  if (!canMove() || (live.way === to && !o.lost)) return false;
  let r = false;
  switching = goOver(to, o).then(v => { r = v; }).finally(() => { switching = null; });
  await switching;
  if (r && JSON.stringify(wanted()) !== r) restream(); // another quality was chosen meanwhile
  return !!r;
}
async function goOver(to, { auto, lost, sure, why }) {
  const mine = stay, w = wanted(), pw = powerWanted(), clip = rec, was = live.input || {}, me = moving = { steps: [], lost: '' };
  input.release(); pads.stop(); input.on = false;
  moveSays('preparing', to);
  const again = () => moveTo(to, { lost: !!live?.gone }), go = () => leave();
  try {
    const l = await call('handoff', { move: { to, sure: !!sure, stream: w, input: asked, app: live.app || '', power: pw } });
    if (stay !== mine) { if (!live) call('disconnect').catch(() => {}); return false; } // the window was left meanwhile
    live = { ...l, serial: l.serial ?? live.serial, input: live.input, model: live.model, maker: live.maker, appName: live.appName, at: Date.now(), power: pw };
    takeInput(l.input);
    lastReq = { ...lastReq, addr: undefined, udid: live.udid, wireless: live.way === 'wifi' };
    titled(live.udid + (live.app ? '#' + live.app : ''), lastName, windowKey()); keepDroid(lastName);
    showCaps(); layoutView(); powerAgain(); cardGone(); works(live.way); paneSays();
    // the next picture is on the screen: only then it is known how long it stood still
    const n = screen.at; for (let i = 0; i < 40 && screen.at === n; i++) await new Promise(r => setTimeout(r, 25));
    me.cut = Math.round(screen.gap); lastMove = { ...me, to: live.way, rolled: l.rolled };
    if (l.rolled) { rest(to); toast(`สลับไปใช้ ${wayName(to)} ไม่สำเร็จ ยังใช้ ${wayName(live.way)} อยู่: ${l.rolled}`, ['ลองอีกครั้ง', again], 10000); }
    else if (was.mouse !== l.input.mouse || was.keyboard !== l.input.keyboard) toast(`สลับไปใช้ ${wayName(to)} แล้ว แต่โหมดควบคุมเปลี่ยนเป็น ${modeName()}`, null, 9000);
    else moved(to, { why, cut: unseen ? 0 : me.cut, rec: clip && (rec === clip ? 'same' : 'new') });
    return JSON.stringify(w);
  } catch (e) {
    lastMove = { ...me, to, error: e.code || e.message };
    if (stay !== mine) return false;
    cardGone(); rest(to);
    const ended = lost || me.lost || me.steps.at(-1) === 'disconnected';
    if (ended) live.gone = true;
    if (e.code === 'canceled') return false;
    if (e.code === 'unsure') moveCard('มือถือไม่บอกหมายเลขเครื่อง จึงยืนยันไม่ได้ว่าเป็นเครื่องเดียวกัน ตรวจดูก่อนว่าเป็นเครื่องนี้จริง', ['เป็นเครื่องเดียวกัน', () => moveTo(to, { sure: true, lost: !!live?.gone }), 'main'], ['ไม่ใช่', () => { if (live?.gone) leave(); }, 'quiet']);
    else if (ended && auto) leave(me.lost || why || e.message, true); // as when it is lost with no other way: it is waited for, if that is chosen
    else if (ended) moveCard(`การเชื่อมต่อหลุด: ${e.message}`, ['ลองอีกครั้ง', again, 'main'], [`เชื่อมต่อผ่าน ${wayName(otherWay(to))}`, () => moveTo(otherWay(to), { lost: true })], ['ตัดการเชื่อมต่อ', go, 'quiet']);
    else if (!auto) toast(e.message, e.code === 'nowifi' ? ['จับคู่', () => pairOpen()] : ['ลองอีกครั้ง', again], 12000);
    return false;
  } finally { moving = null; if (stay === mine) { input.on = !!live && !live.gone; if (live && !live.gone) pads.wake(); } }
}
let lastMove = null;
/** The way in use broke. The picture stays, and goes on by the other way, where there is one. */
async function failover(why) {
  const l = live, way = live.way, to = otherWay(way);
  input.release();
  if (autoSwitch() && mayFall()) {
    const all = await askWays();
    if (live !== l) return;
    // the phone is still there and only its stream ended, right after it began with sound: that is not the way's fault
    const stream = all.some(w => w.now && w.state === 'ready') && l.stream?.audio && Date.now() - l.at < 15000;
    if (!stream && ready(all, to)) { rest(way); live.gone = true; return moveTo(to, { auto: true, lost: true, why: way === 'usb' ? 'สายหลุด' : 'WiFi หลุด' }); }
  }
  leave(why, true);
}
/** AirPlay alone: the phone that shares its screen is what this window shows. */
function airEvent(d) {
  const r = heard(d);
  if (r === 'way') return badge();
  if (d.state === 'disconnected' && live?.mode === 'air') return leave(d.why || 'iPhone หยุดสะท้อนหน้าจอแล้ว', true);
  if (d.state !== 'mirroring' || live || connecting) return;
  lastReq = { udid: d.phone.udid }; lastName = d.phone.name; stopAgain(); $('help').hidden = true;
  screen.reset(); screen.crop = null; screen.auto = screen.turn = 0; screen.upright = true; shape = 0;
  live = { ...d.phone, at: Date.now() };
  titled(live.udid, lastName);
  if ($('ios').open) $('ios').close();
  enter();
}

function netEvent(d) {
  net = d;
  if (!live || switching || !set.quality?.auto) return;
  slow = d.lag > 700 ? slow + 1 : 0;
  if (slow < 4) return;
  slow = 0;
  const w = wanted(), size = [1080, 720, 540, 480].find(s => s < (w.size || 1081));
  if (!size) return;
  eased = { size, mbps: Math.max(1.5, (w.mbps || 16) / 2) };
  toast(`เครือข่ายช้า ลดภาพเป็น ${size}p ชั่วคราว`, null, 6000);
  restream();
}

// ---- sound and clipboard ----

let lastClip = '';
const sound = new Sound({ shown: () => screen.shownPts, onError: e => { if (live?.stream) live.stream.audio = false; sound.close(); showCaps(); toast('เล่นเสียงไม่ได้: ' + e); } });
const hasSound = () => !!(live?.stream?.audio || live?.sound);
function applyVolume() {
  const v = set.volume ?? 1;
  sound.set(v, set.muted);
  if (live?.sound) call('volume', { x: set.muted ? 0 : v }).catch(() => {}); // the core plays what comes over the cable
  press('sound', soundOn());
}
/** Whether the sound comes here, or will when the change that is under way is through. */
const soundOn = () => (switching && live?.caps.quality ? wanted().audio : hasSound() && !set.muted);
/** Here or on the phone: a phone that sends its sound is silent itself, so off has to stop the sending. An iPhone's cable
 *  cannot do that, and a recording would be cut: then it is only silent here, for the recording until that ends. */
function toggleSound() {
  const kept = rec && live?.stream?.audio;
  if (live?.sound || kept || (hasSound() && !live.caps.quality)) { host.set('muted', set.muted = !set.muted); if (kept && set.muted) toast('ปิดเสียงที่คอมพิวเตอร์แล้ว เสียงจะกลับไปที่มือถือเมื่อหยุดอัด'); }
  else if (soundOn()) soundBack();
  else { noSound = false; host.set('audio', set.audio = true); host.set('muted', set.muted = false); toast('เสียงจะออกที่คอมพิวเตอร์แทนมือถือ'); restream(); }
  applyVolume();
}
function soundBack() {
  host.set('audio', set.audio = false); host.set('muted', set.muted = false);
  restream().then(() => { if (live && !soundOn()) toast('เสียงกลับไปออกที่มือถือแล้ว'); });
}
// Copied on this computer: the phone gets it when the window is used again.
window.addEventListener('focus', async () => {
  if (!live?.stream?.clip || !set.clip) return;
  const t = await host.paste();
  if (t && t !== lastClip) { lastClip = t; call('clip', { text: t }).catch(() => {}); }
});

// ---- how the picture lies in the window ----

let zoom = 1, shape = 0;
const viewMode = () => (root.contains('mini') ? 'fit' : set.view || (set.quality?.profile ? 'fit' : 'auto')); // a small picture should not shrink the view
// the frame shows when the whole picture is in the window: not when it is zoomed, at its real size, or floating
const framing = () => frameSet().mode !== 'none' && !!screen.w && zoom === 1 && viewMode() !== 'orig' && !root.contains('mini');
const shownLayout = () => (live && framing() ? layoutFor(frameSet()) : null);
const roomNow = () => ({ ax: 0, ay: 0, m: 0, ...roomOf(shownLayout()), low: paneHeight() ? 520 : 0 }); // a terminal needs its columns
function layoutView() {
  const c = $('screen'), box = $('stageBox'), { w, h } = screen, mode = viewMode(), L = shownLayout(), f = frameSet();
  let k = 0, r = null;
  if (L) { // the picture leaves room for its frame
    r = roomOf(L);
    const W = Math.min((box.offsetWidth - 2 * r.m) / (1 + r.ax), (box.offsetHeight - 2 * r.m) / (h / w + r.ay));
    k = Math.max(.01, Math.min(W / w, mode === 'auto' ? 1 : Infinity));
  } else if (w && (mode !== 'auto' || zoom !== 1)) {
    const all = Math.min(box.offsetWidth / w, box.offsetHeight / h);
    k = (mode === 'orig' ? 1 / devicePixelRatio : mode === 'fit' ? all : Math.min(1, all)) * zoom;
  }
  Object.assign(c.style, k ? { width: w * k + 'px', height: h * k + 'px', maxWidth: 'none', maxHeight: 'none' } : { width: '', height: '', maxWidth: '', maxHeight: '' });
  Object.assign(c.style, r ? { left: r.dx * w * k + 'px', top: r.dy * w * k + 'px' } : { left: '', top: '' }); // the whole device in the middle
  if (k && mode === 'orig' && zoom === 1) { // each pixel of the phone is one of the screen: in the middle of a window it could lie half on the next
    const d = devicePixelRatio, p = c.getBoundingClientRect(), by = v => (Math.round(v * d) - v * d) / d + 'px';
    c.style.left = by(p.x); c.style.top = by(p.y);
  }
  box.classList.toggle('pan', !L && k > 0 && (w * k > box.offsetWidth + 1 || h * k > box.offsetHeight + 1));
  dress(c, { bezel: $('bezel'), cut: $('cut'), keys: $('hw') }, L, f.finish, { shadow: f.shadow, buttons: L && f.keys ? hwNow() : [], onButton: hwPress });
  box.style.background = L && f.mode === 'presentation' ? backCss(f.back) : '';
  placeToast();
  placeKeys();
  native.place();
}
function setZoom(z) { zoom = Math.min(4, Math.max(1, Math.round(z * 100) / 100)); layoutView(); $('vZoom').value = zoom; $('vZoomOut').textContent = Math.round(zoom * 100) + '%'; }
const refit = anew => { if (live && screen.w) return host.fit(screen.w, screen.h, sideOf(screen.w, screen.h), anew, roomNow(screen.w, screen.h)); };
async function mini(on = !root.contains('mini')) {
  if (on && !live) return;
  if (on) btShow(false);
  root.toggle('mini', on); setZoom(1);
  await host.mini(on, screen.w, screen.h);
  layoutView();
  if (on) toast(`หน้าต่างลอย กด ${mac ? '⌘⇧' : 'Ctrl+Shift+'}M เพื่อกลับ`);
}
function hideBar(on = !root.contains('nobar')) {
  root.toggle('nobar', on); host.set('nobar', set.nobar = on); refit();
  if (on) toast('ซ่อนแถบแล้ว ชี้ที่ขอบเพื่อเรียกกลับ', ['แสดงแถบ', () => hideBar(false)], 6000);
}
const tile = async () => { if (await host.tile() < 2) toast('ต้องเปิดอย่างน้อยสองเครื่องในคนละหน้าต่างก่อน'); };
const extra = { KeyK: () => hideBar(), KeyM: () => mini(), KeyY: () => tile() };

function viewOpen() {
  const q = set.quality || {}, can = !!live?.caps.quality;
  $('vQuality').hidden = !can; $('vNone').hidden = can;
  $('vNone').textContent = live?.mode === 'live' ? 'ภาพผ่านสายของ iPhone มาเต็มความละเอียดเสมอ' : live?.mode === 'native' ? 'iPhone เลือกคุณภาพของภาพเอง' : 'ภาพนิ่งต่อเนื่องของ iPhone เลือกคุณภาพไม่ได้';
  $('vProfile').value = q.profile || ''; $('vCustom').hidden = q.profile !== 'custom';
  $('vSize').value = q.size || 1080; $('vFps').value = q.fps || 60; $('vMbps').value = q.mbps || 8;
  $('vHevc').checked = !!q.hevc; $('vHevc').disabled = !hevc; $('vAuto').checked = !!q.auto;
  $('vSoundRow').hidden = !live?.caps.audio; $('vSound').checked = !!live?.stream?.audio;
  $('vVolumeRow').hidden = !hasSound(); $('vVolume').value = set.volume ?? 1;
  $('vClipRow').hidden = !live?.caps.clip; $('vClip').checked = !!set.clip;
  $('vDupRow').hidden = !live?.caps.dup || !live?.stream?.audio; $('vDup').checked = !!set.audioDup;
  $('vLockRow').hidden = !live?.caps.lock; $('vLock').value = String(+set.lock || 0);
  $('vFit').value = set.view || ''; $('vSide').value = barSide(); $('vPinned').checked = !!set.pinned; $('vBar').checked = !root.contains('nobar');
  setZoom(zoom); viewInfo(); frameOpen(); input.release();
  $('view').onclose = () => { if (live) $('screen').focus(); };
  if (!$('view').open) $('view').showModal();
}
function viewInfo() {
  if (!$('view').open || !live) return;
  const n = net && live.caps.quality ? ` · ${(net.kbps / 1000).toFixed(1)} Mbps · ช้ากว่าปกติ ${net.lag} ms` : '';
  $('vInfo').textContent = `ภาพตอนนี้ ${screen.w}×${screen.h} · ${{ 1: 'H.264', 2: 'H.265', 3: 'ภาพนิ่ง' }[screen.codec] ?? ''}${n}`;
}
function saveQuality() {
  const num = (id, lo, hi, d) => { const v = Number($(id).value); return $(id).value = Number.isFinite(v) && v > 0 ? Math.min(hi, Math.max(lo, v)) : d; };
  const profile = $('vProfile').value;
  $('vCustom').hidden = profile !== 'custom'; eased = null;
  host.set('quality', set.quality = { profile, size: num('vSize', 240, 4320, 1080), fps: num('vFps', 5, 240, 60), mbps: num('vMbps', .5, 100, 8), hevc: $('vHevc').checked, auto: $('vAuto').checked });
}
for (const id of ['vProfile', 'vSize', 'vFps', 'vMbps', 'vHevc']) $(id).onchange = () => { saveQuality(); restream(); };
$('vAuto').onchange = saveQuality;
$('vSound').onchange = () => { noSound = false; host.set('audio', set.audio = $('vSound').checked); host.set('muted', set.muted = false); restream().then(viewOpenAgain); };
$('vClip').onchange = () => { host.set('clip', set.clip = $('vClip').checked); restream(); };
$('vDup').onchange = () => { host.set('audioDup', set.audioDup = $('vDup').checked); restream(); };
$('vLock').onchange = () => { host.set('lock', set.lock = +$('vLock').value); restream(); };
const viewOpenAgain = () => { if ($('view').open) viewOpen(); };
$('vVolume').oninput = () => { set.volume = +$('vVolume').value; set.muted = false; applyVolume(); };
$('vVolume').onchange = () => { host.set('volume', set.volume); host.set('muted', false); };
$('vSide').onchange = () => { host.set('barSide', set.barSide = $('vSide').value); placeBar(); refit(); };
$('vFit').onchange = () => { host.set('view', set.view = $('vFit').value); setZoom(1); };
$('vZoom').oninput = () => setZoom(+$('vZoom').value);
$('vPinned').onchange = () => host.set('pinned', set.pinned = $('vPinned').checked);
$('vBar').onchange = () => hideBar(!$('vBar').checked);
$('vRefit').onclick = () => { setZoom(1); refit(true); };
$('vMini').onclick = () => { $('view').close(); mini(true); };
$('vTile').onclick = () => { $('view').close(); tile(); };
$('vDiag').onclick = () => { $('view').close(); diagnose(); };

// ---- the device frame: chosen for each phone, changed while the picture goes on ----

const frameSet = (key = phoneKey()) => choiceOf(set, set.frames?.[key] || !live ? key : live.udid); // the second: as it was kept before
function saveFrame(f) { const key = phoneKey(); if (key) host.set('frames', set.frames = { ...set.frames, [key]: f }); }
let customFrame = null, draft = null; // the custom frame in use, and one being looked at before it is used
const platform = () => (isDroid() ? 'android' : 'ios');
const matchNow = () => matchProfile({ platform: platform(), model: live?.model, name: live?.name, maker: live?.maker, w: screen.w, h: screen.h, native: live?.screen });
const profileNow = f => profileById(f.model) ?? matchNow().profile;
/** The frame of mode around the picture now; null for none, or a custom frame that is not there. */
function layoutFor(f, mode = f.mode) {
  if (!screen.w || mode === 'none') return null;
  if (mode === 'custom') return customFrame ? layoutCustom(customFrame, screen.w, screen.h, { rot: screen.rot }) : null;
  return layoutOf(profileNow(f), screen.w, screen.h, { rot: screen.rot, mode: mode === 'minimal' ? 'minimal' : 'auto' });
}
/** What a capture is made of, as chosen; null for the picture alone. A video has no clear background. */
function composer(video, f = frameSet()) {
  if (f.export === 'screen') return null;
  const L = layoutFor(f, f.mode === 'none' || (f.mode === 'custom' && !customFrame) ? 'auto' : f.mode);
  return L && new Composer(L, f.finish, { back: f.export === 'back' ? f.back : null, shadow: f.shadow, even: video, clearAs: video ? '#000' : null, max: video ? 3840 : Infinity });
}
async function useCustom() {
  const src = frameSet().custom?.src;
  customFrame = draft = null;
  if (src) try { customFrame = await openFrame(frameSet().custom); } catch { toast('เปิดกรอบที่เลือกไว้ไม่ได้'); }
  layoutView();
}

// the buttons on the body go the way of those in the toolbar: what the phone cannot do is not offered
const HW = { lock: 'lock', volumeUp: 'up', volumeDown: 'down', home: 'home', back: 'back', switcher: 'apps' };
const hwBar = n => bar.find(b => b && b.id === HW[n]);
const hwNow = () => Object.keys(HW).filter(n => can(hwBar(n).need) && live?.input?.buttons?.[n] !== 'no' && (n !== 'back' || isDroid()));
function hwPress(n) { if (live) use(hwBar(n)); $('screen').focus(); }

for (const [k, t] of Object.entries(FRAME_MODES)) $('fMode').append(el('option', { value: k, textContent: t }));
for (const [k, b] of Object.entries(BACKS)) $('fBack').append(el('option', { value: k, textContent: b.name }));
for (const [k, t] of Object.entries(EXPORTS)) $('fExport').append(el('option', { value: k, textContent: t }));

const hex = n => '#' + n.toString(16).padStart(6, '0');
for (const id of ['vProfile', 'vFit', 'vSide', 'fMode', 'fModel', 'fExport', 'sLang']) picker($(id));
picker($('fFinish'), k => hex(railOf(profileNow(frameSet()), k)));
picker($('fBack'), k => backCss(k));
function frameOpen() {
  const f = frameSet(), m = matchNow(), p = profileNow(f), on = f.mode !== 'none';
  $('fWho').textContent = !live ? '' : m.how === 'generic' ? '· ไม่รู้รุ่น ใช้กรอบทั่วไป' : `· ${m.profile.model}${m.how === 'resolution' ? ' (ดูจากขนาดจอ)' : ''}`;
  $('fMode').value = f.mode;
  const models = screen.w ? compatible(screen.w, screen.h, platform()) : [];
  if (p && !p.generic && !models.includes(p)) models.unshift(p);
  $('fModel').replaceChildren(el('option', { value: '', textContent: 'อัตโนมัติ (' + m.profile.model + ')' }), ...models.map(x => el('option', { value: x.id, textContent: x.model })));
  $('fModel').value = profileById(f.model) ? f.model : '';
  $('fFinish').replaceChildren(...p.supportedFinishes.map(k => el('option', { value: k, textContent: finishName(k) })));
  $('fFinish').value = p.supportedFinishes.includes(f.finish) ? f.finish : p.supportedFinishes[0];
  $('fBack').value = f.back; $('fShadow').checked = f.shadow; $('fKeys').checked = f.keys; $('fExport').value = f.export;
  $('fMore').hidden = !on && f.export === 'screen';
  $('fModelRow').hidden = $('fFinishRow').hidden = ['minimal', 'custom'].includes(f.mode) && f.export === 'screen';
  $('fKeysRow').hidden = !['auto', 'presentation'].includes(f.mode);
  $('fBackRow').hidden = f.mode !== 'presentation' && f.export !== 'back';
  $('fCustom').hidden = f.mode !== 'custom';
  if (f.mode === 'custom') customPreview();
}
function frameChange(patch) { saveFrame({ ...frameSet(), ...patch }); layoutView(); refit(); frameOpen(); }
$('fMode').onchange = () => frameChange({ mode: $('fMode').value });
$('fModel').onchange = () => frameChange({ model: $('fModel').value });
$('fFinish').onchange = () => frameChange({ finish: $('fFinish').value });
$('fBack').onchange = () => frameChange({ back: $('fBack').value });
$('fShadow').onchange = () => frameChange({ shadow: $('fShadow').checked });
$('fKeys').onchange = () => frameChange({ keys: $('fKeys').checked });
$('fExport').onchange = () => frameChange({ export: $('fExport').value });

// a frame of one's own: looked at first, with its screen found and checked against the picture
$('fFile').onchange = async () => {
  const file = $('fFile').files[0]; $('fFile').value = '';
  if (!file) return;
  try { draft = await openFrame(await loadFrame(file)); } catch (e) { draft = null; toast(e.message); }
  customPreview();
};
function customPreview() {
  const d = draft || customFrame, cv = $('fPreview'), g = cv.getContext('2d');
  $('fName').textContent = d ? d.name + (d === customFrame ? ' (ใช้อยู่)' : '') : '';
  for (const [id, v] of [['fX', d?.screen.x], ['fY', d?.screen.y], ['fW', d?.screen.w], ['fH', d?.screen.h], ['fR', d?.r]]) $(id).value = v ?? '';
  $('fBounds').hidden = $('fApply').hidden = !d;
  if (!d) { cv.width = cv.height = 0; $('fCheck').textContent = 'ยังไม่ได้เลือกไฟล์'; return; }
  const w = screen.w || d.screen.w, h = screen.h || d.screen.h, L = layoutCustom(d, w, h, { rot: screen.rot }), k = Math.min(240 / L.W, 240 / L.H);
  cv.width = Math.round(L.W * k); cv.height = Math.round(L.H * k);
  g.setTransform(k, 0, 0, k, 0, 0); drawFrame(g, L);
  g.save(); g.beginPath(); g.roundRect(L.screen.x, L.screen.y, L.screen.w, L.screen.h, L.screen.r); g.clip();
  if (screen.first && !screen.sys) g.drawImage($('screen'), L.screen.x, L.screen.y, L.screen.w, L.screen.h); else { g.fillStyle = '#345'; g.fill(); }
  g.restore(); drawCut(g, L);
  g.lineWidth = 2 / k; g.strokeStyle = '#0a84ff'; g.strokeRect(L.hole.x, L.hole.y, L.hole.w, L.hole.h);
  const ok = fits(d.screen, w, h);
  $('fCheck').className = ok ? '' : 'bad';
  $('fCheck').textContent = `ช่องจอ ${d.screen.w}×${d.screen.h} ` + (ok ? `สัดส่วนตรงกับภาพมือถือ ${w}×${h}` : `สัดส่วนไม่ตรงกับภาพมือถือ ${w}×${h} จะมีขอบดำในช่องจอ ปรับช่องจอด้านล่างได้`);
}
for (const id of ['fX', 'fY', 'fW', 'fH', 'fR']) $(id).onchange = () => {
  const d = draft || customFrame;
  if (!d) return;
  const n = (id, lo, hi) => Math.round(Math.min(hi, Math.max(lo, +$(id).value || 0)));
  const x = n('fX', 0, d.W - 1), y = n('fY', 0, d.H - 1), w = n('fW', 1, d.W - x), h = n('fH', 1, d.H - y);
  draft = { ...d, screen: { x, y, w, h }, r: n('fR', 0, Math.min(w, h) / 2) };
  customPreview();
};
$('fApply').onclick = () => {
  const d = draft || customFrame;
  if (!d) return toast('เลือกไฟล์กรอบก่อน');
  const { image: _, ...saved } = d;
  customFrame = d; draft = null;
  frameChange({ mode: 'custom', custom: saved });
};

// ---- wireless debugging, and what is wrong with a connection ----

let pairing = false;
function pairOpen() {
  $('pairMsg').textContent = ''; $('pairCode').value = '';
  $('pair').onclose = () => { pairing = false; $('qr').replaceChildren(); call('pairqr', { on: false }).catch(() => {}); };
  if (!$('pair').open) $('pair').showModal();
  pairing = true; pairQr();
}
function qrCanvas(rows, label) {
  const n = rows.length, c = el('canvas', { width: (n + 8) * 6, height: (n + 8) * 6 }), g = c.getContext('2d');
  c.setAttribute('role', 'img'); c.setAttribute('aria-label', label);
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000'; // scanners want dark on light, also in a dark window
  rows.forEach((r, y) => [...r].forEach((v, x) => { if (v === '1') g.fillRect((x + 4) * 6, (y + 4) * 6, 6, 6); }));
  return c;
}
/** Puts the code in `at` that a phone's camera reads to download Kajok Companion. */
async function apkQr(at) {
  try { at.replaceChildren(qrCanvas((await call('apkqr')).rows, 'รหัส QR สำหรับดาวน์โหลด Kajok Companion')); } catch (e) { toast(e.message); }
}
async function pairQr() {
  $('qr').replaceChildren(); $('qrMsg').textContent = 'กำลังสร้างรหัส';
  try {
    const { rows } = await call('pairqr', { on: true });
    if (!pairing) return;
    const c = qrCanvas(rows, 'รหัส QR สำหรับจับคู่ Android');
    $('qr').replaceChildren(c); $('qrMsg').textContent = 'รอมือถือสแกน';
  } catch (e) { $('qrMsg').textContent = e.code === 'noadb' ? 'ไม่พบ adb ติดตั้ง Android platform-tools ก่อน' : e.message; }
}
function paired(udid) {
  if (!udid) { $('pairMsg').textContent = 'จับคู่แล้ว แต่ยังหาที่อยู่ของมือถือไม่เจอ ปิดหน้านี้ แล้วใช้ “ต่อด้วยที่อยู่ IP” ใส่ที่อยู่ที่เห็นในหน้าการแก้ไขจุดบกพร่องแบบไร้สาย'; return; }
  $('pair').close();
  if (canMove()) return moveTo('wifi'); // the phone that is open, if it is the one: the core looks
  connect({ udid, wireless: true }, 'Android');
}
function pairEvent(d) {
  if (!pairing) return;
  if (d.state === 'pairing') $('qrMsg').textContent = 'สแกนแล้ว กำลังจับคู่';
  else if (d.state === 'paired') { $('qrMsg').textContent = 'จับคู่แล้ว'; paired(d.udid); } else $('qrMsg').replaceChildren(d.why + ' ', el('button', { type: 'button', textContent: 'สร้างรหัสใหม่', onclick: pairQr }));
}
$('pairGo').onclick = async () => {
  $('pairGo').disabled = true; $('pairMsg').textContent = 'กำลังจับคู่';
  try { paired((await call('pair', { name: $('pairAddr').value.trim(), text: $('pairCode').value.trim() })).udid); } catch (e) { $('pairMsg').textContent = e.message; }
  $('pairGo').disabled = false;
};
$('openPair').onclick = pairOpen;
async function diagnose() {
  $('diagRows').replaceChildren(el('p', { textContent: 'กำลังตรวจ' }));
  if (!$('diag').open) { input.release(); $('diag').onclose = () => { if (live) $('screen').focus(); }; $('diag').showModal(); }
  waysRows();
  try {
    $('diagRows').replaceChildren(...(await call('diag')).map(r => el('div', { className: 'app' }, el('span', {}, el('b', { textContent: r.name }), el('small', { textContent: r.text })), el('i', { className: r.ok ? 'good' : 'bad', textContent: r.ok ? 'ปกติ' : 'ตรวจ' }))));
  } catch (e) { $('diagRows').replaceChildren(el('p', { textContent: e.message })); }
}
$('openDiag').onclick = $('diagAgain').onclick = diagnose;
/** adb is of the whole computer, not of this window: never without asking. */
let hung = false, adbBusy = false;
const askAdb = () => { if (!adbBusy) ask('adbAsk', restartAdb); };
async function restartAdb() {
  const seen = $('diag').open;
  adbBusy = true; $('diagAdb').disabled = true; toast('กำลังรีสตาร์ต adb', null, 40000);
  if (seen) $('diagRows').replaceChildren(el('p', { textContent: 'กำลังรีสตาร์ต adb' }));
  try {
    const n = await call('adbrestart');
    toast(n ? `รีสตาร์ต adb แล้ว พบ Android ${n} เครื่อง` : 'รีสตาร์ต adb แล้ว ยังไม่พบ Android ลองถอดสายแล้วเสียบใหม่', null, 7000);
    if ($('help').dataset.code === 'adbhung') $('help').hidden = true;
    hung = false; shownDevices = '';
  } catch (e) { toast(e.message, null, 9000); }
  adbBusy = false; $('diagAdb').disabled = false;
  if ($('diag').open) diagnose();
  refresh();
}
$('diagAdb').onclick = askAdb;

// ---- picture and input ----

const screen = new Screen($('screen'), {
  needKey: () => {
    if (!screen.upright) return send({ op: 'keyframe' });
    if (live?.mode === 'air') return leave('ภาพ AirPlay สะดุด เริ่มสะท้อนหน้าจอบน iPhone ใหม่'); // there is no other picture to go back to
    call('airplay', { on: false }).catch(() => {}); // it has no other key frame to go on from
    toast('ภาพ AirPlay สะดุด กลับมาใช้ภาพผ่านสายแล้ว กดปุ่ม AirPlay เพื่อเริ่มใหม่', null, 9000);
  },
  onSize: (w, h) => {
    input.release();
    const was = shape; shape = w / h; // another resolution of the same picture leaves the window as it is
    if (document.body.className === 'live' && Math.abs(shape / was - 1) > .02 && !appAsked(w, h)) host.fit(w, h, sideOf(w, h), false, roomNow(w, h));
    if (rec) stopRec().then(startRec); // one file cannot change shape
    layoutView(); reshape(); appPicture();
  },
  onFirst: () => { $('wait').hidden = true; const f = afterFirst; afterFirst = null; f?.(); },
  onError: e => leave(e === 'hevc' ? 'การ์ดจอนี้ถอดรหัสภาพ HEVC ไม่ได้ อัปเดตไดรเวอร์การ์ดจอแล้วลองใหม่' : 'ถอดรหัสภาพไม่ได้: ' + e),
});
const native = new Native(screen, { ready: () => !!live && !screen.upright, needKey: () => send({ op: 'keyframe' }), say: t => toast('macOS แสดงภาพให้ไม่ได้ กลับมาใช้แบบเดิมแล้ว: ' + t, null, 9000) });
const input = new Input($('screen'), screen, send, {
  mac, can, unsupported, repeats: () => isDroid() && !uhid().keyboard, uhid, relative: () => live?.input?.pointer === 'capture', asShown: () => asShown(), take: on => host.capture(on), speed: () => set.scroll || 1, alt: () => (isDroid() ? 'back' : 'home'), pointer: () => bt.on && ledHere(),
  button: name => { relay({ button: name }); call('button', { name }).catch(e => toast(e.message)); }, relay, text: t => sendText(t),
  paste: async () => { const t = await host.paste(); if (t) sendText(t); else toast('คลิปบอร์ดไม่มีข้อความ'); },
  shortcut: code => {
    if (!live || document.querySelector('dialog[open]')) return false;
    if (extra[code]) { extra[code](); return true; }
    const b = bar.find(x => x && x.code === code); if (!b) return false; use(b); return true;
  },
  zoom: n => setZoom(zoom + n * .1),
  onCapture: (on, e) => {
    press('mode', on);
    if (on) toast('จับเมาส์แล้ว กด Esc เพื่อปล่อย', null, 3000); else if (e && live) toast('ยังจับเมาส์ไม่ได้ คลิกที่ภาพอีกครั้ง'); else if (live) toast('ปล่อยเมาส์แล้ว คลิกที่ภาพเพื่อจับอีกครั้ง', null, 2500);
  },
  onLock: on => toast(on ? 'ล็อกเมาส์แล้ว กด ` เพื่อปล่อย' : 'ปล่อยเมาส์แล้ว'),
});
const pads = new Pads(send, () => !!live?.caps.pad && input.on && !input.editing);
const sendText = t => (relay({ text: t }), call('text', { text: t })).then(r => { if (!r.pasted) toast(`คัดลอกไว้ใน ${isDroid() ? 'Android' : 'iPhone'} แล้ว แตะช่องข้อความค้างไว้แล้วเลือกวาง`); }).catch(e => toast(e.message));
let saidAt = 0;
function unsupported(what) { if (Date.now() - saidAt > 3000) { saidAt = Date.now(); if (btHere && live && !live.caps.touch && !bt.on && !/เกม/.test(what)) return bt.state === 'ready' ? undefined : btOpen(); const p = pointerNow(); if (p?.state === 'check') return toast('กำลังตรวจกับ Android ว่ารับการแตะตามตำแหน่งได้ไหม ลองอีกครั้งในอีกสักครู่', null, 3000); if (p?.state === 'calibrate' && isDroid() && !/เกม/.test(what)) return $('bt').hidden ? ledOpen() : undefined; toast(uhid().mouse ? `Unsupported Feature: ${what} ใช้ไม่ได้ในโหมด UHID` : `Unsupported Feature: ${what} ใช้ไม่ได้บน ${osName()} ${live?.ios ?? ''}`); } }

// ---- the way into an Android phone: injected touches (SDK), or a mouse and keyboard made by its kernel (UHID) ----

const MODES = { sdk: 'SDK', auto: 'Automatic', uhid: 'UHID' };
function uhid() { return { mouse: live?.input?.mouse === 'uhid', keyboard: live?.input?.keyboard === 'uhid' }; }
// The command line goes before the settings, for this run.
const inputWanted = () => { const m = MODES[set.input] ? set.input : 'sdk'; return { mouse: launch.mouse || m, keyboard: launch.keyboard || m, pointer: launch.pointer || (set.pointer === 'direct' ? 'direct' : 'relative') }; };
const pointerNow = () => pointerOf(live, { on: bt.on, curve: btSaved()?.curve }, btHere);
let asked = null; // what the phone that is open was asked for
const setInput = w => call('input', { input: asked = w }).then(takeInput).catch(e => toast(e.message));
const modeName = () => { if (isAoa()) return 'AOA'; const u = uhid(); return u.mouse && u.keyboard ? 'UHID' : u.mouse || u.keyboard ? 'UHID+SDK' : 'SDK'; };
const modeSays = () => { if (isAoa()) return aoaSays(); const u = uhid(); return modeName() === 'UHID+SDK' ? `เมาส์ ${u.mouse ? 'UHID' : 'SDK'} คีย์บอร์ด ${u.keyboard ? 'UHID' : 'SDK'}` : u.mouse ? `${{ touch: 'จอสัมผัส', check: 'จอสัมผัส' }[live.input.pointer] ?? 'เมาส์'}และคีย์บอร์ด UHID` : 'แตะโดยตรง (SDK)'; };
const aoaSays = () => (!live.input || live.input.pointer === 'none' ? (live.input?.hid === false ? 'ดูได้อย่างเดียว มือถือรุ่นนี้ไม่มี AOA HID' : 'ดูได้อย่างเดียว ยังไม่ได้อนุญาตการควบคุมบนมือถือ') : `USB Companion · ${{ touch: 'จอสัมผัส', check: 'จอสัมผัส' }[live.input.pointer] ?? 'เมาส์'}และคีย์บอร์ด AOA HID`);
const HOW = 'คลิกที่ภาพเพื่อจับเมาส์ กด Esc เพื่อปล่อย', DIRECT = 'คลิกที่ภาพได้ตรงตำแหน่ง ไม่จับเมาส์';
const howNow = () => ({ capture: HOW, check: 'กำลังตรวจว่ามือถือรับการแตะตามตำแหน่งได้ไหม', steps: 'ปรับเทียบจุดชี้ก่อนจึงคลิกได้ตรงตำแหน่ง' })[live?.input?.pointer] ?? DIRECT;
function takeInput(d) {
  if (!live || !d) return;
  const was = live.input || {};
  if (was.mouse !== d.mouse || was.pointer !== d.pointer) input.uncapture();
  live.input = d;
  if (d.caps) live.caps = d.caps; // USB Companion: the user allows control, or takes it back, on the phone
  if (!can('multi')) { if (input.editing) edit(false); if (input.game) setGame(false); }
  if (was.pointer !== d.pointer) ledSet(d.pointer === 'steps');
  showCaps(); drawFacts(); pointerSays();
  if (document.body.className !== 'live') return; // it is said when the picture is there
  if (isAoa()) {
    if (was.pointer !== d.pointer && d.pointer !== 'check') toast(d.pointer === 'steps' ? 'Android เครื่องนี้ไม่รับจอสัมผัส AOA จึงใช้เมาส์แทน ' + (btSaved() ? DIRECT : 'ต้องปรับเทียบจุดชี้ก่อนคลิกได้ตรงตำแหน่ง') : d.pointer === 'capture' ? HOW : aoaSays(), d.pointer === 'steps' && !btSaved() ? ['ปรับเทียบ', () => ledOpen()] : null, 8000);
    return;
  }
  if (live.app && d.denied) { // its own display takes nothing but the ordinary way: a UHID device belongs to the phone's screen
    if (!was.denied) toast('มือถือไม่ยอมรับการแตะในหน้าต่างแอป ' + 'ต้องเปิด “การแก้ไขจุดบกพร่อง USB (การตั้งค่าความปลอดภัย)” ในตัวเลือกสำหรับนักพัฒนา แล้วรีสตาร์ตมือถือ', null, 20000);
    return;
  }
  if (d.blocked && (!was.blocked || (d.denied && !was.denied))) toast('Android เครื่องนี้ไม่เปิดให้ใช้ UHID ' + (d.denied ? 'ต้องเปิด “การแก้ไขจุดบกพร่อง USB (การตั้งค่าความปลอดภัย)” ในตัวเลือกสำหรับนักพัฒนา แล้วรีสตาร์ตมือถือ' : 'จึงใช้การแตะแบบปกติแทน'), null, 12000);
  else if (d.ready === false && was.ready !== false) toast('Android ไม่ได้ขึ้นทะเบียนเมาส์และคีย์บอร์ด UHID การควบคุมอาจไม่ทำงาน', null, 9000);
  else if (d.denied && d.mouse === 'uhid' && was.mouse !== 'uhid') toast('มือถือไม่ยอมรับการแตะแบบปกติ จึงเปลี่ยนเป็นโหมด UHID ' + howNow(), null, 12000);
  else if (d.denied && d.mouse === 'sdk' && !d.blocked) toast('มือถือไม่ยอมรับการแตะแบบปกติ', ['เปลี่ยนเป็น UHID', () => setInput({ ...inputWanted(), mouse: 'uhid', keyboard: 'uhid' })], 15000);
  else if (d.pointer === 'steps' && was.pointer === 'check') toast('Android เครื่องนี้ไม่รับจอสัมผัส UHID จึงใช้เมาส์ UHID แทน ' + (btSaved() ? DIRECT : 'ต้องปรับเทียบจุดชี้ก่อนคลิกได้ตรงตำแหน่ง'), btSaved() ? null : ['ปรับเทียบ', () => ledOpen()], 15000);
  else if (d.pointer === 'touch' && was.pointer === 'check') toast('โหมด UHID ' + DIRECT, null, 6000);
  else if ((d.mouse === 'uhid' && was.mouse !== 'uhid') || (d.pointer === 'capture' && was.pointer !== 'capture')) toast('โหมด UHID ' + howNow(), null, 8000);
}

// ---- Bluetooth: this computer as the phone's mouse and keyboard ----

const btHere = host.platform !== 'win32';
const bt = { on: false, state: 'stopped', phone: null, busy: 0 };
const oldKey = () => lastReq?.udid || lastReq?.addr || '';
/** The phone itself: an Android has another name on Wi-Fi than on the cable, and the same serial. */
const phoneKey = () => (live?.serial && live.os === 'android' && live.mode !== 'aoa' ? 'adb:' + live.serial : live?.udid || oldKey());
const windowKey = () => phoneKey() + (live?.app ? '#' + live.app : '');
const btSaved = () => set.bt?.[phoneKey()] ?? set.bt?.[live?.udid] ?? set.bt?.[oldKey()];
function can(k) {
  const c = live?.caps || {};
  if ((k === 'touch' || k === 'multi') && uhid().mouse) { // a mouse knows no places and has one finger; led by measured steps it finds them
    const p = live.input.pointer;
    return (p === 'touch' && (k === 'touch' || !isAoa())) || (k === 'touch' && p === 'steps' && bt.on); // more than one finger over AOA is not certain
  }
  if (k === 'multi') return !!c.touch;
  if (k === 'audio') return !!c.audio || !!live?.sound;
  if (k === 'notes') return isDroid() && !isAoa() && !live?.app;
  if (k === 'air') return !!live && !isDroid() && !c.live && live.mode !== 'air';
  if (k === 'swap') return canMove();
  return !!c[k] || (bt.on && ['touch', 'keys', 'buttons', 'clipboard'].includes(k));
}
function showCaps() {
  for (const b of bar) if (b?.need) $('b-' + b.id).classList.toggle('off', !can(b.need));
  for (const b of bar) if (b?.need && live?.input?.buttons?.[NAMES[b.id]] === 'no') $('b-' + b.id).classList.add('off');
  $('b-mode').hidden = !isDroid(); $('b-mode').textContent = modeName(); $('b-mode').title = 'โหมดควบคุมที่ใช้อยู่: ' + modeSays() + (live ? ' · ' + stateOf(pointerNow()) : '');
  $('b-back').hidden = !isDroid(); $('b-bt').hidden = isDroid(); $('b-notify').hidden = !isDroid() || isAoa(); $('b-air').hidden = isDroid() || !!live?.caps.live || live?.mode === 'air'; badge(); $('b-sound').hidden = !can('audio');
  press('bt', bt.on); press('sound', soundOn());
  roomBar(); // which buttons this phone has
  if (live && frameSet().keys) layoutView();
}
function typeHint() { $('typeHint').textContent = isDroid() ? 'แตะช่องข้อความบนมือถือก่อน แล้วพิมพ์ที่นี่ได้ทุกภาษา' : live?.caps.clipboard ? 'แตะช่องข้อความบน iPhone ก่อน แล้วพิมพ์ที่นี่ได้ทุกภาษา' : 'แตะช่องข้อความบน iPhone ก่อน ผ่าน Bluetooth ส่งได้เฉพาะภาษาอังกฤษ และแป้นพิมพ์บน iPhone ต้องเป็น English (US)'; }
async function btStart(polite) {
  bt.on = false;
  if (!await host.bluetooth(true, polite)) return toast('Bluetooth กำลังควบคุมเครื่องในอีกหน้าต่าง', ['ย้ายมาที่นี่', () => btOpen()], 9000);
  return call('bt', { on: true, name: btSaved()?.phone || '' }).catch(e => { btShow(false); host.bluetooth(false); toast(e.message, null, 8000); });
}
// ---- a pointer that is led by measured steps: the iPhone's over Bluetooth, and Android's UHID mouse ----

const ledHere = () => (isDroid() ? live.input?.pointer === 'steps' : !!live && !live.caps.touch);
/** Screenshots of an iPhone stay upright when it is turned, and the user turns them; its pointer goes by what the user reads. */
const asShown = () => bt.on && !isDroid() && ledHere() && !!btSaved()?.curve && screen.codec === 3 && !screen.upright;
const aspectNow = () => (!screen.w ? 0 : screen.rot % 180 && !asShown() ? screen.h / screen.w : screen.w / screen.h);
let ledWide = null, shaping = 0;
const ledMode = curve => { ledWide = aspectNow() > 1; return call('btmode', { curve, aspect: aspectNow() }); };
/** The phone was turned: its steps are another share of the picture now, and where the pointer is has to be found again. */
async function reshape() {
  const curve = btSaved()?.curve;
  if (!bt.on || !ledHere() || !curve || (aspectNow() > 1) === ledWide) return;
  const run = ++shaping;
  bt.on = false; showCaps();
  try { await ledMode(curve); if (run === shaping && ledHere() && (isDroid() || bt.state === 'ready')) bt.on = true; } catch (e) { toast(e.message); }
  showCaps();
}
/** Android's: `on` when the core leads its mouse. It presses nothing before its steps were measured on this phone. */
async function ledSet(on) {
  bt.busy++; shaping++; input.pick = null; btShow(false);
  bt.on = false; bt.state = on ? 'ready' : 'stopped'; bt.phone = on ? 'uhid' : null;
  const run = bt.busy, p = btSaved();
  if (!on || !p?.curve) return;
  try { await ledMode(p.curve); if (run === bt.busy) { bt.on = true; showCaps(); pointerSays(); reshape(); } } catch (e) { toast(e.message); }
}
function ledOpen() {
  if (!ledHere() || !isDroid()) return;
  btShow(true);
  btPanel('ปรับเทียบจุดชี้ของ Android', ['เมาส์ UHID บอกได้แค่ว่าขยับไปเท่าไร Kajok จึงต้องวัดระยะก่อน ด้วยการคลิก 3 ครั้ง ระหว่างนี้จะไม่มีการกดอะไรบนมือถือ', 'วางมือถือแนวตั้ง และใช้สาย USB จะแม่นที่สุด ถ้าเปลี่ยนความเร็วเคอร์เซอร์หรือขนาดหน้าจอบน Android ภายหลัง ให้ปรับเทียบใหม่'],
    ['เริ่มปรับเทียบ', () => btTune(), 'main'], ['ใช้แบบจับเมาส์แทน', () => { btShow(false); setPointer('relative'); }], hide);
}
/** For the settings: measure again. */
function recalibrate() { if (isDroid()) return ledOpen(); if (bt.on) { btShow(true); btCheck(btSaved()?.curve ?? null); } else btOpen(); }
function setPointer(m) {
  put('pointer', m); const { pointer: _, ...rest } = launch; launch = rest;
  if (live && isDroid()) setInput(inputWanted()).then(() => pointerSays()); else pointerSays();
}

function btStop() {
  bt.busy++; input.pick = null; btShow(false);
  if (bt.state !== 'stopped' && !isDroid()) { call('bt', { on: false }).catch(() => {}); host.bluetooth(false); }
  bt.on = false; bt.state = 'stopped'; showCaps();
}
// The panel stands beside the picture: during calibration the whole picture has to be clickable.
function btShow(on) {
  if ($('bt').hidden === !on) return;
  $('bt').hidden = !on;
  if (screen.w && document.body.className === 'live') host.fit(screen.w, screen.h, sideOf(screen.w, screen.h), false, roomNow(screen.w, screen.h));
}
function btOpen() {
  if (!live || live.caps.touch) return toast('เครื่องนี้แตะผ่านสายได้อยู่แล้ว ไม่ต้องใช้ Bluetooth');
  btShow(true);
  if (bt.state === 'ready' && !bt.on) return; // in the middle of a test
  btDraw();
  if (bt.state === 'stopped') btStart();
}
async function btEvent(d) {
  if (!live || isDroid()) return;
  bt.state = d.state; bt.why = d.why; bt.phone = d.phone || null;
  const p = btSaved();
  if (d.state !== 'ready') {
    if (bt.on) toast('Bluetooth หลุด กำลังรอ iPhone ต่อกลับ');
    bt.on = false; bt.busy++; input.pick = null; showCaps();
    if (['denied', 'off', 'error'].includes(d.state) && live) btShow(true);
    return btDraw();
  }
  if (p?.phone === d.phone) { // this phone passed the pointer test before
    try { await ledMode(p.curve); bt.on = true; reshape(); showCaps(); btShow(false); toast('ควบคุมผ่าน Bluetooth พร้อมแล้ว'); } catch (e) { toast(e.message); }
    return;
  }
  btShow(true); btCheck(null);
}
function btPanel(title, body, ...acts) {
  $('toast').classList.remove('on'); // it would lie over the title
  $('bt').replaceChildren(el('h2', { textContent: title }), ...[].concat(body).map(b => (typeof b === 'string' ? el('p', { textContent: b }) : b)),
    el('div', { className: 'acts' }, ...acts.map(([t, f, c = 'quiet']) => el('button', { textContent: t, className: c, onclick: f }))));
}
const hide = ['ซ่อน', () => { btShow(false); $('screen').focus(); }], off = ['ปิด Bluetooth', () => btStop()], quit = ['ยกเลิก', () => { ledSet(true); $('screen').focus(); }];
function btDraw() {
  if ($('bt').hidden) return;
  if (bt.on && isDroid()) return btPanel('คลิกได้ตรงตำแหน่งแล้ว', 'คลิกคือแตะ ลากคือปัด และหมุนล้อคือเลื่อน จุดชี้ต้องเดินไปก่อนจึงช้ากว่าการแตะโดยตรงเล็กน้อย', ['ปรับจุดชี้ใหม่', () => btTune()], [...hide, 'main']);
  if (bt.on) return btPanel('ควบคุมผ่าน Bluetooth อยู่', 'คลิกคือแตะ ลากคือปัด หมุนล้อคือเลื่อน และพิมพ์จากคีย์บอร์ดได้เลย', ['ปรับจุดชี้ใหม่', () => btCheck(btSaved()?.curve ?? null)], off, [...hide, 'main']);
  const why = {
    denied: ['อนุญาต Bluetooth ให้ Kajok', 'ไปที่ การตั้งค่าระบบ → ความเป็นส่วนตัวและความปลอดภัย → Bluetooth แล้วเปิดสวิตช์ Kajok (อาจขึ้นชื่อว่า Krajok) จากนั้นกดลองอีกครั้ง'],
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
  if (isDroid() && !curve) return btTune(); // it has no positions of its own to try first
  const run = ++bt.busy, now = () => run === bt.busy;
  bt.on = false; showCaps();
  btPanel('กำลังทดสอบจุดชี้', 'รอสักครู่');
  try { await ledMode(curve); await call('bttest', { n: 3 }); } catch (e) { if (now()) btFail(e); return; }
  if (!now()) return;
  btPanel(isDroid() ? 'ปลายลูกศรอยู่กลางจอ Android ไหม' : 'วงกลมจุดชี้อยู่กลางจอ iPhone ไหม', isDroid() ? 'ดูบนภาพหรือที่ตัวเครื่องก็ได้ ลูกศรขยับเบา ๆ ให้ดูที่ปลายของลูกศร' : 'ดูที่ตัวเครื่องหรือบนภาพก็ได้ จุดชี้เป็นวงกลมเล็กที่ขยับเบา ๆ ไม่ใช่ปุ่มเมนูลอยของ AssistiveTouch',
    ['อยู่กลางจอ', async () => {
      if (!now()) return;
      set.bt = { ...set.bt, [phoneKey()]: { phone: bt.phone, curve } }; host.set('bt', set.bt);
      bt.on = true; showCaps(); btDraw();
      if (isDroid()) await ledMode(curve).catch(e => toast(e.message)); // from here on it is no test any more
    }, 'main'],
    ['ไม่อยู่กลางจอ', () => now() && btTune()], isDroid() ? quit : off);
}
async function btTune() {
  const run = ++bt.busy, now = () => run === bt.busy, p = [];
  bt.on = false; showCaps();
  try {
    for (let n = 0; n < 3; n++) {
      btPanel(`ปรับเทียบ ${n + 1} จาก 3`, 'จุดชี้กำลังขยับ รอสักครู่ ยังไม่ต้องคลิก');
      await call('bttest', { n });
      if (!now()) return;
      btPanel(`ปรับเทียบ ${n + 1} จาก 3`, isDroid() ? 'คลิกบนภาพให้ตรงปลายลูกศร ถ้าไม่เห็นในภาพ ให้ดูบนมือถือแล้วคลิกตำแหน่งเดียวกัน' : 'คลิกบนภาพให้ตรงกลางวงกลมจุดชี้ ถ้าไม่เห็นในภาพ ให้ดูบน iPhone แล้วคลิกตำแหน่งเดียวกัน', isDroid() ? quit : off);
      p.push(await new Promise(r => { input.pick = r; }));
      if (!now()) return;
    }
    const curve = await call('btmeasure', { p, aspect: aspectNow() });
    if (now()) btCheck(curve);
  } catch (e) { if (now()) btFail(e); }
}
function btFail(e) { btPanel('ทดสอบจุดชี้ไม่สำเร็จ', [e.message, isDroid() ? 'ตรวจว่าจอ Android เปิดอยู่ และความเร็วเคอร์เซอร์ไม่ได้ตั้งไว้สูงสุด' : 'ตรวจว่าเปิด AssistiveTouch อยู่ และ iPhone ไม่ได้ล็อก'], ['ปรับเทียบใหม่', () => btTune(), 'main'], ...(isDroid() ? [['ใช้แบบจับเมาส์แทน', () => { btShow(false); setPointer('relative'); }], quit] : [['ทดสอบใหม่', () => btCheck(null)], off])); }

// ---- screenshot and recording ----

let rec = null, starting = false;
async function shot() {
  if (!screen.first) return;
  try { await native.take(); } catch (e) { toast(e.message); return; }
  try { await capture(); } finally { native.give(); }
}
async function capture() {
  const pic = composer(false)?.draw($('screen')) ?? $('screen'); // in its frame, on a background, as chosen
  const b = await new Promise(r => pic.toBlob(r, 'image/png'));
  const small = thumb(pic), f = await host.png(await b.arrayBuffer());
  card(f, small, b);
}

// What was just captured: a small picture to drag into another program, or to click for a closer look.
function thumb(s = $('screen')) {
  const k = Math.min(1, 160 / Math.max(s.width, s.height)), c = el('canvas', { width: Math.max(1, Math.round(s.width * k)), height: Math.max(1, Math.round(s.height * k)) });
  c.getContext('2d').drawImage(s, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}
function draggable(img, f, small) {
  img.draggable = true; img.title = 'ลากไปวางในแอปอื่นได้';
  img.ondragstart = e => { e.preventDefault(); draggedOut(); host.drag(f, small); };
}
function card(f, small, picture) { // `picture` is missing for a recording
  const img = el('img', { src: small, alt: picture ? 'ภาพที่จับไว้' : 'วิดีโอที่อัดไว้' }), box = el('div', { className: 'shot' + (picture ? '' : ' video') });
  const gone = () => { clearTimeout(box.t); box.remove(); }, later = () => { clearTimeout(box.t); box.t = setTimeout(gone, 12000); };
  const x = el('button', { textContent: '×', onclick: gone }); x.setAttribute('aria-label', 'ปิดรูปย่อ');
  const open = el('button', { className: 'open', onclick: () => { if (picture) view(f, small, picture, gone); else { host.openFile(f); gone(); } } }, img);
  open.setAttribute('aria-label', picture ? 'ดูภาพที่จับไว้' : 'เปิดวิดีโอที่อัดไว้');
  draggable(img, f, small);
  box.onmouseenter = () => clearTimeout(box.t); box.onmouseleave = later;
  box.append(open, x); $('shots').append(box); later();
  while ($('shots').children.length > 3) $('shots').firstChild.remove();
}
function view(f, small, picture, gone) {
  const url = URL.createObjectURL(picture), img = $('viewImg'), d = $('picture');
  img.src = url; draggable(img, f, small); input.uncapture();
  $('viewCopy').onclick = async () => { await host.copyImage(f); toast('คัดลอกภาพแล้ว'); };
  $('viewShow').onclick = () => host.reveal(f);
  $('viewTrash').onclick = async () => { try { await host.trash(f); gone(); d.close(); toast('ย้ายภาพไปถังขยะแล้ว'); } catch (e) { toast('ลบภาพไม่ได้: ' + e.message); } };
  d.onclose = () => { URL.revokeObjectURL(url); img.removeAttribute('src'); if (live) $('screen').focus(); };
  d.showModal();
}
function untap() { sound.close(); if (live) call('tap', { on: false }).catch(() => {}); }
async function startRec() {
  if (rec || starting || !screen.first) return;
  starting = true;
  const own = !!live?.sound; let tap = false; // what comes over the cable is played by the core: the recording asks for it too
  try { if (own) tap = await call('tap', { on: true }).then(() => true, e => { toast(e.message, null, 9000); return false; }); if (tap && live) { sound.start(true); await Promise.race([sound.ctx.resume(), new Promise(r => setTimeout(r, 1500))]); } await native.take(); } catch (e) { if (tap) untap(); toast(e.message); return; } finally { starting = false; }
  if (!live) return native.give(true); // left meanwhile
  const track = tap || live.stream?.audio ? sound.track() : null;
  const type = [...(track ? ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1.640033,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus'] : []), 'video/mp4;codecs=avc1.640033', 'video/mp4;codecs=avc1.42E033', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
  const comp = composer(true); // in a frame: each shown picture is drawn again, from the one decoder
  if (comp) { comp.draw($('screen')); screen.onPaint = () => comp.draw($('screen')); }
  const r = rec = { tap, chain: Promise.resolve(), src: comp?.canvas ?? $('screen') };
  r.stream = r.src.captureStream(60);
  if (track) r.stream.addTrack(track);
  try {
    r.id = await host.recOpen(type.startsWith('video/mp4') ? 'mp4' : 'webm');
    r.mr = new MediaRecorder(r.stream, { mimeType: type, videoBitsPerSecond: 14e6 });
    r.mr.ondataavailable = e => { if (e.data.size) r.chain = r.chain.then(async () => host.recData(r.id, await e.data.arrayBuffer())).catch(x => toast('เขียนไฟล์วิดีโอไม่ได้: ' + x.message)); };
    r.mr.start(1000); screen.repaint();
    r.still = setInterval(() => screen.repaint(), 200); // a phone whose picture stands still sends none, and the recorder would have nothing
    r.t0 = Date.now(); press('rec', true);
  } catch (e) { clearInterval(r.still); rec = null; screen.onPaint = null; sound.untrack(); if (tap) untap(); if (r.id) host.recClose(r.id); native.give(); toast('อัดหน้าจอไม่ได้: ' + e.message); }
}
async function stopRec() {
  const r = rec;
  if (!r?.mr) return;
  rec = null; press('rec', false); r.small = thumb(r.src);
  // WebKit throws away the last second when it is stopped while it hands over a part: that part is waited for, and the stop comes in the quiet after it
  if (r.mr.state === 'recording') {
    let at = 0; r.mr.addEventListener('dataavailable', () => { at = performance.now(); }); r.mr.requestData();
    for (let i = 0; i < 60 && r.mr.state === 'recording' && !(at && performance.now() - at > 120); i++) await new Promise(ok => setTimeout(ok, 25));
  }
  if (r.mr.state !== 'inactive') await new Promise(ok => { r.mr.onstop = ok; setTimeout(ok, 5000); r.mr.stop(); }); // it ends by itself when its picture does, and then says nothing more
  clearInterval(r.still); if (!rec) screen.onPaint = null;
  native.give();
  await r.chain;
  r.stream.getTracks().forEach(t => t.stop()); sound.untrack(); if (r.tap && !rec) untap();
  const f = await host.recClose(r.id);
  if (r.small) card(f, r.small);
  toast('บันทึกวิดีโอแล้ว', ['เปิดโฟลเดอร์', () => host.reveal(f)]);
}

// ---- toolbar ----

const I = {
  more: '<rect x="2.5" y="6" width="11" height="11" rx="2"/><path d="M7 3.500A1.500 1.500 0 0 1 8.500 2.500h7A2 2 0 0 1 17.500 4.500v7a1.500 1.500 0 0 1-1 1.500M8 9v5M5.500 11.500h5"/>',
  back: '<path d="M12.500 4 6.500 10l6 6"/>',
  bt: '<path d="m5 6 10 8-5 4V2l5 4L5 14"/>',
  list: '<rect x="3" y="3" width="5.5" height="5.5" rx="1.4"/><rect x="11.5" y="3" width="5.5" height="5.5" rx="1.4"/><rect x="3" y="11.5" width="5.5" height="5.5" rx="1.4"/><path d="M14.200 11.500v5.500M11.500 14.200H17"/>',
  home: '<circle cx="10" cy="10" r="7.5"/><rect x="7.3" y="7.3" width="5.4" height="5.4" rx="1.2"/>', apps: '<rect x="2.5" y="5" width="8" height="12" rx="1.8"/><path d="M13 4.5h2.7A1.8 1.8 0 0 1 17.5 6.300v8.400a1.8 1.8 0 0 1-1.8 1.800H13"/>',
  lock: '<path d="M10 2.500v7M6 5a6.7 6.7 0 1 0 8 0"/>', still: '<path d="M2 10s3-5.500 8-5.500S18 10 18 10s-3 5.500-8 5.500S2 10 2 10z"/><circle cx="10" cy="10" r="2.300"/>', dark: '<rect x="5" y="2.500" width="10" height="15" rx="2"/><path d="M8 7.500a3 3 0 1 0 4 3.800A3.300 3.300 0 0 1 8 7.500z" fill="currentColor"/>',
  wake: '<rect x="5" y="2.500" width="10" height="15" rx="2"/><circle cx="10" cy="10" r="2"/><path d="M10 5.500v1M10 13.500v1M6.500 10h1M12.500 10h1"/>', up: '<path d="M3 8v4h2.500L9.5 15.500v-11L5.5 8zM15 7.500v5M12.5 10h5"/>', down: '<path d="M3 8v4h2.500L9.5 15.500v-11L5.5 8zM12.5 10h5"/>',
  turn: '<rect x="3" y="8" width="8" height="9.5" rx="1.5"/><path d="M9 3h4a4 4 0 0 1 4 4v3M14.8 8 17 10.3 19.2 8"/>', type: '<rect x="1.8" y="4.5" width="16.4" height="11" rx="2"/><path d="M5 8h.01M8.3 8h.01M11.7 8h.01M15 8h.01M6 12h8"/>',
  sound: '<path d="M3 8v4h2.500L9.5 15.500v-11L5.5 8zM12.500 7.500a3.500 3.500 0 0 1 0 5M14.800 5a7 7 0 0 1 0 10"/>',
  notify: '<path d="M5 14V9a5 5 0 0 1 10 0v5l1.500 1.500h-13zM8.300 17.500a1.900 1.900 0 0 0 3.400 0"/>',
  view: '<path d="M3 5.500h6M13 5.500h4M3 10h2M9 10h8M3 14.500h8M15 14.500h2"/><circle cx="11" cy="5.500" r="1.800"/><circle cx="7" cy="10" r="1.800"/><circle cx="13" cy="14.500" r="1.800"/>',
  min: '<path d="M5 14h10"/>', close: '<path d="m5.500 5.500 9 9M14.500 5.500l-9 9"/>',
  shot: '<path d="M2.5 7.500A1.5 1.5 0 0 1 4 6h2l1.5-2h5L14 6h2a1.5 1.5 0 0 1 1.5 1.500v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.500z"/><circle cx="10" cy="10.8" r="2.8"/>',
  rec: '<circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="3" fill="currentColor"/>', game: '<path d="M6 6h8a4.5 4.5 0 0 1 4.4 5.300l-.4 2.200a2 2 0 0 1-3.5.9L13 12.500H7l-1.5 1.900a2 2 0 0 1-3.5-.9l-.4-2.200A4.5 4.5 0 0 1 6 6zM6.5 8v3M5 9.500h3M13.5 9.500h.01"/>',
  edit: '<path d="m4 16 .8-3.500L13 4.300a1.6 1.6 0 0 1 2.3 0l.4.4a1.6 1.6 0 0 1 0 2.300L7.5 15.200z"/>', air: '<path d="M5 14.500H4A1.5 1.5 0 0 1 2.5 13V5.500A1.5 1.5 0 0 1 4 4h12a1.5 1.5 0 0 1 1.5 1.500V13a1.5 1.5 0 0 1-1.5 1.500h-1M10 11.500l4 5H6z"/>',
  files: '<path d="M2.500 6A1.500 1.500 0 0 1 4 4.500h3.500L9.300 6.500H16A1.500 1.500 0 0 1 17.500 8v6.500A1.500 1.500 0 0 1 16 16H4a1.500 1.500 0 0 1-1.500-1.500z"/>',
  group: '<rect x="2.500" y="5" width="6" height="10" rx="1.300"/><rect x="11.500" y="5" width="6" height="10" rx="1.300"/><path d="M8.500 10h3"/>', term: '<path d="m4 5 5 5-5 5M10.500 15.500H16"/>', cmd: '<rect x="2.500" y="4" width="15" height="12" rx="2"/><path d="m5.500 8 2.500 2-2.500 2M10 12.500h4"/>',
  gear: '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.500v2.200M10 15.300v2.200M2.500 10h2.200M15.300 10h2.200M4.700 4.700l1.550 1.550M13.750 13.750l1.550 1.550M15.300 4.700l-1.550 1.550M6.250 13.750 4.700 15.300"/><circle cx="10" cy="10" r="5.2"/>',
  swap: '<path d="M3 7h12M12 4l3 3-3 3M17 13H5M8 10l-3 3 3 3"/>',
  menu: '<circle cx="4.500" cy="10" r="1.300" fill="currentColor"/><circle cx="10" cy="10" r="1.300" fill="currentColor"/><circle cx="15.500" cy="10" r="1.300" fill="currentColor"/>',
  full: '<path d="M3 7.500V3h4.500M12.5 3H17v4.500M17 12.500V17h-4.500M7.5 17H3v-4.5"/>', out: '<path d="M12 6V4.500A1.5 1.5 0 0 0 10.5 3h-6A1.5 1.5 0 0 0 3 4.500v11A1.5 1.5 0 0 0 4.5 17h6a1.5 1.5 0 0 0 1.5-1.500V14M8 10h9.500M15 7.500l2.5 2.5-2.5 2.5"/>',
};
const btn = name => () => (name !== 'lock' && relay({ button: name }), call('button', { name })).catch(e => toast(e.message + (e.code === 'nobutton' && ['back', 'home', 'switcher'].includes(name) ? ' จับเมาส์แล้วใช้แถบนำทางหรือลากจากขอบจอของ Android แทน' : '')));
const NAMES = { back: 'back', home: 'home', apps: 'switcher', lock: 'lock', up: 'volumeUp', down: 'volumeDown' };
const bar = [
  ['back', 'ย้อนกลับ', btn('back'), 'KeyB', 'back'], ['home', 'หน้าโฮม', btn('home'), 'KeyH', 'buttons'], ['apps', 'สลับแอป', btn('switcher'), 'KeyA', 'buttons'], ['lock', 'ล็อกหรือปลุกหน้าจอ', btn('lock'), 'KeyL', 'buttons'], ['dark', 'ปิดหน้าจอมือถือ ยังเห็นภาพ', () => toggleDark(), null, 'power'], ['wake', 'ปลุกหน้าจอมือถือ', () => wake(), null, 'power'],
  ['up', 'เพิ่มเสียง', btn('volumeUp'), null, 'buttons'], ['down', 'ลดเสียง', btn('volumeDown'), null, 'buttons'], ['sound', 'เสียงที่คอมพิวเตอร์', () => toggleSound(), 'KeyX', 'audio'], ['turn', 'หมุนภาพ', () => { input.release(); screen.turn = (screen.turn + 90) % 360; screen.repaint(); }, 'KeyO'], ['view', 'ภาพและหน้าต่าง', () => viewOpen(), 'KeyJ'], 0,
  ['list', 'แอปในเครื่อง', () => appList(), 'KeyP'], ['notify', 'การแจ้งเตือนบนคอมพิวเตอร์', () => notifyOn(!set.notify), null, 'notes'], ['type', 'พิมพ์ข้อความ', () => typeHint() || ask('typing', () => { const t = $('typeText').value; $('typeText').value = ''; if (t) sendText(t); }), 'KeyT', 'clipboard'],
  ['shot', 'จับภาพหน้าจอ', () => shot(), 'KeyS'], ['rec', 'อัดหน้าจอ', () => (rec ? stopRec().then(() => { if (set.muted && live?.stream?.audio && !rec) soundBack(); }) : startRec()), 'KeyR'], 0,
  ['still', 'ดูอย่างเดียว ไม่ควบคุม', () => setStill(!input.still)], ['game', 'โหมดเกม: ใช้คีย์บอร์ดแทนปุ่มบนจอ', () => setGame(!input.game), 'KeyG', 'multi'], ['edit', 'วางปุ่มเกม', () => edit(!input.editing), 'KeyE', 'multi'],
  ['group', 'ควบคุมทุกเครื่องพร้อมกัน', () => lead()], ['files', 'ไฟล์ในมือถือ', () => filesOpen(), null, 'files'], ['cmd', 'คำสั่ง ADB', () => shellOpen(), null, 'shell'], ['term', 'เทอร์มินัล', () => paneToggle()],
  ['bt', 'ควบคุมผ่าน Bluetooth', () => btOpen(), 'KeyU'], ['air', 'ภาพ 60 FPS ผ่าน AirPlay', () => airplay(), null, 'air'], ['swap', 'สลับการเชื่อมต่อ', () => moveTo(otherWay(live.way)), null, 'swap'], 0,
  ['more', 'เปิดอีกเครื่องในหน้าต่างใหม่', () => host.newWindow(), 'KeyN'], ['full', 'เต็มจอ', () => host.fullscreen(), 'KeyF'], ['gear', 'ตั้งค่า', () => openSettings()], ['out', 'ตัดการเชื่อมต่อ', () => leave(), 'KeyD'],
].map(b => b && ({ id: b[0], label: b[1], run: b[2], code: b[3], need: b[4] }));
function use(b) { if (b.need && !can(b.need)) unsupported(b.label); else b.run(); }
// What is used all the time stays in the bar; the rest is one click away in “More”, with its keys as before. Between the two are
// those of ROOM, the first ones first: in the bar while the window has the room, and at the top of the menu when it has not.
const MAIN = ['back', 'home', 'apps', 'lock', 0, 'room', 'list', 'type', 'shot', 'rec', 0, 'view', 'menu', 0, 'out'];
const ROOM = [['up', 'down'], ['turn'], ['full']];
const MENU = [['group', ...ROOM.flat()], ['sound', 'notify', 'still', 'dark', 'wake'], ['game', 'edit'], ['files', 'bt', 'air', 'swap', 'cmd', 'term'], ['more', 'gear']];
const SWITCHES = ['sound', 'notify', 'still', 'dark', 'game', 'air', 'group', 'term'], AGAIN = ['up', 'down']; // on or off; and what is pressed more than once in a row
const keyOf = b => (b.code ? (mac ? '⌘⇧' : 'Ctrl+Shift+') + b.code.slice(3) : '');
const svg = id => `<svg viewBox="0 0 20 20" aria-hidden="true">${I[id]}</svg>`;
const after = () => { if (!document.querySelector('dialog[open]')) $('screen').focus(); };
for (const id of MAIN) {
  if (!id) { $('bar').append(el('hr')); continue; }
  if (id === 'room') { $('bar').append(el('hr', { id: 'roomEnd', hidden: true })); continue; }
  if (id === 'menu') {
    // the press itself closes an open menu, before the click comes: that click must not open it again
    let was = false;
    const x = el('button', { id: 'b-menu', title: 'เพิ่มเติม', onpointerdown: () => { was = $('moreMenu').matches(':popover-open'); }, onclick: () => { $('moreMenu').togglePopover(!was && !$('moreMenu').matches(':popover-open')); was = false; } });
    x.setAttribute('aria-label', 'เพิ่มเติม'); x.setAttribute('aria-haspopup', 'menu'); x.innerHTML = svg('menu');
    $('bar').append(x); continue;
  }
  const b = bar.find(x => x?.id === id), x = el('button', { id: 'b-' + id, title: b.label + (b.code ? ` (${keyOf(b)})` : ''), onclick: () => { use(b); after(); } });
  x.setAttribute('aria-label', b.label); x.innerHTML = svg(id);
  if (id === 'rec') x.className = 'rec';
  $('bar').append(x);
}
MENU.forEach(group => {
  const box = el('div', { className: 'grp', role: 'group' });
  $('moreMenu').append(box);
  for (const id of group) {
    const b = bar.find(x => x?.id === id), x = el('button', { id: 'b-' + id, type: 'button', role: 'menuitem', onclick: () => {
      if (AGAIN.includes(id) && $('moreMenu').contains(x)) return use(b); // the menu stays for the next press
      $('moreMenu').hidePopover(); use(b); after();
    } });
    x.innerHTML = svg(id); x.append(el('span', { textContent: b.label }), el('kbd', { textContent: keyOf(b) }));
    if (SWITCHES.includes(id)) { x.setAttribute('role', 'menuitemcheckbox'); x.append(el('i')); }
    box.append(x);
  }
});
/** Puts those of ROOM where there is room for them: a bar at a side does not scroll for them, and one at the top or bottom takes no other row. */
function roomBar() {
  const box = $('bar'), home = $('moreMenu').firstElementChild, end = $('roomEnd'), row = ['top', 'bottom'].includes(barSide());
  if (!box.clientHeight) return; // no phone is open, or the window is the small one
  const put = (ids, up) => { for (const id of ids) {
    const x = $('b-' + id), b = bar.find(y => y?.id === id);
    if (up) { end.before(x); x.title = b.label + (b.code ? ` (${keyOf(b)})` : ''); x.setAttribute('aria-label', b.label); x.removeAttribute('role'); }
    else { x.removeAttribute('title'); x.removeAttribute('aria-label'); x.setAttribute('role', SWITCHES.includes(id) ? 'menuitemcheckbox' : 'menuitem'); }
  } end.hidden = !end.previousElementSibling.matches('button'); };
  const had = document.activeElement, all = ['group', ...ROOM.flat()], rooms = elsewhere.length && !live?.app ? [['group'], ...ROOM] : ROOM; // with another phone open, controlling both is at hand
  home.append(...all.map(id => $('b-' + id))); put(all, false);
  const base = box.offsetHeight; box.style.paddingBottom = row ? '' : '26px'; // the time of a recording comes under the FPS
  for (const ids of rooms) {
    put(ids, true);
    if (row ? box.offsetHeight <= base : box.scrollHeight <= box.clientHeight) continue;
    home.prepend(...ids.map(id => $('b-' + id))); put(ids, false); break;
  }
  box.style.paddingBottom = '';
  // in the menu they keep their order, whatever went up
  home.append(...all.map(id => $('b-' + id)).filter(x => home.contains(x)));
  if (had !== document.activeElement && had?.isConnected) had.focus();
}
new ResizeObserver(() => roomBar()).observe($('live'));
$('moreMenu').addEventListener('toggle', e => {
  const open = e.newState === 'open', m = $('moreMenu'), r = $('b-menu').getBoundingClientRect();
  $('b-menu').setAttribute('aria-expanded', String(open));
  if (!open) return;
  input.release(); // nothing stays pressed while the menu has the keys
  // beside the button, on the side away from the edge the bar is at
  const s = barSide(), st = m.style; st.left = st.right = st.top = st.bottom = 'auto';
  if (s === 'right' || s === 'left') {
    Object.assign(st, s === 'right' ? { right: innerWidth - r.left + 6 + 'px', maxWidth: Math.max(200, r.left - 12) + 'px' } : { left: r.right + 6 + 'px', maxWidth: Math.max(200, innerWidth - r.right - 12) + 'px' });
    st.maxHeight = innerHeight - 12 + 'px'; st.overflowY = 'auto'; // a low window: it scrolls
    st.top = Math.max(6, Math.min(r.top - 8, innerHeight - m.offsetHeight - 6)) + 'px';
  } else {
    st.maxWidth = innerWidth - 12 + 'px'; st.maxHeight = (s === 'top' ? innerHeight - r.bottom : r.top) - 12 + 'px'; st.overflowY = 'auto';
    st.left = Math.max(6, Math.min(r.left - 8, innerWidth - m.offsetWidth - 6)) + 'px';
    if (s === 'top') st.top = r.bottom + 6 + 'px'; else st.bottom = innerHeight - r.top + 6 + 'px';
  }
});
/** Which phone the window shows: for the other windows and the window's title, and in the strip that a glass window has in its place. */
function titled(id, name, key) { $('drag').textContent = id && name || ''; host.phone(id, name, key); }
const icon = (id, label, run) => { const x = el('button', { type: 'button', title: label, onclick: run }); x.setAttribute('aria-label', label); x.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true">${I[id]}</svg>`; return x; };
for (const id of SWITCHES) press(id, false);
$('bar').append(el('button', { id: 'b-way', hidden: true, onclick: () => diagnose() }), el('button', { id: 'b-mode', hidden: true, onclick: () => openSettings('control', true) }), el('div', { id: 'fps' }));
if (await host.inset()) root.add('inset'); // the page draws the strip that holds the window's buttons
if (await host.bare()) { // a window without a frame has no buttons of its own
  root.add('bare');
  for (const to of [$('bar'), $('edge')]) to.append(icon('min', 'ย่อหน้าต่าง', () => host.minimize()), icon('close', 'ปิดหน้าต่าง', () => host.close()));
}
function press(id, on) {
  const x = $('b-' + id); x?.setAttribute('aria-pressed', String(on));
  if (SWITCHES.includes(id)) x.setAttribute('aria-checked', String(on));
  $('b-menu')?.classList.toggle('lit', ['still', 'game'].some(k => $('b-' + k)?.getAttribute('aria-pressed') === 'true')); // the mouse and keys do something else now
}
setInterval(() => {
  const n = screen.shown; screen.shown = 0;
  if (!live) return;
  screen.check(); viewInfo();
  const s = rec?.t0 ? Math.floor((Date.now() - rec.t0) / 1000) : -1;
  $('fps').replaceChildren(el('b', { textContent: n }), 'FPS', ...(s >= 0 ? [el('div', { textContent: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` })] : []));
}, 1000);

async function airplay() {
  const isOn = $('b-air').getAttribute('aria-pressed') === 'true';
  try { await call('airplay', { on: !isOn, name: number > 1 ? `Kajok ${number}` : 'Kajok', on2: number > 1, mute: !!set.muted, text: set.uxplay || '' }); } catch (e) {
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
/** View only: the picture, without a click or a key reaching the phone by mistake, as when it is shown to others. The bar's buttons still work. */
function setStill(on) {
  input.release(); input.uncapture(); pads.stop();
  input.still = on; press('still', on); groupAgain();
  toast(on ? 'ดูอย่างเดียว คลิกและพิมพ์จะไม่ถึงมือถือ ปุ่มบนแถบยังใช้ได้' : 'ควบคุมได้ตามเดิม');
}
function setGame(on) {
  if (on && !layout.length) { edit(true); return; }
  const was = !!input.game; input.setGame(on ? layout : null); press('game', on); placeKeys();
  if (was !== on && live) powerGame(on);
  if (on && layout.some(c => c.type === 'look')) toast('กด ` เพื่อล็อกเมาส์และหันกล้อง', null, 6000);
}
function edit(on) {
  if (on) input.uncapture();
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
new ResizeObserver(() => layoutView()).observe($('stageBox'));

// ---- dialogs ----

function ask(id, ok) {
  const d = $(id); input.uncapture();
  d.returnValue = ''; d.onclose = () => { if (d.returnValue === 'ok') ok(); if (live) $('screen').focus(); };
  d.showModal();
}
// What a button of the bar opens is closed by a press beside it too, as the menu is. Not where something is under way: pairing, an address.
for (const id of ['view', 'apps', 'shell', 'phoneFiles', 'typing', 'picture', 'diag']) {
  const d = $(id), beside = e => { const r = d.getBoundingClientRect(); return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
  let began = false; // not when text was being marked and the mouse was let go outside
  d.addEventListener('pointerdown', e => { began = beside(e); });
  d.addEventListener('click', e => { if (began && beside(e)) d.close(); began = false; });
}
$('cancel').onclick = () => call('disconnect').catch(() => {});
$('byAddress').onclick = () => { $('addr').value = set.addr || ''; ask('address', () => { const a = $('addr').value.trim(); if (!a) return; set.addr = a; host.set('addr', a); connect({ addr: a }); }); };
for (const id of ['address']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $(id).close('ok'); } });
// ---- settings ----

const put = (k, v) => { if (set[k] !== v) host.set(k, set[k] = v); };
const tabs = [...document.querySelectorAll('#tabs [role=tab]')], panelOf = t => $('t-' + t.dataset.tab);
function showTab(name) {
  const t = tabs.find(t => t.dataset.tab === name && !t.hidden) ?? tabs.find(t => !t.hidden);
  for (const x of tabs) { x.setAttribute('aria-selected', String(x === t)); x.tabIndex = x === t ? 0 : -1; panelOf(x).hidden = x !== t; }
  $('panels').scrollTop = 0; t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
/** A tab that has nothing for the phone that is open is not there. */
const trimTabs = () => { for (const t of tabs) t.hidden = ![...panelOf(t).children].some(s => !s.hidden); };
const tabNow = () => tabs.find(t => t.getAttribute('aria-selected') === 'true')?.dataset.tab;
for (const t of tabs) t.onclick = () => showTab(t.dataset.tab);
$('tabs').onkeydown = e => {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key], l = tabs.filter(t => !t.hidden); if (!step) return;
  e.preventDefault(); const t = l[(l.findIndex(t => t.dataset.tab === tabNow()) + step + l.length) % l.length]; showTab(t.dataset.tab); t.focus();
};
/** `tab`: which one to show, else the one shown last. `more`: with its advanced part open. */
async function openSettings(tab, more) {
  if (document.querySelector('dialog[open]')) return;
  input.uncapture();
  // with a phone open, only what is for its kind; the rest is one click away
  const only = live ? (isDroid() ? ['sIos'] : ['sConn', 'sDroid', 'sPointer', 'sPower']) : [];
  for (const id of ['sIos', 'sConn', 'sDroid', 'sPointer', 'sPower']) $(id).hidden = only.includes(id);
  powerSays();
  $('sOthers').hidden = !only.length;
  $('sAll').onclick = () => { for (const id of only) $(id).hidden = false; $('sOthers').hidden = true; trimTabs(); };
  $('sMore').open = !!more || !!launch.keyboard || !!launch.mouse || !!launch.pointer || (MODES[set.input] ? set.input : 'sdk') !== 'sdk'; $('fMoreAdb').open = !!set.adb; // what is not as usual is in sight
  trimTabs(); showTab(typeof tab === 'string' ? tab : tabNow());
  document.querySelector(`[name=source][value=${set.source === 'air' ? 'air' : 'usb'}]`).checked = true;
  $('sUx').value = set.uxplay || ''; $('sAgain').checked = !!set.reconnect; $('sUpdates').checked = set.updates !== false; $('sLang').value = set.lang || ''; $('sBare').checked = !!set.borderless; $('sGlass').checked = set.glass !== false; $('sNative').checked = !!set.native; $('sAi').checked = !!set.ai;
  $('sScroll').value = set.scroll || 1; speedSays(); sourceSays();
  $('droidSays').textContent = isAoa() ? `กำลังเปิด ${lastName} ผ่าน USB Companion โหมดควบคุมด้านล่างใช้กับ adb เท่านั้น` : isDroid() ? `กำลังเปิด ${lastName} ผ่าน${live.way === 'wifi' ? ' WiFi' : 'สาย USB'}` : 'ภาพและการแตะใช้ scrcpy ผ่าน adb ไม่ติดตั้งแอปบนมือถือ';
  document.querySelector(`[name=mode][value=${MODES[set.input] ? set.input : 'sdk'}]`).checked = true; modeNote(); pointerSays(true);
  document.querySelector(`[name=conn][value=${connMode()}]`).checked = true; connSays(); $('apkCode').replaceChildren();
  $('sBt').hidden = !btHere || !live || isDroid() || !!live.caps.touch;
  $('ctlSays').textContent = !btHere && !live?.caps.touch ? 'บน Windows แตะ iPhone ได้ตั้งแต่ iOS 27 ขึ้นไป' : isDroid() ? 'กำลังเปิด Android อยู่ ส่วนนี้มีผลเมื่อเชื่อมต่อ iPhone'
    : !live ? 'iOS 27 แตะผ่านสายได้ทันที ส่วน iOS 16–26 แตะผ่าน Bluetooth ตั้งค่าได้หลังเชื่อมต่อ iPhone'
      : live.caps.touch ? `iOS ${live.ios} แตะและพิมพ์ผ่านสายได้ทันที` : bt.on ? 'แตะผ่าน Bluetooth ได้แล้ว' : `iOS ${live.ios} แตะผ่านสายไม่ได้ ต้องตั้งค่า Bluetooth ก่อน`;
  $('settings').onclose = () => { put('uxplay', $('sUx').value.trim()); if (live) $('screen').focus(); };
  $('settings').showModal(); $('settings').focus(); // not its first tab, which would get a ring that nobody asked for
  aiSays();
  const [a, c] = await Promise.all([host.about(), call('about').catch(() => null)]);
  pathsSay(c);
  $('sVerText').textContent = 'Kajok ' + a.version; $('sDev').textContent = a.devName; $('sCam').hidden = !['denied', 'restricted'].includes(a.camera);
  $('usbSays').textContent = c && !c.usbLive ? 'ภาพนิ่งต่อเนื่อง ส่วน iOS 27 เป็นภาพสด' : 'ภาพสด 60 FPS ไม่ต้องเปิดสะท้อนหน้าจอบน iPhone' + ($('sCam').hidden ? '' : ' ตอนนี้ Mac ยังไม่อนุญาตกล้อง จึงได้แค่ภาพนิ่ง');
  facts = c ? [['adb', c.adb || (c.adbOn ? 'ใช้ตัวที่โปรแกรมอื่นเปิดไว้' : 'ไม่พบ ให้ติดตั้ง Android platform-tools')], ['scrcpy server', c.scrcpy]] : []; drawFacts();
}
const modeNote = () => {
  const l = [['mouse'], ['keyboard'], ['pointer', 'pointer-mode']].filter(([k]) => launch[k]).map(([k, n = k]) => `--${n}=${launch[k]}`).join(' ');
  $('modeSays').textContent = l ? `ครั้งนี้เปิดมาด้วย ${l} จึงใช้ค่านั้นแทน เลือกใหม่ที่นี่เพื่อเปลี่ยน` : '';
};
let facts = [];
function drawFacts() { $('droidFacts').replaceChildren(...[...facts, ...inputFacts()].flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })])); }
function inputFacts() {
  if (!isDroid()) return [];
  const b = live.input?.buttons, names = { back: 'ย้อนกลับ', home: 'โฮม', switcher: 'สลับแอป', volumeUp: 'เพิ่มเสียง', volumeDown: 'ลดเสียง', lock: 'ล็อก' };
  const of = f => Object.keys(names).filter(k => f(b[k])).map(k => names[k]).join(', '), no = b && of(w => w === 'no');
  return [['ใช้อยู่ตอนนี้', modeSays()], ...(modeName() === 'SDK' ? [] : [['ปุ่มผ่าน UHID', !b ? 'ยังตรวจกับ Android ไม่ได้' : [of(w => w !== 'no') && 'Android รู้จัก ' + of(w => w !== 'no'), no && 'ไม่รองรับ ' + no].filter(Boolean).join(' · ')]])];
}
for (const x of document.querySelectorAll('[name=mode]')) x.onchange = () => {
  put('input', x.value); launch = launch.pointer ? { pointer: launch.pointer } : {}; modeNote();
  if (live && isDroid()) setInput(inputWanted());
};
const connSays = () => { const aoa = connMode() === 'aoa', win = host.platform === 'win32'; $('aoaHelp').hidden = !aoa || win; $('aoaWin').hidden = !aoa || !win; };
for (const x of document.querySelectorAll('[name=conn]')) x.onchange = () => { put('conn', x.value); connSays(); shownDevices = ''; if (!live) refresh(); };
$('apkGet').onclick = () => host.link('apk');
$('apkQr').onclick = () => apkQr($('apkCode'));
for (const x of document.querySelectorAll('[name=pointer]')) x.onchange = () => { setPointer(x.value); modeNote(); };
/** What the mouse does on the phone that is open. SDK, CoreDevice and Bluetooth go to places in either mode. */
function pointerSays(now) {
  if (!now && !$('settings').open) return;
  document.querySelector(`[name=pointer][value=${launch.pointer || (set.pointer === 'direct' ? 'direct' : 'relative')}]`).checked = true;
  const p = pointerNow(), known = { exact: 'ตรงตำแหน่ง', calibrated: 'ตามที่ปรับเทียบไว้', none: '' };
  $('ptState').textContent = p ? stateOf(p) : 'ยังไม่ได้เชื่อมต่อ'; $('ptState').className = !p ? '' : p.state === 'active' ? 'good' : 'bad';
  $('ptSays').textContent = !p ? 'มีผลกับ Android ในโหมด UHID ส่วนโหมดอื่นคลิกได้ตรงตำแหน่งอยู่แล้ว' : p.state === 'unsupported' ? 'เครื่องนี้ยังแตะจากคอมพิวเตอร์นี้ไม่ได้'
    : [PROVIDERS[p.provider], known[p.precision], p.gestures.includes('multi') ? 'หลายนิ้วได้' : p.gestures.length ? 'นิ้วเดียว' : '', !p.capture && !/^(uhid|aoa)-/.test(p.provider) ? 'คลิกได้ตรงตำแหน่งในทั้งสองแบบ' : ''].filter(Boolean).join(' · ');
  $('ptCal').hidden = !p?.calibration; $('ptCal').textContent = bt.on ? 'ปรับเทียบจุดชี้ใหม่' : isDroid() ? 'ปรับเทียบจุดชี้' : 'ตั้งค่าการแตะผ่าน Bluetooth';
}
$('ptCal').onclick = () => { $('settings').close(); recalibrate(); };
const speedSays = () => { $('oScroll').textContent = `${+$('sScroll').value}×`; }, sourceSays = () => { $('uxRow').hidden = document.querySelector('[name=source]:checked').value !== 'air'; };
$('openSettings').onclick = () => openSettings(); host.onOpenSettings(() => openSettings());
$('sScroll').oninput = () => { speedSays(); set.scroll = +$('sScroll').value; }; $('sScroll').onchange = () => host.set('scroll', set.scroll);
$('sAgain').onchange = e => put('reconnect', e.target.checked);
$('sUpdates').onchange = e => put('updates', e.target.checked);
$('sLang').onchange = async e => { put('lang', e.target.value); setLang(await host.lang()); };
$('sBare').onchange = e => put('borderless', e.target.checked);
$('sGlass').onchange = e => { put('glass', e.target.checked); glassSays(); };
$('sNative').onchange = e => { put('native', e.target.checked); native.use(set.native); };
$('sAi').onchange = e => { put('ai', e.target.checked); aiSays(); };
for (const r of document.querySelectorAll('[name=source]')) r.onchange = () => { put('source', r.value); sourceSays(); if (live && !isDroid()) $('ctlSays').textContent = 'ใช้ทางรับภาพใหม่เมื่อเชื่อมต่อครั้งถัดไป'; };
$('sBt').onclick = () => { $('settings').close(); btOpen(); };
$('sCam').onclick = () => host.link('camera');

host.onCoreRestart(open);
host.onCaptureLost(() => input.uncapture());
host.onPhones((p, keys) => { elsewhere = p; roomBar(); if (!live) refresh(); else powerPeers(keys); });
let glassy = false; const clear = matchMedia('(prefers-reduced-transparency: reduce)');
function glassSays() { root.toggle('glass', glassy && set.glass !== false && !clear.matches); } // when the system asks for less transparency, the system's glass turns solid and so does ours
host.onSettings(s => { if (s.lang !== set.lang) host.lang().then(setLang); const apps = JSON.stringify(s.appFav) !== JSON.stringify(set.appFav); set = s; placeBar(); layout = s.layout || []; glassSays(); layoutView(); native.use(set.native); if (apps && !live) refresh(); }); // changed in another window
host.onBluetoothTaken(() => { if (bt.state === 'stopped') return; btStop(); if (live) toast('Bluetooth ย้ายไปควบคุมเครื่องในอีกหน้าต่างแล้ว', ['เอากลับมา', () => btOpen()], 9000); });
const number = await host.number();
if (number === 1) setTimeout(() => aiLost().catch(() => {}), 1500);
elsewhere = await host.phones();
$('newWindow').onclick = () => host.newWindow(); $('openTerm').onclick = () => host.openTerm('', '');
set = { ...await host.settings() }; launch = await host.launch() || {};
layout = set.layout || [];
if (launch.bad?.some(b => b.startsWith('--start-app'))) toast('--start-app ต้องเป็นชื่อแพ็กเกจ เช่น --start-app=com.android.settings', null, 9000);
else if (launch.bad?.length) toast(`ไม่รองรับ ${launch.bad.join(' ')} ใช้ได้แค่ sdk หรือ uhid และ direct หรือ relative สำหรับ --pointer-mode`, null, 9000);
root.toggle('nobar', !!set.nobar); placeBar();
glassy = await host.glassy(); $('glassRow').hidden = !glassy; $('nativeRow').hidden = !native.here; glassSays(); clear.onchange = glassSays;
$('againStop').onclick = stopAgain;
hevc = typeof VideoDecoder === 'function' && await VideoDecoder.isConfigSupported({ codec: 'hev1.1.6.L153.B0', codedWidth: 1920, codedHeight: 1080 }).then(r => r.supported, () => false);
open();
globalThis.krajok = { guide, moveTo, get lastMove() { return lastMove; }, get rec() { return rec; }, sendFile, saveFiles, connect, readNotes, screen, native, input, call, sound, pads, netEvent, get net() { return net; }, get again() { return again; }, get live() { return live; }, get pointer() { return pointerNow(); } }; // for the tests
