const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isElectron: true,
  pickFolder: () => ipcRenderer.invoke('desktop:pickFolder'),
  getAppInfo: () => ipcRenderer.invoke('desktop:getAppInfo'),
  onOpenFolder: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, folderPath) => callback(folderPath);
    ipcRenderer.on('desktop:open-folder', handler);
    return () => ipcRenderer.removeListener('desktop:open-folder', handler);
  },
  onCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, cmd) => callback(cmd);
    ipcRenderer.on('desktop:command', handler);
    return () => ipcRenderer.removeListener('desktop:command', handler);
  },
});
