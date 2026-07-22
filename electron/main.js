const { app, BrowserWindow, dialog, shell, Menu, ipcMain } = require('electron');
const path = require('path');

// Avoid packing issues when requiring server from asar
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
        { type: 'separator' },
        {
          label: '退出',
          accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Alt+F4',
          click: () => app.quit(),
        },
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
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具', visible: isDev },
        { type: 'separator' },
        { role: 'resetZoom', label: '重置缩放' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '在浏览器中打开',
          click: () => {
            if (serverInfo) shell.openExternal(serverInfo.url);
          },
        },
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox(mainWindow || undefined, {
              type: 'info',
              title: '关于',
              message: 'Markdown 本地编辑器',
              detail:
                'Typora 风格所见即所得 · VS Code 资源管理器 · 多栏分屏\n' +
                `版本 ${app.getVersion()}`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
  // port 0 = OS assigns free local port (avoid conflicts with browser mode)
  serverInfo = await startServer({ port: 0, host: '127.0.0.1' });

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    show: false,
    backgroundColor: '#363b40',
    title: 'Markdown 本地编辑器',
    autoHideMenuBar: false,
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

  await mainWindow.loadURL(serverInfo.url);
}

ipcMain.handle('desktop:isElectron', () => true);

ipcMain.handle('desktop:pickFolder', async () => pickFolder());

ipcMain.handle('desktop:getAppInfo', () => ({
  version: app.getVersion(),
  name: app.getName(),
  isPackaged: app.isPackaged,
}));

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
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async (e) => {
  if (isQuitting) return;
  isQuitting = true;
  e.preventDefault();
  try {
    await stopServer();
  } catch {
    /* ignore */
  }
  app.exit(0);
});
