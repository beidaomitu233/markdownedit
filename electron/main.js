const { app, BrowserWindow, dialog, shell, Menu, ipcMain } = require('electron');
const path = require('path');

const { startServer, stopServer } = require('../server/index.js');

/** @type {BrowserWindow|null} */
let mainWindow = null;
/** @type {{ port: number, url: string, server: import('http').Server }|null} */
let serverInfo = null;
let isQuitting = false;

const isDev = !app.isPackaged;

function createMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开文件夹…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const folder = await pickFolder();
            if (folder && mainWindow) {
              mainWindow.webContents.send('desktop:open-folder', folder);
            }
          },
        },
        {
          label: '保存',
          accelerator: 'CmdOrCtrl+S',
          click: () => mainWindow?.webContents.send('desktop:command', 'save'),
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '资源管理器',
          accelerator: 'CmdOrCtrl+B',
          click: () => mainWindow?.webContents.send('desktop:command', 'toggle-sidebar'),
        },
        {
          label: '固定 / 隐藏大纲',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => mainWindow?.webContents.send('desktop:command', 'toggle-outline'),
        },
        {
          label: '搜索…',
          accelerator: 'CmdOrCtrl+Shift+F',
          click: () => mainWindow?.webContents.send('desktop:command', 'toggle-search'),
        },
        { type: 'separator' },
        {
          label: '写作模式 (IR)',
          click: () => mainWindow?.webContents.send('desktop:command', 'mode-ir'),
        },
        {
          label: '所见即所得',
          click: () => mainWindow?.webContents.send('desktop:command', 'mode-wysiwyg'),
        },
        {
          label: '源码分屏',
          click: () => mainWindow?.webContents.send('desktop:command', 'mode-sv'),
        },
        { type: 'separator' },
        {
          label: '向右分栏',
          accelerator: 'CmdOrCtrl+Shift+\\',
          click: () => mainWindow?.webContents.send('desktop:command', 'split'),
        },
        {
          label: '切换主题',
          accelerator: 'CmdOrCtrl+\\',
          click: () => mainWindow?.webContents.send('desktop:command', 'toggle-theme'),
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        { role: 'toggleDevTools', label: '开发者工具', visible: isDev },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox(mainWindow || undefined, {
              type: 'info',
              title: '关于',
              message: 'Markdown',
              detail: `极简本地编辑器 · v${app.getVersion()}`,
            });
          },
        },
      ],
    },
  ];
  // Keep accelerators; hide native menu bar (frameless chrome)
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

async function pickFolder() {
  const result = await dialog.showOpenDialog(mainWindow || undefined, {
    title: '打开文件夹',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths?.length) return null;
  return result.filePaths[0];
}

async function createWindow() {
  serverInfo = await startServer({ port: 0, host: '127.0.0.1' });

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    show: false,
    backgroundColor: '#1a212c',
    title: 'Markdown',
    frame: false, // no system title bar — custom min/max/close
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Sync maximize icon state
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('desktop:maximize-changed', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('desktop:maximize-changed', false);
  });

  await mainWindow.loadURL(serverInfo.url);
}

ipcMain.handle('desktop:isElectron', () => true);

ipcMain.handle('desktop:pickFolder', async () => pickFolder());

ipcMain.handle('desktop:getAppInfo', () => ({
  version: app.getVersion(),
  name: app.getName(),
  isPackaged: app.isPackaged,
}));

function forceQuitApp() {
  if (isQuitting) return;
  isQuitting = true;
  Promise.race([
    stopServer().catch(() => {}),
    new Promise((r) => setTimeout(r, 500)),
  ]).finally(() => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.destroy();
      }
    } catch {
      /* ignore */
    }
    app.exit(0);
  });
}

ipcMain.handle('window:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.handle('window:maximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
    return false;
  }
  mainWindow.maximize();
  return true;
});

ipcMain.handle('window:close', () => {
  // Must not rely on window.close() + async before-quit (can hang on open WS/HTTP)
  forceQuitApp();
  return true;
});

ipcMain.handle('window:isMaximized', () =>
  !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized())
);

app.whenReady().then(async () => {
  createMenu();
  try {
    await createWindow();
  } catch (err) {
    console.error(err);
    dialog.showErrorBox('启动失败', String(err?.message || err));
    app.quit();
  }

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    forceQuitApp();
  }
});

app.on('before-quit', (e) => {
  if (isQuitting) return;
  // Prevent default async hang; we own the quit path
  e.preventDefault();
  forceQuitApp();
});
