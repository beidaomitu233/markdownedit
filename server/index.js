const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const { WebSocketServer } = require('ws');
const chokidar = require('chokidar');

const PORT = process.env.PORT || 3456;
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

/** @type {string|null} */
let workspaceRoot = null;
/** @type {import('chokidar').FSWatcher|null} */
let watcher = null;

const IGNORED = [
  /(^|[\\/])\../, // dotfiles
  /node_modules/,
  /\.git/,
  /dist/,
  /build/,
  /\.DS_Store/,
];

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
      items.push({
        name: ent.name,
        path: rel,
        type: 'dir',
        children,
      });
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
    res.json({
      root: abs,
      name: path.basename(abs),
      tree,
    });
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
    const { path: rel, content } = req.body || {};
    if (!rel) return res.status(400).json({ error: 'path required' });
    const abs = resolveSafe(String(rel));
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
    resolveSafe(dest); // ensure still inside workspace
    await fsp.rename(abs, dest);
    res.json({ ok: true, path: toRel(dest) });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.get('/api/drives', async (_req, res) => {
  // Windows: list available drive letters; others: common roots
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
    let dir = req.query.path ? String(req.query.path) : (process.platform === 'win32' ? 'C:\\' : '/');
    dir = path.normalize(dir);
    const stat = await fsp.stat(dir);
    if (!stat.isDirectory()) return res.status(400).json({ error: 'Not a directory' });
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const dirs = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.')) continue;
      dirs.push({
        name: ent.name,
        path: path.join(dir, ent.name),
      });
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

// SPA fallback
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

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Markdown 本地编辑器已启动`);
  console.log(`  打开浏览器访问: http://127.0.0.1:${PORT}\n`);
});
