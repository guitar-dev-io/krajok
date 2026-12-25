'use strict';
const { contextBridge, ipcRenderer: i, webUtils } = require('electron');
const call = n => (...a) => i.invoke(n, ...a);
contextBridge.exposeInMainWorld('host', {
  platform: process.platform, pathOf: f => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  endpoint: call('endpoint'), settings: call('settings'), set: call('set'), paste: call('paste'), png: call('png'),
  recOpen: call('rec-open'), recData: call('rec-data'), recClose: call('rec-close'), reveal: call('reveal'),
  pick: call('pick'), link: call('link'), fullscreen: call('fullscreen'), live: call('live'), fit: call('fit'),
  copyImage: call('copy-image'), openFile: call('open-file'), trash: call('trash'), outbox: call('outbox'), drag: (f, picture) => i.send('drag', f, picture),
  aiStatus: call('ai-status'), aiInstall: call('ai-install'), aiRemove: call('ai-remove'), about: call('about'), dirs: call('dirs'), airDir: call('air-dir'), pickDir: call('pick-dir'), lang: call('lang'), update: call('update'), getUpdate: call('get-update'), developer: call('developer'), ready: call('ready'), aiReply: call('ai-reply'),
  onAi: f => i.on('ai', (_e, ...a) => f(...a)), onOpenSettings: f => i.on('open-settings', () => f()),
  number: call('number'), newWindow: call('new-window'), openTerm: call('open-term'), phone: call('phone'), phones: call('phones'), showPhone: call('show-phone'), openApp: call('open-app'), bluetooth: call('bluetooth'),
  copy: call('copy'), mini: call('mini'), tile: call('tile'), minimize: call('minimize'), close: call('close'), bare: call('bare'), glassy: call('glassy'), inset: call('inset'),
  onPhones: f => i.on('phones', (_e, d, keys) => f(d, keys)), onSettings: f => i.on('settings', (_e, d) => f(d)), onBluetoothTaken: f => i.on('bluetooth-taken', () => f()),
  launch: call('launch'), capture: call('capture'), onCaptureLost: f => i.on('capture-lost', () => f()),
  onCoreRestart: f => i.on('core-restarted', () => f()), onSeen: f => i.on('seen', (_e, d) => f(d)),
});
