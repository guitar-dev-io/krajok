'use strict';
const { contextBridge, ipcRenderer: i } = require('electron');
const call = n => (...a) => i.invoke(n, ...a);
contextBridge.exposeInMainWorld('host', {
  platform: process.platform,
  endpoint: call('endpoint'), settings: call('settings'), set: call('set'), paste: call('paste'), png: call('png'),
  recOpen: call('rec-open'), recData: call('rec-data'), recClose: call('rec-close'), reveal: call('reveal'),
  pick: call('pick'), link: call('link'), fullscreen: call('fullscreen'), live: call('live'), fit: call('fit'),
  number: call('number'), newWindow: call('new-window'), phone: call('phone'), phones: call('phones'), showPhone: call('show-phone'), bluetooth: call('bluetooth'),
  copy: call('copy'), mini: call('mini'), tile: call('tile'), minimize: call('minimize'), close: call('close'), bare: call('bare'),
  onPhones: f => i.on('phones', (_e, d) => f(d)), onSettings: f => i.on('settings', (_e, d) => f(d)), onBluetoothTaken: f => i.on('bluetooth-taken', () => f()),
  onCoreRestart: f => i.on('core-restarted', () => f()),
});
