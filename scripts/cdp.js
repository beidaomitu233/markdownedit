'use strict';
/*
 * Minimal Chrome DevTools Protocol driver for verifying the real app.
 *
 * Everything worth checking in this codebase is a UI behaviour inside an
 * Electron renderer: whether an editor rebuild loses the undo stack, whether a
 * popover appears, whether a click actually opens the right file. Unit tests
 * cannot see any of that, so verification means driving the shipped app.
 *
 * Deliberately dependency-free apart from `ws` (already a runtime dep):
 *   launchApp()  spawns electron with a throwaway --user-data-dir, so a
 *                verification run can never touch the developer's own
 *                prefs.json / drafts.
 *   connect()    attaches to the page target and exposes evaluate() plus real
 *                Input.dispatch* events — synthetic DOM events would bypass the
 *                editor's own key handling and prove nothing.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const DEBUG_PORT = Number(process.env.CDP_PORT || 9333);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function httpJson(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port: DEBUG_PORT, path: urlPath, timeout: 2000 },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}

/** The app's renderer target (not the devtools page, not the PDF export window) */
async function waitForPageTarget(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const list = await httpJson('/json/list');
      const page = list.find(
        (t) => t.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url || '')
      );
      if (page && page.webSocketDebuggerUrl) return page;
    } catch (e) {
      lastErr = e;
    }
    await sleep(250);
  }
  throw new Error(`no renderer target on :${DEBUG_PORT}${lastErr ? ` (${lastErr.message})` : ''}`);
}

class Client {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
      else entry.resolve(msg.result);
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 30000);
    });
  }

  /** Evaluate in the page and return the value. Promises are awaited. */
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(
        `page threw: ${(d.exception && (d.exception.description || d.exception.value)) || d.text}`
      );
    }
    return res.result.value;
  }

  /** Poll a JS expression until it returns truthy */
  async waitFor(expression, timeoutMs = 10000, label = expression) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = await this.evaluate(`return (${expression});`);
      if (last) return last;
      await sleep(150);
    }
    throw new Error(`timed out waiting for: ${label} (last value: ${JSON.stringify(last)})`);
  }

  async key(key, opts = {}) {
    const base = {
      key,
      code: opts.code || key,
      windowsVirtualKeyCode: opts.keyCode || 0,
      nativeVirtualKeyCode: opts.keyCode || 0,
      modifiers: opts.modifiers || 0,
      text: opts.text,
    };
    // keyDown carrying `text` already produces the character; dispatching a
    // separate 'char' event on top of it types everything twice.
    await this.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown' });
    await this.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  }

  async type(text) {
    for (const ch of text) {
      await this.key(ch, { text: ch, code: `Key${ch.toUpperCase()}` });
      await sleep(12);
    }
  }

  /** Real mouse click at viewport coordinates */
  async mouse(x, y, opts = {}) {
    const params = {
      x: Math.round(x),
      y: Math.round(y),
      button: opts.button || 'left',
      buttons: opts.button === 'middle' ? 4 : 1,
      clickCount: 1,
      modifiers: opts.modifiers || 0,
    };
    await this.send('Input.dispatchMouseEvent', { ...params, type: 'mousePressed' });
    await this.send('Input.dispatchMouseEvent', { ...params, type: 'mouseReleased' });
  }

  /** Click the centre of the first element matching `selector` */
  async clickSelector(selector, opts = {}) {
    const box = await this.evaluate(`
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    if (!box) throw new Error(`no element for ${selector}`);
    await this.mouse(box.x, box.y, opts);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already gone */
    }
  }
}

// Note for anyone reaching for it: Electron does not implement the CDP `Browser`
// domain, so there is no Browser.setWindowBounds here — the window can only be
// resized through the app's own controls.

async function connect() {
  const target = await waitForPageTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const client = new Client(ws);
  // Uncaught renderer exceptions are the most useful signal there is when a
  // UI behaviour silently does nothing — collect them instead of losing them.
  client.errors = [];
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.method !== 'Runtime.exceptionThrown') return;
    const d = msg.params && msg.params.exceptionDetails;
    if (!d) return;
    client.errors.push(
      (d.exception && (d.exception.description || d.exception.value)) || d.text || 'unknown'
    );
  });
  await client.send('Runtime.enable');
  return client;
}

/**
 * Spawn the app. The throwaway user-data dir is the important part: prefs and
 * crash drafts are written to app.getPath('userData'), and a test run must not
 * be able to overwrite the real ones.
 */
async function launchApp({ userDataDir, args = [], onExit, bin: customBin } = {}) {
  // A packaged .exe is its own binary and takes no app-directory argument; the
  // dev path runs `electron .` from the repo. Everything else is identical, which
  // is what makes it worth testing the packaged build with the same harness.
  let bin = customBin;
  let leading = [];
  if (!bin) {
    const electron = require('electron');
    bin = typeof electron === 'string' ? electron : String(electron);
    leading = ['.'];
  }
  if (!fs.existsSync(bin)) throw new Error(`binary not found at ${bin}`);
  const dataDir = userDataDir || (await fsp.mkdtemp(path.join(os.tmpdir(), 'md-cdp-')));
  const child = spawn(
    bin,
    [...leading, `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${dataDir}`, ...args],
    { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  child.on('exit', (code) => {
    if (typeof onExit === 'function') onExit(code, log);
  });
  return { child, dataDir, getLog: () => log };
}

/**
 * Open a workspace the way the browser build does — through the folder modal —
 * so the app's own openWorkspace() runs. The Electron button goes to a native
 * picker that cannot be driven, and reaching into the IIFE is not possible.
 */
async function openWorkspace(client, dir) {
  await client.waitFor('!!document.getElementById("btn-open-path")', 15000);
  await client.evaluate(`
    document.getElementById('folder-modal').hidden = false;
    document.getElementById('folder-path-input').value = ${JSON.stringify(dir)};
    return true;
  `);
  await client.clickSelector('#btn-open-path');
  await client.waitFor('document.querySelectorAll("#file-tree .tree-item").length > 0', 15000);
}

/** Open a workspace file by clicking its row in the tree */
async function openFile(client, name) {
  // Match on .tree-name: the row also contains the twistie and the file icon
  await client.evaluate(`
    const rows = [...document.querySelectorAll('#file-tree .tree-item')];
    const row = rows.find((r) => {
      const label = r.querySelector('.tree-name');
      return label && label.textContent.trim() === ${JSON.stringify(name)};
    });
    if (!row) throw new Error('no tree row for ' + ${JSON.stringify(name)});
    row.click();
    return true;
  `);
  await client.waitFor(
    `[...document.querySelectorAll('.pane .tab')].some((t) => t.textContent.includes(${JSON.stringify(
      name
    )}))`,
    15000
  );
  await client.waitFor('!!document.querySelector("pre.vditor-reset, .plain-editor")', 15000);
  // vditor records its initial undo state on an 800ms debounce after mount.
  // Typing inside that window merges the first edit into the baseline (upstream
  // behaviour), so let the document settle before a check touches it.
  await sleep(1100);
}

module.exports = {
  DEBUG_PORT,
  sleep,
  connect,
  launchApp,
  openWorkspace,
  openFile,
};
