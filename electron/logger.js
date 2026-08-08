'use strict';
/*
 * Error log on disk.
 *
 * The point of this file is a support story: when someone says "it crashed" or
 * "saving stopped working", there has to be something to read afterwards. A
 * frameless window with no devtools in a packaged build otherwise loses every
 * error the moment it happens.
 *
 * Written by hand rather than pulling in electron-log (which the roadmap
 * suggested): what is actually needed is "append a line, rotate at a size, catch
 * the process-level handlers", and that is this file. The rest of the app follows
 * the same rule — no CDN, no dependency for something small enough to own.
 *
 * Never throws: a logger that can fail a save is worse than no logger.
 */

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;
const KEEP = 2;

let logDir = null;
let logFile = null;
let installed = false;

function stringify(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function rotateIfNeeded() {
  try {
    const st = fs.statSync(logFile);
    if (st.size < MAX_BYTES) return;
    // main.log → main.1.log → main.2.log, oldest dropped
    for (let i = KEEP; i >= 1; i--) {
      const from = i === 1 ? logFile : path.join(logDir, `main.${i - 1}.log`);
      const to = path.join(logDir, `main.${i}.log`);
      if (fs.existsSync(from)) fs.renameSync(from, to);
    }
  } catch {
    /* no log yet, or the rename lost a race — either way keep going */
  }
}

function write(level, parts) {
  if (!logFile) return;
  const line = `${new Date().toISOString()} [${level}] ${parts.map(stringify).join(' ')}\n`;
  try {
    rotateIfNeeded();
    fs.appendFileSync(logFile, line, 'utf8');
  } catch {
    /* disk full / permissions — logging must never break the app */
  }
}

const log = {
  info: (...parts) => write('info', parts),
  warn: (...parts) => write('warn', parts),
  error: (...parts) => write('error', parts),
  getFile: () => logFile,
  getDir: () => logDir,
};

/**
 * @param {import('electron').App} app
 * @param {{ version?: string }} [meta]
 */
function install(app, meta = {}) {
  if (installed) return log;
  installed = true;
  logDir = path.join(app.getPath('userData'), 'logs');
  logFile = path.join(logDir, 'main.log');
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    logFile = null;
    return log;
  }

  log.info(
    `--- start v${meta.version || '?'} · electron ${process.versions.electron} · ` +
      `${process.platform} ${process.arch} · packaged=${app.isPackaged}`
  );

  /*
   * Adding these listeners suppresses Electron's default "crash the main
   * process" behaviour, which is the intent: the unsaved document lives in the
   * renderer, and killing the main process over a stray rejection in some
   * best-effort filesystem call would take that with it. Anything that really
   * cannot continue still surfaces to the user through its own error path.
   */
  process.on('uncaughtException', (err) => {
    log.error('uncaughtException', err);
  });
  process.on('unhandledRejection', (reason) => {
    log.error('unhandledRejection', reason);
  });

  return log;
}

/** Attach per-window hooks: renderer errors and renderer death */
function watchWindow(win) {
  if (!win || !logFile) return;
  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    // 3 = error in Chromium's log levels; warnings are too noisy to keep
    if (level < 3) return;
    log.error(`renderer ${sourceId}:${line} ${message}`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    log.error('render-process-gone', details);
  });
  win.webContents.on('unresponsive', () => log.warn('renderer became unresponsive'));
  win.webContents.on('responsive', () => log.info('renderer responsive again'));
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    log.error(`preload-error ${preloadPath}`, error);
  });
}

module.exports = { install, watchWindow, log };
