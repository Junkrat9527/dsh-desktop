// dsh-desktop preload — exposes window-control bridge to the injected chrome.
'use strict'
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('zide', {
  platform: process.platform,
  minimize: () => ipcRenderer.send('zide:minimize'),
  toggleMaximize: () => ipcRenderer.send('zide:toggle-maximize'),
  close: () => ipcRenderer.send('zide:close'),
  onMaximizeChange: (cb) => {
    ipcRenderer.on('zide:maximize-changed', (_event, value) => cb(value))
  },
  diag: (text) => ipcRenderer.send('zide:diag', text),
})
