// Единственная дверь из страницы в систему. Работает только в главном окне: во фреймы предпросмотра не попадает.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('LiryNative', {
  sync: (name, args) => ipcRenderer.sendSync('liry:sync', name, args || []),
  send: (name, args) => ipcRenderer.send('liry:send', name, args || []),
  invoke: (name, args) => ipcRenderer.invoke('liry:invoke', name, args || []),
  on: (fn) => ipcRenderer.on('liry:event', (_e, name, data) => fn(name, data)),
  pathFor: (file) => webUtils.getPathForFile(file),
  platform: process.platform,
});
