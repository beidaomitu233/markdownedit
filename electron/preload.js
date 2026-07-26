const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isElectron: true,
  pickFolder: () => ipcRenderer.invoke('desktop:pickFolder'),
  getAppInfo: () => ipcRenderer.invoke('desktop:getAppInfo'),
  trashItem: (absPath) => ipcRenderer.invoke('desktop:trash', absPath),
  onQueryDirty: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = () => callback();
    ipcRenderer.on('desktop:query-dirty', handler);
    return () => ipcRenderer.removeListener('desktop:query-dirty', handler);
  },
  sendDirtyState: (paths) => ipcRenderer.send('desktop:dirty-state', paths),
  onSaveAll: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = () => callback();
    ipcRenderer.on('desktop:save-all', handler);
    return () => ipcRenderer.removeListener('desktop:save-all', handler);
  },
  sendSaveAllDone: (result) => ipcRenderer.send('desktop:save-all-done', result),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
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
  onMaximizeChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, maximized) => callback(maximized);
    ipcRenderer.on('desktop:maximize-changed', handler);
    return () => ipcRenderer.removeListener('desktop:maximize-changed', handler);
  },
});
