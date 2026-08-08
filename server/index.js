const express = require('express');
const path = require('path');
const fsp = require('fs/promises');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const vm = require('vm');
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

const IGNORED = [/(^|[\\/])\../, /node_modules/, /\.git/, /dist/, /build/, /\.DS_Store/];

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

/*
 * Text decoding.
 *
 * Reading everything as UTF-8 turns a legacy Chinese-Windows file (GBK / CP936,
 * which is what most .txt files written by older tools on this platform are)
 * into a wall of U+FFFD — and then saving would write that damage back. The
 * check is a strict UTF-8 decode: it throws on the first invalid sequence, and
 * valid UTF-8 is never valid-looking GBK by accident in the other direction, so
 * "not UTF-8" is a reliable signal to try GBK.
 *
 * There is no GBK *encoder* in Node, so a GBK file can only ever be written back
 * as UTF-8. That is a change to the user's file, so the client says so before the
 * first save rather than converting silently.
 */
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function isValidUtf8(buf) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

/** @returns {{content: string, encoding: 'utf8'|'gbk', bom: boolean}} */
function decodeText(buf) {
  const bom = buf.length >= 3 && buf.subarray(0, 3).equals(UTF8_BOM);
  const body = bom ? buf.subarray(3) : buf;
  if (bom || isValidUtf8(body)) {
    return { content: body.toString('utf8'), encoding: 'utf8', bom };
  }
  try {
    return { content: new TextDecoder('gbk').decode(body), encoding: 'gbk', bom: false };
  } catch {
    // No GBK decoder available (ICU-less build): fall back rather than fail
    return { content: body.toString('utf8'), encoding: 'utf8', bom: false };
  }
}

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
  const clientPath = normalizeClientPath(relOrAbs);
  const abs = path.isAbsolute(clientPath)
    ? path.normalize(clientPath)
    : path.normalize(path.join(workspaceRoot, clientPath));
  const root = path.normalize(workspaceRoot);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    const err = new Error('Path outside workspace');
    err.status = 403;
    throw err;
  }
  return abs;
}

/**
 * API paths may come from another platform (or an attacker) and therefore use
 * either slash. Treat both as separators before containment checks; otherwise
 * `..\secret` is traversal on Windows but only a missing literal filename on
 * Linux, producing a 500 and inconsistent security behaviour.
 */
function normalizeClientPath(value, separator = path.sep) {
  const raw = String(value || '');
  return separator === '/' ? raw.replace(/\\/g, '/') : raw.replace(/\//g, '\\');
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
      // The search file list is derived from the tree — anything that adds or
      // removes an entry must drop it (plain `change` is revalidated by mtime).
      if (event !== 'change') invalidateSearchFileList();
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

// ---------- search index ----------

/*
 * Search used to re-walk the whole tree and re-read every file on each
 * keystroke (the overlay fires one request per 280ms of typing). Two caches
 * remove almost all of that work without adding a dependency:
 *   - the candidate file list, dropped whenever the watcher sees the tree
 *     change (plus a TTL so an unwatched workspace still recovers);
 *   - file text, keyed by (mtime, size), so revalidating costs one stat.
 */
const SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024;
const SEARCH_TEXT_CACHE_BYTES = 24 * 1024 * 1024;
const SEARCH_READ_CONCURRENCY = 16;
const SEARCH_BUDGET_MS = 5000;
const SEARCH_FILE_LIST_TTL_MS = 30000;
const REGEX_FILE_TIMEOUT_MS = 300;
const SEARCH_MAX_HITS_PER_LINE = 8;
const SEARCH_PREVIEW_MAX = 240;

/** @type {{root: string, key: string, files: string[], at: number}|null} */
let searchFileList = null;
/** @type {Map<string, {mtimeMs: number, size: number, text: string|null}>} */
const searchTextCache = new Map();
let searchTextCacheBytes = 0;
/** @type {{root: string, mtimeMs: number, rules: Array<object>}|null} */
let gitignoreCache = null;

function invalidateSearchFileList() {
  searchFileList = null;
}

function resetSearchCaches() {
  searchFileList = null;
  searchTextCache.clear();
  searchTextCacheBytes = 0;
  gitignoreCache = null;
}

function cacheSearchText(abs, st, text) {
  const prev = searchTextCache.get(abs);
  if (prev) {
    searchTextCacheBytes -= prev.text ? prev.text.length * 2 : 0;
    searchTextCache.delete(abs);
  }
  searchTextCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, text });
  searchTextCacheBytes += text ? text.length * 2 : 0;
  // Map iterates in insertion order, so evicting from the front is plain FIFO
  for (const key of searchTextCache.keys()) {
    if (searchTextCacheBytes <= SEARCH_TEXT_CACHE_BYTES || key === abs) break;
    const gone = searchTextCache.get(key);
    searchTextCacheBytes -= gone.text ? gone.text.length * 2 : 0;
    searchTextCache.delete(key);
  }
}

/** File text for search, or null when the file must be skipped (binary/huge). */
async function readSearchText(abs) {
  let st;
  try {
    st = await fsp.stat(abs);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  const cached = searchTextCache.get(abs);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.text;

  let text = null;
  if (st.size > 0 && st.size <= SEARCH_MAX_FILE_BYTES) {
    try {
      const buf = await fsp.readFile(abs);
      // A NUL byte in the first 8 KiB is the cheap, universal "binary" tell.
      // Deciding on the Buffer avoids decoding megabytes of garbage as UTF-8.
      // Same decoder as /api/file, so a GBK document is searchable in Chinese
      // instead of matching nothing.
      if (!buf.subarray(0, 8192).includes(0)) text = decodeText(buf).content;
    } catch {
      text = null;
    }
  }
  // Skipped files are cached too: the decision then costs a stat, not a read.
  cacheSearchText(abs, st, text);
  return text;
}

/**
 * Minimal .gitignore support (workspace root only) — enough to keep dist/,
 * out/, coverage/ … out of a search without pulling in a glob dependency.
 * Syntax this cannot represent faithfully (character classes) is dropped
 * rather than guessed at, so a rule can never hide more than git would.
 */
function compileGitignoreRule(line) {
  let pattern = line.trim();
  if (!pattern || pattern.startsWith('#')) return null;
  const negate = pattern.startsWith('!');
  if (negate) pattern = pattern.slice(1);
  const dirOnly = pattern.endsWith('/');
  if (dirOnly) pattern = pattern.replace(/\/+$/, '');
  if (!pattern || pattern.includes('[')) return null;
  // A slash anywhere but the tail anchors the pattern to the workspace root
  const rooted = pattern.includes('/');
  if (pattern.startsWith('/')) pattern = pattern.slice(1);

  let src = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*' && pattern[i + 1] === '*') {
      i++;
      if (pattern[i + 1] === '/') {
        i++;
        src += '(?:.*/)?';
      } else {
        src += '.*';
      }
    } else if (ch === '*') {
      src += '[^/]*';
    } else if (ch === '?') {
      src += '[^/]';
    } else {
      src += ch.replace(/[.+^${}()|\\]/g, '\\$&');
    }
  }
  try {
    // Trailing (?:/.*)? so an ignored directory also swallows its contents
    return { re: new RegExp(`${rooted ? '^' : '^(?:.*/)?'}${src}(?:/.*)?$`), dirOnly, negate };
  } catch {
    return null;
  }
}

async function loadGitignoreRules(root) {
  const file = path.join(root, '.gitignore');
  let st = null;
  try {
    st = await fsp.stat(file);
  } catch {
    /* no .gitignore — nothing to honour */
  }
  const mtimeMs = st ? st.mtimeMs : 0;
  if (gitignoreCache && gitignoreCache.root === root && gitignoreCache.mtimeMs === mtimeMs) {
    return gitignoreCache.rules;
  }
  let rules = [];
  if (st) {
    try {
      const txt = await fsp.readFile(file, 'utf8');
      rules = txt.split(/\r?\n/).map(compileGitignoreRule).filter(Boolean);
    } catch {
      rules = [];
    }
  }
  gitignoreCache = { root, mtimeMs, rules };
  return rules;
}

function isGitignored(rules, rel, isDir) {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    if (!rule.re.test(rel)) continue;
    ignored = !rule.negate; // last matching rule wins, same as git
  }
  return ignored;
}

async function walkFiles(dirAbs, rules, acc = []) {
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
      if (rules.length && isGitignored(rules, toRel(full), true)) continue;
      await walkFiles(full, rules, acc);
    } else {
      const ext = path.extname(ent.name).toLowerCase();
      if (!TEXT_EXTS.has(ext) && ext !== '') continue;
      if (rules.length && isGitignored(rules, toRel(full), false)) continue;
      acc.push(full);
    }
  }
  return acc;
}

async function getSearchFiles(root, useGitignore) {
  const key = useGitignore ? 'gitignore' : 'all';
  if (
    searchFileList &&
    searchFileList.root === root &&
    searchFileList.key === key &&
    Date.now() - searchFileList.at < SEARCH_FILE_LIST_TTL_MS
  ) {
    return searchFileList.files;
  }
  const rules = useGitignore ? await loadGitignoreRules(root) : [];
  const files = await walkFiles(root, rules, []);
  searchFileList = { root, key, files, at: Date.now() };
  return files;
}

// ---------- search matching ----------

/**
 * Match spans per line, as [lineIndex, lineText, [[start, length], …]].
 * Deliberately free of closure references: the exact same source is
 * re-instantiated inside a vm context by scanTextGuarded().
 *
 * `var` throughout, and that is not an oversight: the body is stringified with
 * Function.prototype.toString and re-parsed inside a vm context, so it must
 * stay valid in the loosest possible parse mode with no reliance on the
 * surrounding scope.
 */
/* eslint-disable no-var */
function scanText(content, re, maxLines, maxPerLine) {
  re.lastIndex = 0;
  // One pass over the whole file first. Most files do not match at all, and
  // splitting every one of them into lines is what made search slow.
  if (!re.test(content)) return [];
  var lines = content.split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length && out.length < maxLines; i++) {
    var line = lines[i];
    re.lastIndex = 0;
    var spans = [];
    var m;
    while ((m = re.exec(line)) !== null) {
      if (m[0].length === 0) {
        // Zero-width patterns (^, a*) never advance lastIndex on their own
        re.lastIndex++;
        continue;
      }
      spans.push([m.index, m[0].length]);
      if (spans.length >= maxPerLine) break;
    }
    if (spans.length) out.push([i, line, spans]);
  }
  return out;
}
/* eslint-enable no-var */

/*
 * A user-supplied regex can backtrack catastrophically and there is no way to
 * abort a RegExp once V8 has entered it — a single bad pattern would wedge the
 * whole server. Running the scan through vm.Script lets V8's execution
 * termination fire on a timeout (verified against /(a+)+b/ on a 40-char line),
 * so the worst case is a skipped file. Literal/whole-word searches build their
 * pattern from escaped input, cannot blow up, and stay on the direct path.
 */
const SCAN_SETUP = new vm.Script(`var __scan = ${scanText.toString()};`);
const SCAN_CALL = new vm.Script('__out = __scan(__content, __re, __maxLines, __maxPerLine);');
let scanContext = null;

function scanTextGuarded(content, re, maxLines, maxPerLine) {
  if (!scanContext) {
    scanContext = vm.createContext({});
    SCAN_SETUP.runInContext(scanContext);
  }
  const ctx = scanContext;
  ctx.__content = content;
  ctx.__re = re;
  ctx.__maxLines = maxLines;
  ctx.__maxPerLine = maxPerLine;
  try {
    SCAN_CALL.runInContext(ctx, { timeout: REGEX_FILE_TIMEOUT_MS });
  } catch {
    // Terminated mid-execution: the context is not guaranteed sane, drop it
    scanContext = null;
    const err = new Error('regex timeout');
    err.code = 'REGEX_TIMEOUT';
    throw err;
  }
  const out = ctx.__out;
  ctx.__content = '';
  ctx.__out = null;
  return out;
}

function escapeRegExpSource(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * `\b` only yields a boundary next to an ASCII word character, so wrapping a
 * CJK query in it would match nothing at all instead of "the whole word".
 * For a literal query the edge characters are known, so pin only the sides
 * where a boundary can actually exist; a raw regex has to take \b on both.
 */
function withWordBoundaries(source, literal) {
  if (literal === null) return `\\b(?:${source})\\b`;
  const head = /[A-Za-z0-9_]/.test(literal[0]) ? '\\b' : '';
  const tail = /[A-Za-z0-9_]/.test(literal[literal.length - 1]) ? '\\b' : '';
  return `${head}(?:${source})${tail}`;
}

function buildSearchRegExp(q, { regex, word, caseSensitive }) {
  let source = regex ? q : escapeRegExpSource(q);
  if (word) source = withWordBoundaries(source, regex ? null : q);
  try {
    return new RegExp(source, caseSensitive ? 'g' : 'gi');
  } catch (e) {
    const err = new Error(`无效的正则表达式：${e.message}`);
    err.status = 400;
    throw err;
  }
}

/**
 * Preview text plus the match offsets *inside that preview*, so the client can
 * highlight without re-deriving the pattern (which it cannot do correctly in
 * regex mode). Long lines are windowed around the first match.
 */
function buildSearchPreview(line, spans) {
  const lead = line.length - line.trimStart().length;
  const trimmed = line.trim();
  const first = spans[0][0] - lead;
  const offset = first > SEARCH_PREVIEW_MAX - 80 ? Math.max(0, first - 60) : 0;
  const preview = trimmed.slice(offset, offset + SEARCH_PREVIEW_MAX);
  const ranges = [];
  for (const span of spans) {
    const start = span[0] - lead - offset;
    if (start < 0 || start >= preview.length) continue;
    ranges.push([start, Math.min(span[1], preview.length - start)]);
  }
  return { preview, previewOffset: offset, ranges };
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
    // Every search cache is scoped to a root; switching workspaces makes all of
    // them dead weight (the text cache in particular can hold 24 MB).
    resetSearchCaches();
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
    const decoded = decodeText(await fsp.readFile(abs));
    res.json({
      path: toRel(abs),
      name: path.basename(abs),
      content: decoded.content,
      encoding: decoded.encoding,
      bom: decoded.bom,
      size: stat.size,
      mtime: stat.mtimeMs,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

/**
 * Lightweight metadata for binary previews. Reading an image or video through
 * /api/file would decode the complete binary as text and then JSON-encode it,
 * which is both wasteful and capable of freezing the renderer for large media.
 */
app.get('/api/file/meta', async (req, res) => {
  try {
    const rel = req.query.path;
    if (!rel) return res.status(400).json({ error: 'path required' });
    const abs = resolveSafe(String(rel));
    const stat = await fsp.stat(abs);
    if (!stat.isFile()) return res.status(400).json({ error: 'Not a file' });
    res.json({
      path: toRel(abs),
      name: path.basename(abs),
      size: stat.size,
      mtime: stat.mtimeMs,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.put('/api/file', async (req, res) => {
  try {
    const { path: rel, content, baseMtime, bom } = req.body || {};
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
    // A file that had a UTF-8 BOM keeps it: dropping it is a change to the file
    // that some Windows tools do notice, and nobody asked for it.
    const body = Buffer.from(String(content ?? ''), 'utf8');
    await fsp.writeFile(abs, bom ? Buffer.concat([UTF8_BOM, body]) : body);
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

/**
 * Move a file or folder into another folder (tree drag & drop).
 * body: { path, toDir }  — both workspace-relative; toDir '' is the root.
 *
 * Every refusal below is a case where fs.rename would either destroy data or
 * corrupt the tree, and none of them is something the client can be trusted to
 * have checked: a dragged folder must not be dropped inside itself (rename would
 * fail or, on some filesystems, orphan the subtree), and an existing name at the
 * destination must never be silently overwritten.
 */
app.post('/api/move', async (req, res) => {
  try {
    const { path: rel, toDir } = req.body || {};
    if (typeof rel !== 'string' || !rel) return res.status(400).json({ error: 'path required' });
    if (typeof toDir !== 'string') return res.status(400).json({ error: 'toDir required' });
    const abs = resolveSafe(rel);
    const destDir = resolveSafe(toDir === '' ? '.' : toDir);
    const root = path.normalize(workspaceRoot);
    if (abs === root) return res.status(400).json({ error: '不能移动工作区根目录' });

    const srcStat = await fsp.stat(abs);
    const destStat = await fsp.stat(destDir).catch(() => null);
    if (!destStat || !destStat.isDirectory()) {
      return res.status(400).json({ error: '目标不是文件夹' });
    }
    if (path.dirname(abs) === destDir) {
      return res.json({ ok: true, path: toRel(abs), moved: false });
    }
    if (srcStat.isDirectory() && (destDir === abs || destDir.startsWith(abs + path.sep))) {
      return res.status(400).json({ error: '不能把文件夹移动到它自己里面' });
    }
    const dest = path.join(destDir, path.basename(abs));
    resolveSafe(dest);
    if (
      await fsp.access(dest).then(
        () => true,
        () => false
      )
    ) {
      return res.status(409).json({ error: '目标文件夹里已经有同名文件' });
    }
    await fsp.rename(abs, dest);
    res.json({ ok: true, path: toRel(dest), moved: true });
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
 * Where a pasted image is written, relative to the workspace.
 *   sibling (default) <docDir>/assets
 *   perDoc            <docDir>/assets/<document name without extension>
 *   root              <workspaceRoot>/assets
 * An unknown rule falls back to `sibling` rather than erroring: a stale client
 * preference must not make pasting an image fail.
 */
function assetsDirFor(docPath, rule) {
  if (!docPath || rule === 'root') return 'assets';
  const docAbs = resolveSafe(String(docPath));
  const dir = path.dirname(docAbs);
  if (rule === 'perDoc') {
    const base = path.basename(docAbs).replace(/\.[^.]+$/, '') || 'doc';
    return toRel(path.join(dir, 'assets', base));
  }
  return toRel(path.join(dir, 'assets'));
}

/**
 * Upload image (base64) into the configured assets directory
 * body: { docPath, name?, data (dataURL or base64), mime?, dir? }
 */
app.post('/api/upload', async (req, res) => {
  try {
    const { docPath, name, data, mime, dir: dirRule } = req.body || {};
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

    const assetsDirRel = assetsDirFor(docPath, dirRule);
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

/**
 * Global text search across the workspace.
 * Query: q, case=1 (case sensitive), regex=1, word=1 (whole word),
 *        limit, gitignore=0 (do not honour the root .gitignore).
 */
app.get('/api/search', async (req, res) => {
  const startedAt = Date.now();
  try {
    if (!workspaceRoot) return res.json({ query: '', count: 0, results: [] });
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ query: '', count: 0, results: [] });
    // Also the first line of defence against a pathological pattern
    if (q.length > 200) return res.status(400).json({ error: '搜索内容过长（最多 200 字符）' });

    const caseSensitive = req.query.case === '1';
    const useRegex = req.query.regex === '1';
    const wholeWord = req.query.word === '1';
    const useGitignore = req.query.gitignore !== '0';
    const maxResults = Math.min(parseInt(req.query.limit, 10) || 200, 500);
    const re = buildSearchRegExp(q, { regex: useRegex, word: wholeWord, caseSensitive });

    const files = await getSearchFiles(workspaceRoot, useGitignore);
    const deadline = startedAt + SEARCH_BUDGET_MS;
    const results = [];
    let scanned = 0;
    let timedOut = 0;
    let truncated = false;

    batches: for (let i = 0; i < files.length; i += SEARCH_READ_CONCURRENCY) {
      if (Date.now() > deadline) {
        truncated = true;
        break;
      }
      const batch = files.slice(i, i + SEARCH_READ_CONCURRENCY);
      // Reads are the bottleneck and they are independent — overlap them, but
      // in bounded batches so a huge workspace cannot exhaust the fd table.
      const texts = await Promise.all(batch.map(readSearchText));

      for (let b = 0; b < batch.length; b++) {
        const content = texts[b];
        if (content === null) continue;
        scanned++;

        let hits;
        try {
          hits = useRegex
            ? scanTextGuarded(content, re, maxResults, SEARCH_MAX_HITS_PER_LINE)
            : scanText(content, re, maxResults, SEARCH_MAX_HITS_PER_LINE);
        } catch (err) {
          if (err.code === 'REGEX_TIMEOUT') {
            timedOut++;
            continue;
          }
          throw err;
        }
        if (!hits || !hits.length) continue;

        const abs = batch[b];
        const rel = toRel(abs);
        const name = path.basename(abs);
        const ext = path.extname(abs).toLowerCase();
        // How many times this exact text already matched earlier in the file.
        // The client uses it to pick the right occurrence in the rendered DOM,
        // which has no line numbers to aim at.
        const occurrences = new Map();

        for (const hit of hits) {
          const line = hit[1];
          const spans = hit[2];
          const match = line.substr(spans[0][0], spans[0][1]);
          const key = caseSensitive ? match : match.toLowerCase();
          const occ = occurrences.get(key) || 0;
          occurrences.set(key, occ + spans.length);

          const preview = buildSearchPreview(line, spans);
          results.push({
            path: rel,
            name,
            ext,
            line: hit[0] + 1,
            column: spans[0][0] + 1,
            match,
            occ,
            preview: preview.preview,
            previewOffset: preview.previewOffset,
            ranges: preview.ranges,
          });
          if (results.length >= maxResults) {
            truncated = true;
            break batches;
          }
        }
      }
    }

    res.json({
      query: q,
      count: results.length,
      results,
      truncated,
      timedOut,
      scanned,
      files: files.length,
      elapsed: Date.now() - startedAt,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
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

module.exports = { startServer, stopServer, getWorkspaceRoot, normalizeClientPath, app, server };

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
