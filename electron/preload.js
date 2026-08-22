const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isElectron: true,
  pickFolder: () => ipcRenderer.invoke('desktop:pickFolder'),
  pickFile: () => ipcRenderer.invoke('desktop:pickFile'),
  // One dialog for both: { kind: 'dir'|'file', path } or null
  pickPath: () => ipcRenderer.invoke('desktop:pickPath'),
  getAppInfo: () => ipcRenderer.invoke('desktop:getAppInfo'),
  getUpdateState: () => ipcRenderer.invoke('desktop:updateGetState'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:updateCheck'),
  downloadUpdate: () => ipcRenderer.invoke('desktop:updateDownload'),
  installUpdate: () => ipcRenderer.invoke('desktop:updateInstall'),
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('desktop:update-status', handler);
    return () => ipcRenderer.removeListener('desktop:update-status', handler);
  },
  trashItem: (absPath) => ipcRenderer.invoke('desktop:trash', absPath),
  // Drag & drop from the OS. File.path was removed in Electron 32, so the
  // absolute path has to come from webUtils in the preload context.
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  statPath: (absPath) => ipcRenderer.invoke('desktop:statPath', absPath),
  showItemInFolder: (absPath) => ipcRenderer.invoke('desktop:showItemInFolder', absPath),
  // A file named on the command line (double-clicked .md) waits in the main
  // process until the renderer is far enough through init() to open it.
  takePendingFile: () => ipcRenderer.invoke('desktop:takePendingFile'),
  // Errors the renderer caught itself; the main process owns the log file
  log: (level, message) => ipcRenderer.invoke('desktop:log', level, message),
  openLogs: () => ipcRenderer.invoke('desktop:openLogs'),
  saveAs: (opts) => ipcRenderer.invoke('desktop:saveAs', opts),
  exportPdf: (opts) => ipcRenderer.invoke('desktop:exportPdf', opts),
  exportDocx: (opts) => ipcRenderer.invoke('desktop:exportDocx', opts),
  // Persistent state lives in userData, not localStorage — the server port
  // (and therefore the page origin) is different on every launch.
  prefsLoad: () => ipcRenderer.invoke('desktop:prefsLoad'),
  prefsSave: (obj) => ipcRenderer.invoke('desktop:prefsSave', obj),
  draftWrite: (key, record) => ipcRenderer.invoke('desktop:draftWrite', { key, record }),
  draftRead: (key) => ipcRenderer.invoke('desktop:draftRead', key),
  draftDelete: (key) => ipcRenderer.invoke('desktop:draftDelete', key),
  draftList: () => ipcRenderer.invoke('desktop:draftList'),
  // Local history: each save archives the version it replaced
  historyWrite: (key, content) => ipcRenderer.invoke('desktop:historyWrite', { key, content }),
  historyList: (key) => ipcRenderer.invoke('desktop:historyList', key),
  historyRead: (key, id) => ipcRenderer.invoke('desktop:historyRead', { key, id }),
  // Quit handshakes carry a generation id so a late reply from a timed-out
  // round is never mistaken for the answer to the current one.
  onQueryDirty: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, gen) => callback(gen);
    ipcRenderer.on('desktop:query-dirty', handler);
    return () => ipcRenderer.removeListener('desktop:query-dirty', handler);
  },
  sendDirtyState: (gen, paths) => ipcRenderer.send('desktop:dirty-state', gen, paths),
  onSaveAll: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, gen) => callback(gen);
    ipcRenderer.on('desktop:save-all', handler);
    return () => ipcRenderer.removeListener('desktop:save-all', handler);
  },
  sendSaveAllDone: (gen, result) => ipcRenderer.send('desktop:save-all-done', gen, result),
  onDiscardDrafts: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, gen) => callback(gen);
    ipcRenderer.on('desktop:discard-drafts', handler);
    return () => ipcRenderer.removeListener('desktop:discard-drafts', handler);
  },
  sendDiscardDraftsDone: (gen) => ipcRenderer.send('desktop:discard-drafts-done', gen, true),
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
  // Double-clicked .md, either at launch or handed over by a second instance
  onOpenFile: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, filePath) => callback(filePath);
    ipcRenderer.on('desktop:open-file', handler);
    return () => ipcRenderer.removeListener('desktop:open-file', handler);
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
