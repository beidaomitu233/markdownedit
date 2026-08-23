const { app, BrowserWindow, dialog, shell, Menu, ipcMain, net } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');

const { startServer, stopServer, getWorkspaceRoot } = require('../server/index.js');
const logger = require('./logger.js');

/** @type {BrowserWindow|null} */
let mainWindow = null;
/** @type {{ port: number, url: string, server: import('http').Server }|null} */
let serverInfo = null;
let isQuitting = false;

const isDev = !app.isPackaged;

const UPDATE_REPOSITORY = process.env.MARKDOWNEDIT_UPDATE_REPO || 'beidaomitu233/markdownedit';
let updateAsset = null;
let downloadedUpdatePath = null;
let updateState = {
  status: app.isPackaged ? 'idle' : 'disabled',
  currentVersion: app.getVersion(),
  availableVersion: null,
  percent: 0,
  message: app.isPackaged ? '可以检查 GitHub Releases 更新' : '开发模式不执行在线更新',
  userInitiated: false,
};

function publishUpdateState(patch = {}) {
  updateState = { ...updateState, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:update-status', updateState);
  }
  return updateState;
}

function versionParts(value) {
  return String(value || '')
    .replace(/^v/i, '')
    .split(/[.-]/)
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10) || 0);
}

function isNewerVersion(candidate, current) {
  const a = versionParts(candidate);
  const b = versionParts(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

async function checkForUpdates(userInitiated = false) {
  if (!app.isPackaged) {
    return publishUpdateState({
      status: 'disabled',
      userInitiated,
      message: '开发模式不执行在线更新；请在打包版本中验证',
    });
  }
  publishUpdateState({
    status: 'checking',
    percent: 0,
    userInitiated,
    message: '正在连接 GitHub 检查更新…',
  });
  try {
    const response = await net.fetch(
      `https://api.github.com/repos/${UPDATE_REPOSITORY}/releases/latest`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `MarkdownEdit/${app.getVersion()}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      }
    );
    if (!response.ok) throw new Error(`GitHub API ${response.status}`);
    const release = await response.json();
    const version = String(release.tag_name || release.name || '').replace(/^v/i, '');
    const assets = Array.isArray(release.assets) ? release.assets : [];
    updateAsset =
      assets.find(
        (asset) => /\.exe$/i.test(asset.name) && !/portable|blockmap/i.test(asset.name)
      ) ||
      assets.find((asset) => /\.exe$/i.test(asset.name)) ||
      null;
    if (!version || !isNewerVersion(version, app.getVersion())) {
      updateAsset = null;
      return publishUpdateState({
        status: 'current',
        availableVersion: null,
        percent: 100,
        message: `v${app.getVersion()} 已是最新版本`,
      });
    }
    if (!updateAsset?.browser_download_url) throw new Error('最新 Release 没有 Windows 安装包');
    return publishUpdateState({
      status: 'available',
      availableVersion: version,
      percent: 0,
      message: `发现新版本 v${version}`,
    });
  } catch (error) {
    logger.log.error('GitHub update check failed', error);
    return publishUpdateState({
      status: 'error',
      percent: 0,
      message: `更新失败：${String(error?.message || error).slice(0, 240)}`,
    });
  }
}

async function downloadUpdate() {
  if (!updateAsset?.browser_download_url || updateState.status !== 'available') return updateState;
  publishUpdateState({ status: 'downloading', percent: 0, message: '正在准备下载更新…' });
  const response = await net.fetch(updateAsset.browser_download_url, {
    headers: { 'User-Agent': `MarkdownEdit/${app.getVersion()}` },
  });
  if (!response.ok || !response.body) throw new Error(`下载服务器返回 ${response.status}`);
  const total = Number(response.headers.get('content-length')) || Number(updateAsset.size) || 0;
  const safeName = path.basename(updateAsset.name).replace(/[^\w\-.\u4e00-\u9fff]/g, '_');
  const target = path.join(app.getPath('temp'), safeName);
  const output = await fsp.open(target, 'w');
  const reader = response.body.getReader();
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      await output.write(chunk);
      received += chunk.length;
      const percent = total ? (received / total) * 100 : 0;
      publishUpdateState({
        status: 'downloading',
        percent,
        message: `正在下载 v${updateState.availableVersion} · ${Math.round(received / 1024 / 1024)}${total ? ` / ${Math.round(total / 1024 / 1024)}` : ''} MB`,
      });
    }
  } finally {
    await output.close();
  }
  downloadedUpdatePath = target;
  return publishUpdateState({
    status: 'ready',
    percent: 100,
    message: `v${updateState.availableVersion} 已下载，重启后完成安装`,
  });
}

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
          label: '打开文件…',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: async () => {
            const file = await pickMarkdownFile();
            if (file) openFileInWindow(file);
          },
        },
        {
          label: '保存',
          accelerator: 'CmdOrCtrl+S',
          click: () => mainWindow?.webContents.send('desktop:command', 'save'),
        },
        { type: 'separator' },
        {
          label: '导出',
          submenu: [
            {
              label: 'PDF…',
              click: () => mainWindow?.webContents.send('desktop:command', 'export-pdf'),
            },
            {
              label: 'Word (.docx)…',
              click: () => mainWindow?.webContents.send('desktop:command', 'export-docx'),
            },
            {
              label: 'HTML（单文件）…',
              click: () => mainWindow?.webContents.send('desktop:command', 'export-html'),
            },
            {
              label: 'Markdown 副本…',
              click: () => mainWindow?.webContents.send('desktop:command', 'export-md'),
            },
          ],
        },
        { type: 'separator' },
        {
          label: '本地历史…',
          click: () => mainWindow?.webContents.send('desktop:command', 'history'),
        },
        {
          label: '设置…',
          accelerator: 'CmdOrCtrl+,',
          click: () => mainWindow?.webContents.send('desktop:command', 'settings'),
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
        { type: 'separator' },
        {
          label: '复制为富文本',
          accelerator: 'CmdOrCtrl+Shift+C',
          click: () => mainWindow?.webContents.send('desktop:command', 'copy-rich'),
        },
        {
          label: '复制为公众号格式',
          click: () => mainWindow?.webContents.send('desktop:command', 'copy-wechat'),
        },
        { type: 'separator' },
        {
          label: '查找…',
          accelerator: 'CmdOrCtrl+F',
          click: () => mainWindow?.webContents.send('desktop:command', 'find'),
        },
        {
          label: '替换…',
          accelerator: 'CmdOrCtrl+H',
          click: () => mainWindow?.webContents.send('desktop:command', 'replace'),
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          // No accelerator on purpose: Ctrl+B has to reach the renderer, which
          // routes it to 加粗 while the caret is in the editor and to the
          // explorer otherwise. A menu accelerator would swallow it first.
          label: '资源管理器 (Ctrl+B)',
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
        {
          label: '命令面板…',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => mainWindow?.webContents.send('desktop:command', 'palette'),
        },
        { type: 'separator' },
        {
          label: '放大正文',
          accelerator: 'CmdOrCtrl+=',
          click: () => mainWindow?.webContents.send('desktop:command', 'zoom-in'),
        },
        {
          label: '缩小正文',
          accelerator: 'CmdOrCtrl+-',
          click: () => mainWindow?.webContents.send('desktop:command', 'zoom-out'),
        },
        {
          label: '恢复默认字号',
          accelerator: 'CmdOrCtrl+0',
          click: () => mainWindow?.webContents.send('desktop:command', 'zoom-reset'),
        },
        { type: 'separator' },
        // No editor-mode entries: the app is WYSIWYG-only by design (see the
        // `mode` comment in initVditor). The ir / sv items that used to sit
        // here produced a half-broken editor and were removed rather than fixed.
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

async function pickMarkdownFile() {
  const result = await dialog.showOpenDialog(mainWindow || undefined, {
    title: '打开文件',
    properties: ['openFile'],
    filters: [
      { name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths?.length) return null;
  return result.filePaths[0];
}

/**
 * Window geometry, kept next to the other preferences.
 *
 * Restoring blind is not safe: a window remembered on a second monitor that is
 * no longer attached would open off-screen with no way to reach it, so the saved
 * rectangle is only used when it still intersects a display that exists.
 */
const BOUNDS_FILE = () => path.join(app.getPath('userData'), 'window.json');

async function readWindowState() {
  try {
    const state = JSON.parse(await fsp.readFile(BOUNDS_FILE(), 'utf8'));
    const b = state && state.bounds;
    if (!b || !Number.isFinite(b.width) || !Number.isFinite(b.height)) return null;
    if (b.width < 400 || b.height < 300) return null;
    if (Number.isFinite(b.x) && Number.isFinite(b.y)) {
      const { screen } = require('electron');
      const visible = screen.getAllDisplays().some((d) => {
        const w = d.workArea;
        return (
          b.x + b.width > w.x + 40 &&
          b.x < w.x + w.width - 40 &&
          b.y + b.height > w.y + 20 &&
          b.y < w.y + w.height - 20
        );
      });
      if (!visible)
        return { bounds: { width: b.width, height: b.height }, maximized: !!state.maximized };
    }
    return { bounds: b, maximized: !!state.maximized };
  } catch {
    return null;
  }
}

let boundsTimer = null;

function scheduleBoundsSave() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(saveWindowState, 400);
}

async function saveWindowState() {
  clearTimeout(boundsTimer);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const maximized = mainWindow.isMaximized();
    // getNormalBounds is the pre-maximize rectangle, which is what un-maximizing
    // has to restore — getBounds() while maximized returns the whole screen.
    const bounds = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    await fsp.mkdir(path.dirname(BOUNDS_FILE()), { recursive: true });
    await writeFileAtomic(BOUNDS_FILE(), JSON.stringify({ bounds, maximized }));
  } catch {
    /* geometry is a convenience — never let it break anything */
  }
}

async function createWindow() {
  serverInfo = await startServer({ port: 0, host: '127.0.0.1' });

  const saved = await readWindowState();

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    ...(saved ? saved.bounds : {}),
    minWidth: 900,
    minHeight: 560,
    show: false,
    backgroundColor: '#1a212c',
    title: 'Markdown',
    // Packaged builds take the icon from the executable; an unpackaged run would
    // otherwise show Electron's own logo in the taskbar.
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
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

  logger.watchWindow(mainWindow);

  mainWindow.once('ready-to-show', () => {
    if (saved && saved.maximized) mainWindow?.maximize();
    mainWindow?.show();
  });

  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // In-page links must never navigate the app shell away; open externally
  // instead. Compare parsed origins — a startsWith() check is defeated by
  // http://127.0.0.1:PORT@evil.com/ and by port-prefix confusion.
  mainWindow.webContents.on('will-navigate', (e, url) => {
    let sameOrigin = false;
    try {
      sameOrigin = !!serverInfo && new URL(url).origin === new URL(serverInfo.url).origin;
    } catch {
      sameOrigin = false;
    }
    if (sameOrigin) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });

  // Alt+F4 / system close must go through the unsaved-changes check too
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    e.preventDefault();
    requestQuit();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Sync maximize icon state
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('desktop:maximize-changed', true);
    scheduleBoundsSave();
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('desktop:maximize-changed', false);
    scheduleBoundsSave();
  });

  await mainWindow.loadURL(`${serverInfo.url}/?token=${serverInfo.token}`);
}

ipcMain.handle('desktop:isElectron', () => true);

ipcMain.handle('desktop:pickFolder', async () => pickFolder());
ipcMain.handle('desktop:pickFile', async () => pickMarkdownFile());

/**
 * One entry point for "open…": a combined dialog where the user picks either a
 * folder or a markdown file, so the UI needs a single 打开 button instead of a
 * file/folder pair. Returns { kind: 'dir'|'file', path } or null on cancel.
 */
async function pickAnything() {
  const result = await dialog.showOpenDialog(mainWindow || undefined, {
    title: '打开文件或文件夹',
    properties: ['openFile', 'openDirectory', 'createDirectory'],
    filters: [
      { name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths?.length) return null;
  const picked = result.filePaths[0];
  let isDir = false;
  try {
    isDir = fs.statSync(picked).isDirectory();
  } catch {
    return null;
  }
  return { kind: isDir ? 'dir' : 'file', path: picked };
}

ipcMain.handle('desktop:pickPath', async () => pickAnything());

/**
 * Classify a dropped path so the renderer knows whether to open a workspace or
 * a single document. Read-only and reports nothing but the kind.
 */
ipcMain.handle('desktop:statPath', async (_event, absPath) => {
  if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) return null;
  try {
    const stat = await fsp.stat(absPath);
    return stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : null;
  } catch {
    return null;
  }
});

ipcMain.handle('desktop:getAppInfo', () => ({
  version: app.getVersion(),
  name: app.getName(),
  isPackaged: app.isPackaged,
}));

ipcMain.handle('desktop:updateGetState', () => updateState);
ipcMain.handle('desktop:updateCheck', async () => checkForUpdates(true));
ipcMain.handle('desktop:updateDownload', async () => {
  try {
    return await downloadUpdate();
  } catch (error) {
    logger.log.error('GitHub update download failed', error);
    return publishUpdateState({
      status: 'error',
      percent: 0,
      message: `下载失败：${String(error?.message || error).slice(0, 240)}`,
    });
  }
});
ipcMain.handle('desktop:updateInstall', async () => {
  if (updateState.status !== 'ready' || !downloadedUpdatePath) return false;
  const openError = await shell.openPath(downloadedUpdatePath);
  if (openError) throw new Error(openError);
  // The renderer saves all dirty documents and asks the user before invoking
  // this. Skip the regular close handshake so the installer can replace files.
  await Promise.race([stopServer().catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
  isQuitting = true;
  app.quit();
  return true;
});

function forceQuitApp() {
  if (isQuitting) return;
  isQuitting = true;
  Promise.race([
    // The debounce may still be pending when the user hits close
    Promise.all([stopServer().catch(() => {}), saveWindowState().catch(() => {})]),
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

// Monotonic id for quit round-trips. A reply from a timed-out round must never
// be consumed by a later one (it could force-quit mid-write).
let quitGen = 0;

/**
 * One request/reply exchange with the renderer, correlated by generation.
 * Resolves to null if no matching reply arrives in time.
 */
function askRenderer(requestChannel, replyChannel, timeoutMs) {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve(null);
  const gen = ++quitGen;
  return new Promise((resolve) => {
    const onReply = (_event, replyGen, payload) => {
      if (replyGen !== gen) return; // stale round — ignore, keep waiting
      clearTimeout(timer);
      ipcMain.removeListener(replyChannel, onReply);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      ipcMain.removeListener(replyChannel, onReply);
      resolve(null);
    }, timeoutMs);
    ipcMain.on(replyChannel, onReply);
    mainWindow.webContents.send(requestChannel, gen);
  });
}

/**
 * Ask the renderer which docs are dirty.
 * Resolves to a path array, or null if the renderer did not answer in time.
 * The renderer serialises every open editor to markdown to answer this, which
 * on a large document is genuinely slow — hence the generous timeout.
 */
async function queryDirtyDocs() {
  const list = await askRenderer('desktop:query-dirty', 'desktop:dirty-state', 5000);
  if (list === null) return null;
  return Array.isArray(list) ? list : [];
}

let closing = false;

/**
 * Quit path that never destroys the window while unsaved changes exist,
 * but still guarantees quit even if the renderer hangs (destroy() skips
 * beforeunload, so the renderer cannot be trusted to guard data on its own).
 */
async function requestQuit() {
  if (isQuitting || closing) return;
  closing = true;
  try {
    const dirty = await queryDirtyDocs();
    if (dirty === null) {
      // Unresponsive renderer: quitting silently here could discard unsaved
      // work, so make it the user's call rather than guessing.
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '无响应',
        message: '无法确认是否有未保存的更改',
        detail: '编辑器没有及时响应。仍要退出吗？未保存内容可能丢失。',
        buttons: ['仍要退出', '取消'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (response === 0) forceQuitApp();
      return;
    }
    if (dirty.length === 0) {
      forceQuitApp();
      return;
    }
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '未保存的更改',
      message: `有 ${dirty.length} 个文件未保存`,
      detail: dirty.slice(0, 8).join('\n') + (dirty.length > 8 ? '\n…' : ''),
      buttons: ['保存并退出', '不保存退出', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (response === 2) return;
    if (response === 1) {
      // User chose to discard: drop the crash drafts too, otherwise the next
      // open would offer to restore exactly what they just discarded.
      await askRenderer('desktop:discard-drafts', 'desktop:discard-drafts-done', 1500);
      forceQuitApp();
      return;
    }
    const result = await askRenderer('desktop:save-all', 'desktop:save-all-done', 15000);
    if (result && result.ok) {
      forceQuitApp();
    } else {
      await dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: '保存失败',
        message: result === null ? '保存超时，已取消退出' : '部分文件保存失败，已取消退出',
        detail: '请在编辑器中手动保存后再退出（未保存内容已写入本地草稿）。',
        buttons: ['知道了'],
        noLink: true,
      });
    }
  } finally {
    closing = false;
  }
}

/**
 * Show a workspace item in the OS file manager. Scoped to the open workspace for
 * the same reason trashing is: the renderer hands over a path, and a bug (or a
 * malicious document driving the API) must not be able to point it anywhere.
 */
ipcMain.handle('desktop:showItemInFolder', async (_event, absPath) => {
  if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) {
    throw new Error('absolute path required');
  }
  const target = path.normalize(absPath);
  const root = getWorkspaceRoot();
  if (!root) throw new Error('no workspace open');
  const normRoot = path.normalize(root);
  const rel = path.relative(normRoot, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('path outside workspace');
  shell.showItemInFolder(target);
  return true;
});

ipcMain.handle('desktop:trash', async (_event, absPath) => {
  if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) {
    throw new Error('absolute path required');
  }
  const target = path.normalize(absPath);
  // Only ever bin things inside the open workspace, whatever the renderer asks
  const root = getWorkspaceRoot();
  if (!root) throw new Error('no workspace open');
  const normRoot = path.normalize(root);
  const rel = path.relative(normRoot, target);
  if (target === normRoot || !rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('path outside workspace');
  }
  await shell.trashItem(target);
  return true;
});

/**
 * Persistent renderer state.
 *
 * It cannot live in localStorage: the server binds an ephemeral port, so the
 * page origin (http://127.0.0.1:<random>) changes on every launch and the web
 * storage that comes with it starts empty each time. Settings would silently
 * reset and crash-recovery drafts would be gone exactly when they are needed.
 */
const PREFS_FILE = () => path.join(app.getPath('userData'), 'prefs.json');
const DRAFT_DIR = () => path.join(app.getPath('userData'), 'drafts');

const draftFileName = (key) =>
  `${crypto.createHash('sha1').update(String(key)).digest('hex')}.json`;

async function writeFileAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, data, 'utf8');
  await fsp.rename(tmp, file);
}

ipcMain.handle('desktop:prefsLoad', async () => {
  try {
    return JSON.parse(await fsp.readFile(PREFS_FILE(), 'utf8'));
  } catch {
    return {};
  }
});

ipcMain.handle('desktop:prefsSave', async (_event, obj) => {
  if (!obj || typeof obj !== 'object') return false;
  await fsp.mkdir(path.dirname(PREFS_FILE()), { recursive: true });
  await writeFileAtomic(PREFS_FILE(), JSON.stringify(obj, null, 2));
  return true;
});

ipcMain.handle('desktop:draftWrite', async (_event, { key, record } = {}) => {
  if (!key || !record) return false;
  await fsp.mkdir(DRAFT_DIR(), { recursive: true });
  await writeFileAtomic(
    path.join(DRAFT_DIR(), draftFileName(key)),
    JSON.stringify({ key, ...record })
  );
  return true;
});

ipcMain.handle('desktop:draftRead', async (_event, key) => {
  if (!key) return null;
  try {
    return JSON.parse(await fsp.readFile(path.join(DRAFT_DIR(), draftFileName(key)), 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('desktop:draftDelete', async (_event, key) => {
  if (!key) return false;
  await fsp.unlink(path.join(DRAFT_DIR(), draftFileName(key))).catch(() => {});
  return true;
});

/** Every stored draft, so the renderer can migrate keys after a rename */
ipcMain.handle('desktop:draftList', async () => {
  let names;
  try {
    names = await fsp.readdir(DRAFT_DIR());
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(await fsp.readFile(path.join(DRAFT_DIR(), name), 'utf8'));
      if (rec && rec.key) out.push(rec);
    } catch {
      /* skip unreadable draft */
    }
  }
  return out;
});

/*
 * Local history.
 *
 * Each save archives the version that was on disk *before* it — the newest text
 * is already in the file, so what is worth keeping is what it replaced. That is
 * the case this exists for: an edit (or a bad find-and-replace, or an accepted
 * round-trip warning) went to disk and the previous wording is gone.
 *
 * One file per snapshot, named by timestamp, under a directory hashed from
 * workspace + relative path. Listing is therefore a readdir plus a stat, with no
 * need to open — that matters when a document has thirty revisions of 200 KB.
 */
const HISTORY_DIR = () => path.join(app.getPath('userData'), 'history');
const HISTORY_KEEP = 30;
const HISTORY_MAX_BYTES = 2 * 1024 * 1024;

const historyDirFor = (key) =>
  path.join(HISTORY_DIR(), crypto.createHash('sha1').update(String(key)).digest('hex'));

ipcMain.handle('desktop:historyWrite', async (_event, { key, content } = {}) => {
  if (!key || typeof content !== 'string' || !content) return false;
  if (Buffer.byteLength(content, 'utf8') > HISTORY_MAX_BYTES) return false;
  const dir = historyDirFor(key);
  await fsp.mkdir(dir, { recursive: true });

  let names = await fsp.readdir(dir).catch(() => []);
  names = names.filter((n) => n.endsWith('.snap')).sort();
  // Identical to the newest snapshot? Nothing changed worth recording.
  if (names.length) {
    const newest = path.join(dir, names[names.length - 1]);
    const prev = await fsp.readFile(newest, 'utf8').catch(() => null);
    if (prev === content) return false;
  }
  await writeFileAtomic(path.join(dir, `${Date.now()}.snap`), content);

  // Prune oldest beyond the cap
  const fresh = (await fsp.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.snap')).sort();
  for (const name of fresh.slice(0, Math.max(0, fresh.length - HISTORY_KEEP))) {
    await fsp.unlink(path.join(dir, name)).catch(() => {});
  }
  return true;
});

/** Newest first: [{ id, savedAt, size }] */
ipcMain.handle('desktop:historyList', async (_event, key) => {
  if (!key) return [];
  const dir = historyDirFor(key);
  const names = (await fsp.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.snap'));
  const out = [];
  for (const name of names) {
    const id = name.replace(/\.snap$/, '');
    const st = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (!st) continue;
    out.push({ id, savedAt: Number(id) || st.mtimeMs, size: st.size });
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
});

ipcMain.handle('desktop:historyRead', async (_event, { key, id } = {}) => {
  if (!key || !id || !/^\d+$/.test(String(id))) return null;
  return fsp.readFile(path.join(historyDirFor(key), `${id}.snap`), 'utf8').catch(() => null);
});

/** Save arbitrary content to a user-chosen path. Returns null if cancelled. */
ipcMain.handle('desktop:saveAs', async (_event, opts) => {
  const { defaultName, filters, content, base64 } = opts || {};
  const res = await dialog.showSaveDialog(mainWindow || undefined, {
    title: '导出',
    defaultPath: defaultName || 'export',
    filters: Array.isArray(filters) && filters.length ? filters : undefined,
  });
  if (res.canceled || !res.filePath) return null;
  await fsp.writeFile(
    res.filePath,
    base64 ? Buffer.from(content, 'base64') : String(content ?? ''),
    base64 ? undefined : 'utf8'
  );
  return res.filePath;
});

/**
 * Render a self-contained HTML string to PDF.
 * Goes through a temp file rather than a data: URL — a document with inlined
 * images blows past practical URL length limits.
 */
ipcMain.handle('desktop:exportPdf', async (_event, opts) => {
  const { html, defaultName } = opts || {};
  const res = await dialog.showSaveDialog(mainWindow || undefined, {
    title: '导出 PDF',
    defaultPath: defaultName || 'export.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (res.canceled || !res.filePath) return null;

  const tmpFile = path.join(app.getPath('temp'), `md-export-${process.pid}-${Date.now()}.html`);
  await fsp.writeFile(tmpFile, String(html ?? ''), 'utf8');

  const win = new BrowserWindow({
    show: false,
    webPreferences: { offscreen: true, javascript: false, sandbox: true },
  });
  try {
    await win.loadFile(tmpFile);
    // let fonts/images settle before painting
    await new Promise((r) => setTimeout(r, 400));
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { marginType: 'custom', top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
    });
    await fsp.writeFile(res.filePath, pdf);
    return res.filePath;
  } finally {
    try {
      win.destroy();
    } catch {
      /* ignore */
    }
    fsp.unlink(tmpFile).catch(() => {});
  }
});

/**
 * Write the renderer's document model out as a real .docx (OOXML) package.
 * The docx builder is required lazily: it drags in a zip writer and an XML
 * layer that nothing else needs, and export is a rare action.
 */
ipcMain.handle('desktop:exportDocx', async (_event, opts) => {
  const { model, defaultName } = opts || {};
  if (!model || !Array.isArray(model.blocks)) throw new Error('文档内容为空');
  const res = await dialog.showSaveDialog(mainWindow || undefined, {
    title: '导出 Word',
    defaultPath: defaultName || 'export.docx',
    filters: [{ name: 'Word 文档', extensions: ['docx'] }],
  });
  if (res.canceled || !res.filePath) return null;

  const { buildDocxBuffer } = require('./docx-export.js');
  await fsp.writeFile(res.filePath, await buildDocxBuffer(model));
  return res.filePath;
});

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
  // Confirm-unsaved flow with a hang-proof fallback (renderer timeout → force quit)
  requestQuit();
  return true;
});

ipcMain.handle(
  'window:isMaximized',
  () => !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized())
);

/*
 * Opening a .md by double-click.
 *
 * Windows passes the file as a command-line argument to a *new* process, so the
 * single-instance lock is what turns that into "open a tab in the window that is
 * already running" instead of a second copy of the app fighting over the same
 * files (two instances would each run their own file watcher and their own
 * crash-draft directory — a recipe for losing edits). macOS uses the open-file
 * event instead, which can also fire before the app is ready.
 */

/** @type {string|null} */
let pendingOpenFile = null;

const MD_EXT_RE = /\.(md|markdown|mdx)$/i;

/** The first openable file path in an argv, or null */
function fileFromArgv(argv) {
  // argv[0] is the executable; in dev, argv[1] is the app directory
  const args = argv.slice(app.isPackaged ? 1 : 2);
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.startsWith('-')) continue;
    if (!MD_EXT_RE.test(arg)) continue;
    try {
      const abs = path.resolve(arg);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
    } catch {
      /* not a usable path */
    }
  }
  return null;
}

/**
 * Hand a file to the renderer, which opens its folder as the workspace and then
 * the file itself. Opening the folder is a deliberate product choice: the server
 * resolves every path against a workspace root, so a "just this one file" mode
 * would mean a second, less-tested path through the whole file API — and the
 * folder is what makes the file tree, search and relative links work at all.
 */
function openFileInWindow(absPath) {
  if (!absPath) return;
  // Nobody to receive it yet, or the page is still coming up: park it and let
  // the renderer claim it when it is ready. A pushed message would simply be
  // dropped — the renderer registers its listener partway through an async
  // init(), well after did-finish-load.
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) {
    pendingOpenFile = absPath;
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  mainWindow.webContents.send('desktop:open-file', absPath);
}

/** Renderer-side errors it caught itself (window.onerror, rejections) */
ipcMain.handle('desktop:log', (_event, level, message) => {
  const fn = level === 'warn' ? logger.log.warn : logger.log.error;
  fn(`renderer ${String(message).slice(0, 4000)}`);
  return true;
});

/** Open the log folder in the OS file manager, for a bug report */
ipcMain.handle('desktop:openLogs', async () => {
  const dir = logger.log.getDir();
  if (!dir) return false;
  await shell.openPath(dir);
  return true;
});

/** The renderer claims the startup file once it is ready to act on it. */
ipcMain.handle('desktop:takePendingFile', () => {
  const file = pendingOpenFile;
  pendingOpenFile = null;
  return file;
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // A second launch (double-clicked file) has handed its argv to the first
  // instance through the second-instance event; nothing left to do here.
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const file = fileFromArgv(argv);
    if (file) openFileInWindow(file);
    else if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // macOS: can fire before whenReady, hence the pending slot
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (MD_EXT_RE.test(filePath)) openFileInWindow(filePath);
  });

  app.whenReady().then(async () => {
    logger.install(app, { version: app.getVersion() });
    createMenu();
    pendingOpenFile = pendingOpenFile || fileFromArgv(process.argv);
    try {
      await createWindow();
    } catch (err) {
      console.error(err);
      dialog.showErrorBox('启动失败', String(err?.message || err));
      app.quit();
      return;
    }
    // pendingOpenFile stays put; the renderer pulls it in init()
    if (app.isPackaged) {
      // A quiet startup check. The renderer only shows a card when an update is
      // found (or when the user explicitly requested a check).
      setTimeout(() => checkForUpdates(false).catch(() => {}), 12000);
    }

    app.on('activate', async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        await createWindow();
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    forceQuitApp();
  }
});

app.on('before-quit', (e) => {
  if (isQuitting) return;
  // Prevent default async hang; route through the unsaved-changes check
  e.preventDefault();
  requestQuit();
});

// OS shutdown / logoff: blocking with a dialog gets the process killed anyway
// ("app is preventing shutdown"). Exit immediately instead.
app.on('session-end', () => {
  forceQuitApp();
});
