import { $, host, mac, toast, ctx } from './base.js';

// Where files go, and which adb: chosen in the settings.
export async function pathsSay(c) {
  const d = await host.dirs();
  $('pShot').textContent = d.shot; $('pShotBack').hidden = !d.shotOwn;
  $('pRec').textContent = d.rec; $('pRecBack').hidden = !d.recOwn;
  $('pDroid').value = ctx.set.droidDir || '';
  $('pAdb').textContent = ctx.set.adb || (c?.adb ? c.adb + ' (หาเอง)' : 'ยังไม่พบ'); $('pAdbBack').hidden = !ctx.set.adb;
}
for (const [id, key, title] of [['pShot', 'shotDir', 'โฟลเดอร์เก็บภาพที่จับ'], ['pRec', 'recDir', 'โฟลเดอร์เก็บวิดีโอ']]) {
  $(id + 'Pick').onclick = async () => { const f = await host.pickDir(title, $(id).textContent); if (f) { ctx.put(key, f); pathsSay(); } };
  $(id + 'Back').onclick = () => { ctx.put(key, ''); pathsSay(); };
}
$('pDroid').onchange = e => { const v = e.target.value.trim(); if (v && !v.startsWith('/')) { toast('โฟลเดอร์ในมือถือต้องขึ้นต้นด้วย / เช่น /sdcard/Download'); e.target.value = ctx.set.droidDir || ''; return; } ctx.put('droidDir', v); };
$('pAdbPick').onclick = async () => { const f = await host.pick('โปรแกรม adb', mac ? null : ['exe']); if (f) { ctx.put('adb', f); pathsSay(); toast('ปิดและเปิด Kajok ใหม่จึงจะใช้ adb ตัวนี้'); } };
$('pAdbBack').onclick = () => { ctx.put('adb', ''); pathsSay(); toast('ปิดและเปิด Kajok ใหม่จึงจะกลับไปหา adb เอง'); };
