'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('slot', {
  call: (name, args) => ipcRenderer.invoke('call', name, args),
  choose: (kind) => ipcRenderer.invoke('choose', kind),
  eject: (root) => ipcRenderer.invoke('eject', root),
  pathOf: (file) => webUtils.getPathForFile(file),
});
