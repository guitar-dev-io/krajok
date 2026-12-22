'use strict';
const { contextBridge, ipcRenderer: i } = require('electron');
const call = n => (...a) => i.invoke(n, ...a);
contextBridge.exposeInMainWorld('host', {
  platform: process.platform,
  endpoint: call('endpoint'), settings: call('settings'), set: call('set'), paste: call('paste'), png: call('png'),
  recOpen: call('rec-open'), recData: call('rec-data'), recClose: call('rec-close'), reveal: call('reveal'),
  pick: call('pick'), link: call('link'), fullscreen: call('fullscreen'), live: call('live'), fit: call('fit'),
  onCoreRestart: f => i.on('core-restarted', () => f()),
});
