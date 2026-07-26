const express = require('express');
const path = require('path');
const fsp = require('fs/promises');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const chokidar = require('chokidar');

const PORT = process.env.PORT || 3456;

// Per-process secret: every /api request and the WS handshake must present it.
// Keeps drive-by web pages (even with DNS rebinding) away from the file API.
const API_TOKEN = crypto.randomBytes(24).toString('hex');
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  verifyClient: ({ req }) => {
    if (!LOOPBACK_HOST_RE.test(req.headers.host || '')) return false;
    try {
      const url = new URL(req.url, 'http://localhost');
      return url.searchParams.get('token') === API_TOKEN;
    } catch {
      return false;
    }
  },
});

/**
 * Vditor injects its icon sprite as an INLINE <script> (addScriptSync), so a
 * bare script-src 'self' breaks its toolbar/popover icons. Allow exactly that
 * one file by hash — computed from the shipped asset at boot, so it can never
 * drift out of sync when the dependency is upgraded.
 */
const VDITOR_ICON_FILE = path.join(
  __dirname,
  '..',
  'node_modules',
  'vditor',
  'dist',
  'js',
  'icons',
  'material.js'
);
const scriptHashes = [];
try {
  const buf = fs.readFileSync(VDITOR_ICON_FILE);
  scriptHashes.push(`'sha256-${crypto.createHash('sha256').update(buf).digest('base64')}'`);
} catch {
  /* asset missing — CSP just stays stricter */
}

const CSP = [
  "default-src 'self'",
  `script-src 'self' ${scriptHashes.join(' ')}`.trim(),
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' data: blob: https: http:",
  'frame-src https: http:',
  "font-src 'self' data:",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

app.use((req, res, next) => {
  if (!LOOPBACK_HOST_RE.test(req.headers.host || '')) {
    return res.status(403).json({ error: 'Forbidden host' });
  }
  res.setHeader('Content-Security-Policy', CSP);
  next();
});
app.use('/api', (req, res, next) => {
  const token = req.headers['x-api-token'] || req.query.token;
  if (token !== API_TOKEN) {
    return res.status(403).json({ error: 'Invalid or missing token' });
  }
  next();
});
app.use(express.json({ limit: '40mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
// Vditor + highlight.js assets served locally (offline-first; no CDN)
app.use('/vendor/vditor', express.static(path.join(__dirname, '..', 'node_modules', 'vditor')));

/** @type {string|null} */
let workspaceRoot = null;
/** @type {import('chokidar').FSWatcher|null} */
let watcher = null;

const IGNORED = [
  /(^|[\\/])\../,
  /node_modules/,
  /\.git/,
  /dist/,
  /build/,
  /\.DS_Store/,
];

const TEXT_EXTS = new Set([
  '.md',
  '.markdown',
  '.mdx',
  '.txt',
  '.json',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.css',
  '.html',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.sh',
  '.ps1',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.xml',
  '.csv',
]);

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(data);
  }
}

function resolveSafe(relOrAbs) {
  if (!workspaceRoot) {
    const err = new Error('No workspace open');
    err.status = 400;
    throw err;
  }
  const abs = path.isAbsolute(relOrAbs)
    ? path.normalize(relOrAbs)
    : path.normalize(path.join(workspaceRoot, relOrAbs));
  const root = path.normalize(workspaceRoot);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    const err = new Error('Path outside workspace');
    err.status = 403;
    throw err;
  }
  return abs;
}

function toRel(abs) {
  return path.relative(workspaceRoot, abs).split(path.sep).join('/');
}

async function buildTree(dirAbs, depth = 0, maxDepth = 12) {
  if (depth > maxDepth) return [];
  let entries;
  try {
    entries = await fsp.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return [];
  }

  const items = [];
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    if (ent.name === 'node_modules') continue;
    const full = path.join(dirAbs, ent.name);
    const rel = toRel(full);
    if (ent.isDirectory()) {
      const children = await buildTree(full, depth + 1, maxDepth);
      items.push({ name: ent.name, path: rel, type: 'dir', children });
    } else {
      items.push({
        name: ent.name,
        path: rel,
        type: 'file',
        ext: path.extname(ent.name).toLowerCase(),
      });
    }
  }

  items.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' });
  });
  return items;
}

function startWatcher(root) {
  if (watcher) {
    watcher.close().catch(() => {});
    watcher = null;
  }
  watcher = chokidar.watch(root, {
    ignored: IGNORED,
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
    depth: 12,
  });

  const notify = (event, filePath) => {
    try {
      const rel = path.relative(root, filePath).split(path.sep).join('/');
      if (!rel || rel.startsWith('..')) return;
      broadcast({ type: 'fs', event, path: rel });
    } catch {
      /* ignore */
    }
  };

  watcher.on('add', (p) => notify('add', p));
  watcher.on('addDir', (p) => notify('addDir', p));
  watcher.on('change', (p) => notify('change', p));
  watcher.on('unlink', (p) => notify('unlink', p));
  watcher.on('unlinkDir', (p) => notify('unlinkDir', p));
}

async function walkFiles(dirAbs, acc = []) {
  let entries;
  try {
    entries = await fsp.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    if (ent.name === 'node_modules') continue;
    const full = path.join(dirAbs, ent.name);
    if (ent.isDirectory()) {
      await walkFiles(full, acc);
    } else {
      const ext = path.extname(ent.name).toLowerCase();
      if (TEXT_EXTS.has(ext) || ext === '') {
        acc.push(full);
      }
    }
  }
  return acc;
}

// ---------- API ----------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, workspace: workspaceRoot });
});

app.get('/api/workspace', (_req, res) => {
  res.json({
    root: workspaceRoot,
    name: workspaceRoot ? path.basename(workspaceRoot) : null,
  });
});

app.post('/api/workspace/open', async (req, res) => {
  try {
    const folder = req.body?.path;
    if (!folder || typeof folder !== 'string') {
      return res.status(400).json({ error: 'path required' });
    }
    const abs = path.normalize(folder.trim());
    const stat = await fsp.stat(abs);
    if (!stat.isDirectory()) {
      return res.status(400).json({ error: 'Not a directory' });
    }
    workspaceRoot = abs;
    startWatcher(abs);
    const tree = await buildTree(abs);
    res.json({ root: abs, name: path.basename(abs), tree });
    broadcast({ type: 'workspace', root: abs, name: path.basename(abs) });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.get('/api/tree', async (_req, res) => {
  try {
    if (!workspaceRoot) return res.json({ root: null, tree: [] });
    const tree = await buildTree(workspaceRoot);
    res.json({ root: workspaceRoot, name: path.basename(workspaceRoot), tree });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/file', async (req, res) => {
  try {
    const rel = req.query.path;
    if (!rel) return res.status(400).json({ error: 'path required' });
    const abs = resolveSafe(String(rel));
    const stat = await fsp.stat(abs);
    if (!stat.isFile()) return res.status(400).json({ error: 'Not a file' });
    const content = await fsp.readFile(abs, 'utf8');
    res.json({
      path: toRel(abs),
      name: path.basename(abs),
      content,
      mtime: stat.mtimeMs,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.put('/api/file', async (req, res) => {
  try {
    const { path: rel, content, baseMtime } = req.body || {};
    if (!rel) return res.status(400).json({ error: 'path required' });
    const abs = resolveSafe(String(rel));
    if (baseMtime !== undefined && baseMtime !== null) {
      try {
        const cur = await fsp.stat(abs);
        if (cur.isFile() && Math.abs(cur.mtimeMs - Number(baseMtime)) > 0.5) {
          return res.status(409).json({ error: 'conflict', mtime: cur.mtimeMs });
        }
      } catch {
        /* file missing on disk — nothing to conflict with */
      }
    }
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, content ?? '', 'utf8');
    const stat = await fsp.stat(abs);
    res.json({ ok: true, path: toRel(abs), mtime: stat.mtimeMs });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.post('/api/file', async (req, res) => {
  try {
    const { path: rel, content = '', type = 'file' } = req.body || {};
    if (!rel) return res.status(400).json({ error: 'path required' });
    const abs = resolveSafe(String(rel));
    if (type === 'dir') {
      await fsp.mkdir(abs, { recursive: true });
    } else {
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      try {
        await fsp.access(abs);
        return res.status(409).json({ error: 'File already exists' });
      } catch {
        /* create */
      }
      await fsp.writeFile(abs, content, 'utf8');
    }
    res.json({ ok: true, path: toRel(abs), type });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.delete('/api/file', async (req, res) => {
  try {
    const rel = req.body?.path || req.query?.path;
    if (!rel) return res.status(400).json({ error: 'path required' });
    const abs = resolveSafe(String(rel));
    const stat = await fsp.stat(abs);
    if (stat.isDirectory()) {
      await fsp.rm(abs, { recursive: true, force: true });
    } else {
      await fsp.unlink(abs);
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.post('/api/rename', async (req, res) => {
  try {
    const { path: rel, newName } = req.body || {};
    if (!rel || !newName) return res.status(400).json({ error: 'path and newName required' });
    if (/[\\/]/.test(newName) || newName === '.' || newName === '..') {
      return res.status(400).json({ error: 'Invalid name' });
    }
    const abs = resolveSafe(String(rel));
    const dest = path.join(path.dirname(abs), newName);
    resolveSafe(dest);
    await fsp.rename(abs, dest);
    res.json({ ok: true, path: toRel(dest) });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

/** Serve workspace files (images for markdown preview) */
app.get('/api/raw', async (req, res) => {
  try {
    const rel = req.query.path;
    if (!rel) return res.status(400).json({ error: 'path required' });
    const abs = resolveSafe(String(rel));
    const stat = await fsp.stat(abs);
    if (!stat.isFile()) return res.status(400).json({ error: 'Not a file' });
    res.sendFile(abs);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

/**
 * Upload image (base64) next to the document under assets/
 * body: { docPath, name?, data (dataURL or base64), mime? }
 */
app.post('/api/upload', async (req, res) => {
  try {
    const { docPath, name, data, mime } = req.body || {};
    if (!data) return res.status(400).json({ error: 'data required' });

    let base64 = data;
    let ext = '.png';
    const m = String(data).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (m) {
      const type = m[1];
      base64 = m[2];
      const map = {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/gif': '.gif',
        'image/webp': '.webp',
        'image/svg+xml': '.svg',
        'image/bmp': '.bmp',
      };
      ext = map[type] || '.png';
    } else if (mime) {
      const map = {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/gif': '.gif',
        'image/webp': '.webp',
      };
      ext = map[mime] || '.png';
    }

    const buf = Buffer.from(base64, 'base64');
    if (buf.length > 25 * 1024 * 1024) {
      return res.status(413).json({ error: 'Image too large (max 25MB)' });
    }

    const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 10);
    const fileName =
      name && /\.[a-z0-9]+$/i.test(name)
        ? name.replace(/[^\w.\-()\u4e00-\u9fff]/g, '_')
        : `paste-${Date.now()}-${hash}${ext}`;

    let assetsDirRel = 'assets';
    if (docPath) {
      const docAbs = resolveSafe(String(docPath));
      const dir = path.dirname(docAbs);
      assetsDirRel = toRel(path.join(dir, 'assets'));
    }
    const assetsAbs = resolveSafe(assetsDirRel);
    await fsp.mkdir(assetsAbs, { recursive: true });
    const fileAbs = path.join(assetsAbs, fileName);
    await fsp.writeFile(fileAbs, buf);

    const rel = toRel(fileAbs);
    // Prefer relative path from document for portable markdown
    let mdPath = rel;
    if (docPath) {
      const docDir = path.posix.dirname(String(docPath).split(path.sep).join('/'));
      const relFromDoc = path.posix.relative(docDir === '.' ? '' : docDir, rel);
      mdPath = relFromDoc.startsWith('.') ? relFromDoc : `./${relFromDoc}`;
    }

    res.json({
      ok: true,
      path: rel,
      mdPath,
      url: `/api/raw?path=${encodeURIComponent(rel)}`,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

/** Global text search across workspace */
app.get('/api/search', async (req, res) => {
  try {
    if (!workspaceRoot) return res.json({ results: [] });
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ results: [] });
    if (q.length > 200) return res.status(400).json({ error: 'Query too long' });

    const caseSensitive = req.query.case === '1';
    const maxResults = Math.min(parseInt(req.query.limit, 10) || 200, 500);
    const files = await walkFiles(workspaceRoot);
    const results = [];
    const needle = caseSensitive ? q : q.toLowerCase();

    for (const fileAbs of files) {
      if (results.length >= maxResults) break;
      const ext = path.extname(fileAbs).toLowerCase();
      // Prefer markdown; still allow others but skip huge binaries by size
      let content;
      try {
        const st = await fsp.stat(fileAbs);
        if (st.size > 2 * 1024 * 1024) continue;
        content = await fsp.readFile(fileAbs, 'utf8');
      } catch {
        continue;
      }
      // skip if binary-ish
      if (content.includes('\u0000')) continue;

      const lines = content.split(/\r?\n/);
      const rel = toRel(fileAbs);
      for (let i = 0; i < lines.length; i++) {
        if (results.length >= maxResults) break;
        const line = lines[i];
        const hay = caseSensitive ? line : line.toLowerCase();
        const idx = hay.indexOf(needle);
        if (idx === -1) continue;
        results.push({
          path: rel,
          name: path.basename(fileAbs),
          line: i + 1,
          column: idx + 1,
          preview: line.trim().slice(0, 240),
          ext,
        });
      }
    }

    res.json({ query: q, count: results.length, results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/drives', async (_req, res) => {
  if (process.platform === 'win32') {
    const drives = [];
    for (let i = 65; i <= 90; i++) {
      const letter = String.fromCharCode(i) + ':\\';
      try {
        await fsp.access(letter);
        drives.push(letter);
      } catch {
        /* skip */
      }
    }
    res.json({ drives });
  } else {
    res.json({ drives: ['/'] });
  }
});

app.get('/api/browse', async (req, res) => {
  try {
    let dir = req.query.path ? String(req.query.path) : process.platform === 'win32' ? 'C:\\' : '/';
    dir = path.normalize(dir);
    const stat = await fsp.stat(dir);
    if (!stat.isDirectory()) return res.status(400).json({ error: 'Not a directory' });
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const dirs = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.')) continue;
      dirs.push({ name: ent.name, path: path.join(dir, ent.name) });
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    res.json({
      path: dir,
      parent: path.dirname(dir) === dir ? null : path.dirname(dir),
      dirs,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'hello',
      workspace: workspaceRoot,
      name: workspaceRoot ? path.basename(workspaceRoot) : null,
    })
  );
});

/**
 * Start HTTP + WebSocket server.
 * @param {{ port?: number, host?: string }} [options]
 * @returns {Promise<{ server: import('http').Server, port: number, host: string, url: string }>}
 */
function startServer(options = {}) {
  const port = options.port !== undefined ? options.port : PORT;
  const host = options.host || '127.0.0.1';

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const url = `http://${host}:${actualPort}`;
      console.log(`\n  Markdown 本地编辑器已启动`);
      console.log(`  访问地址: ${url}/?token=${API_TOKEN}\n`);
      resolve({ server, port: actualPort, host, url, token: API_TOKEN });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function stopServer() {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    try {
      if (watcher) {
        watcher.close().catch(() => {});
        watcher = null;
      }
    } catch {
      /* ignore */
    }

    try {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          /* ignore */
        }
      }
      wss.close(() => {});
    } catch {
      /* ignore */
    }

    if (!server.listening) {
      done();
      return;
    }

    // Node 18.2+: drop keep-alive sockets so close() does not hang
    try {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    } catch {
      /* ignore */
    }

    try {
      server.close(() => done());
    } catch {
      done();
      return;
    }

    // Hard cap — never block app quit on lingering sockets
    setTimeout(done, 400);
  });
}

function getWorkspaceRoot() {
  return workspaceRoot;
}

module.exports = { startServer, stopServer, getWorkspaceRoot, app, server };

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
