'use strict';

const test = require('node:test');
const { before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fsp = require('node:fs/promises');

const WebSocket = require('ws');
const { startServer, stopServer, normalizeClientPath } = require('../server/index.js');

let port = 0;
let token = '';
let workspace = '';

// 1x1 transparent PNG — used to prove /api/raw streams bytes untouched.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/**
 * Minimal HTTP client. `fetch` cannot forge a Host header (it is a forbidden
 * header in undici), and the Host whitelist is exactly what needs testing.
 */
function request(pathname, options = {}) {
  const { method = 'GET', token: tok, host, body } = options;
  return new Promise((resolve, reject) => {
    const headers = {};
    if (tok) headers['X-Api-Token'] = tok;
    if (host) headers.Host = host;
    let payload = null;
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body));
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(payload.length);
    }
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* not JSON (static assets, images) */
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const q = (p) => encodeURIComponent(p);

before(async () => {
  workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'mdedit-test-'));
  await fsp.writeFile(path.join(workspace, 'doc.md'), '# 标题\n\n正文\n', 'utf8');
  await fsp.mkdir(path.join(workspace, 'assets'), { recursive: true });
  await fsp.writeFile(path.join(workspace, 'assets', 'pic.png'), PNG);
  // Outside the workspace — the traversal tests must not be able to reach it.
  await fsp.writeFile(path.join(os.tmpdir(), 'mdedit-outside.md'), 'secret', 'utf8');

  const info = await startServer({ port: 0 });
  port = info.port;
  token = info.token;

  const res = await request('/api/workspace/open', {
    method: 'POST',
    token,
    body: { path: workspace },
  });
  assert.equal(res.status, 200);
});

after(async () => {
  await stopServer();
  await fsp.rm(workspace, { recursive: true, force: true }).catch(() => {});
  await fsp.rm(path.join(os.tmpdir(), 'mdedit-outside.md'), { force: true }).catch(() => {});
});

// ───────── auth (P0-9) ─────────

test('no token → 403', async () => {
  const res = await request('/api/health');
  assert.equal(res.status, 403);
  assert.equal(res.json.error, 'Invalid or missing token');
});

test('wrong token → 403', async () => {
  const res = await request('/api/health', { token: 'deadbeef' });
  assert.equal(res.status, 403);
});

test('token accepted in header and in query string', async () => {
  const viaHeader = await request('/api/health', { token });
  assert.equal(viaHeader.status, 200);
  assert.equal(viaHeader.json.ok, true);

  // <img src> cannot carry headers, so the query form has to keep working.
  const viaQuery = await request(`/api/health?token=${q(token)}`);
  assert.equal(viaQuery.status, 200);
});

test('every /api route is behind the token, not just some', async () => {
  const routes = [
    ['GET', '/api/tree'],
    ['GET', '/api/workspace'],
    ['GET', `/api/file?path=${q('doc.md')}`],
    ['GET', `/api/raw?path=${q('doc.md')}`],
    ['GET', '/api/search?q=x'],
    ['GET', '/api/drives'],
    ['GET', '/api/browse'],
    ['POST', '/api/upload'],
    ['POST', '/api/rename'],
    ['PUT', '/api/file'],
    ['DELETE', '/api/file'],
  ];
  for (const [method, url] of routes) {
    const res = await request(url, { method });
    assert.equal(res.status, 403, `${method} ${url} should be 403 without a token`);
  }
});

// ───────── Host whitelist / DNS rebinding (P0-9) ─────────

test('non-loopback Host header → 403, even with a valid token', async () => {
  const res = await request('/api/health', { token, host: 'attacker.example.com' });
  assert.equal(res.status, 403);
  assert.equal(res.json.error, 'Forbidden host');
});

test('Host whitelist also guards the static page', async () => {
  const res = await request('/', { host: 'attacker.example.com' });
  assert.equal(res.status, 403);
});

test('localhost and [::1] hosts are allowed', async () => {
  for (const host of [`localhost:${port}`, `[::1]:${port}`, '127.0.0.1']) {
    const res = await request('/api/health', { token, host });
    assert.equal(res.status, 200, host);
  }
});

// ───────── CSP (P0-10) ─────────

test('every response carries the CSP header', async () => {
  const res = await request('/');
  const csp = res.headers['content-security-policy'];
  assert.ok(csp, 'CSP header missing');
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  // The vditor icon sprite is allowed by hash, never by 'unsafe-inline'.
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /script-src[^;]*'sha256-[A-Za-z0-9+/=]+'/);
});

// ───────── path containment ─────────

test('client paths normalize both slash styles on every host OS', () => {
  assert.equal(normalizeClientPath('..\\secret.md', '/'), '../secret.md');
  assert.equal(normalizeClientPath('../secret.md', '\\'), '..\\secret.md');
});

test('paths outside the workspace are rejected', async () => {
  for (const p of [
    '../mdedit-outside.md',
    '..\\mdedit-outside.md',
    path.join(os.tmpdir(), 'mdedit-outside.md'),
  ]) {
    const res = await request(`/api/file?path=${q(p)}`, { token });
    assert.equal(res.status, 403, p);
    assert.equal(res.json.error, 'Path outside workspace');
  }
});

test('rename cannot smuggle a path separator into the new name', async () => {
  const res = await request('/api/rename', {
    method: 'POST',
    token,
    body: { path: 'doc.md', newName: '../escaped.md' },
  });
  assert.equal(res.status, 400);
});

// ───────── read / write / conflict (P0-3) ─────────

test('GET /api/file returns content and mtime', async () => {
  const res = await request(`/api/file?path=${q('doc.md')}`, { token });
  assert.equal(res.status, 200);
  assert.equal(res.json.content, '# 标题\n\n正文\n');
  assert.equal(res.json.path, 'doc.md');
  assert.equal(typeof res.json.mtime, 'number');
});

test('PUT with the current mtime saves and returns the new mtime', async () => {
  const before = await request(`/api/file?path=${q('doc.md')}`, { token });
  const res = await request('/api/file', {
    method: 'PUT',
    token,
    body: { path: 'doc.md', content: '# 新标题\n', baseMtime: before.json.mtime },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(typeof res.json.mtime, 'number');

  const after = await request(`/api/file?path=${q('doc.md')}`, { token });
  assert.equal(after.json.content, '# 新标题\n');
});

test('PUT with a stale mtime → 409 and the file is left untouched', async () => {
  const current = await request(`/api/file?path=${q('doc.md')}`, { token });
  const res = await request('/api/file', {
    method: 'PUT',
    token,
    body: { path: 'doc.md', content: '被覆盖了', baseMtime: current.json.mtime - 5000 },
  });
  assert.equal(res.status, 409);
  assert.equal(res.json.error, 'conflict');
  // The client needs the on-disk mtime to offer "overwrite" without a second round trip.
  assert.equal(typeof res.json.mtime, 'number');

  const after = await request(`/api/file?path=${q('doc.md')}`, { token });
  assert.equal(after.json.content, '# 新标题\n');
});

test('PUT without baseMtime overwrites (used by the explicit "overwrite" choice)', async () => {
  const res = await request('/api/file', {
    method: 'PUT',
    token,
    body: { path: 'doc.md', content: '强制覆盖\n' },
  });
  assert.equal(res.status, 200);
  const after = await request(`/api/file?path=${q('doc.md')}`, { token });
  assert.equal(after.json.content, '强制覆盖\n');
});

test('PUT creates missing parent directories', async () => {
  const res = await request('/api/file', {
    method: 'PUT',
    token,
    body: { path: 'nested/deep/new.md', content: 'x' },
  });
  assert.equal(res.status, 200);
  assert.equal(await fsp.readFile(path.join(workspace, 'nested', 'deep', 'new.md'), 'utf8'), 'x');
});

test('POST /api/file refuses to clobber an existing file', async () => {
  const first = await request('/api/file', {
    method: 'POST',
    token,
    body: { path: 'created.md', content: '一' },
  });
  assert.equal(first.status, 200);
  const second = await request('/api/file', {
    method: 'POST',
    token,
    body: { path: 'created.md', content: '二' },
  });
  assert.equal(second.status, 409);
  assert.equal(await fsp.readFile(path.join(workspace, 'created.md'), 'utf8'), '一');
});

// ───────── /api/raw ─────────

test('/api/raw streams the file bytes unchanged', async () => {
  const res = await request(`/api/raw?path=${q('assets/pic.png')}&token=${q(token)}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.buffer, PNG);
});

test('/api/file/meta reports binary metadata without decoding the file', async () => {
  const res = await request(`/api/file/meta?path=${q('assets/pic.png')}`, { token });
  assert.equal(res.status, 200);
  assert.equal(res.json.path, 'assets/pic.png');
  assert.equal(res.json.name, 'pic.png');
  assert.equal(res.json.size, PNG.length);
  assert.equal(typeof res.json.mtime, 'number');
  assert.equal(Object.hasOwn(res.json, 'content'), false);
});

test('/api/raw on a directory → 400', async () => {
  const res = await request(`/api/raw?path=${q('assets')}`, { token });
  assert.equal(res.status, 400);
});

const exists = (p) =>
  fsp.access(p).then(
    () => true,
    () => false
  );

// ───────── encoding detection ─────────
/*
 * A legacy Chinese-Windows file is GBK, and reading it as UTF-8 produces U+FFFD
 * for every character — which a later save would write back as the actual file
 * content. Detection has to happen before the string ever exists.
 */

test('/api/file decodes a GBK document and says so', async () => {
  // 中文测试 in GBK (CP936)
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0x0a]);
  await fsp.writeFile(path.join(workspace, 'legacy.txt'), gbk);
  const res = await request(`/api/file?path=${q('legacy.txt')}`, { token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.encoding, 'gbk');
  assert.equal(res.json.content, '中文测试\n');
  assert.ok(!res.json.content.includes('\uFFFD'), 'no replacement characters');
});

test('/api/file leaves valid UTF-8 alone', async () => {
  await fsp.writeFile(path.join(workspace, 'modern.md'), '# 中文测试\n', 'utf8');
  const res = await request(`/api/file?path=${q('modern.md')}`, { token });
  assert.equal(res.json.encoding, 'utf8');
  assert.equal(res.json.bom, false);
  assert.equal(res.json.content, '# 中文测试\n');
});

test('/api/file reports a UTF-8 BOM and strips it from the content', async () => {
  await fsp.writeFile(
    path.join(workspace, 'bom.md'),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# 有 BOM\n', 'utf8')])
  );
  const res = await request(`/api/file?path=${q('bom.md')}`, { token });
  assert.equal(res.json.encoding, 'utf8');
  assert.equal(res.json.bom, true);
  assert.equal(res.json.content, '# 有 BOM\n');
});

test('/api/file PUT keeps a BOM when told to, and never adds one otherwise', async () => {
  const withBom = await request('/api/file', {
    method: 'PUT',
    token,
    body: { path: 'bom.md', content: '# 改了\n', bom: true },
  });
  assert.equal(withBom.status, 200, withBom.text);
  const raw = await fsp.readFile(path.join(workspace, 'bom.md'));
  assert.deepEqual(raw.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));

  await request('/api/file', {
    method: 'PUT',
    token,
    body: { path: 'modern.md', content: '# 改了\n' },
  });
  const plain = await fsp.readFile(path.join(workspace, 'modern.md'));
  assert.notDeepEqual(plain.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
});

test('search finds Chinese text inside a GBK file', async () => {
  // Reading it as UTF-8 would leave nothing to match
  const res = await request(`/api/search?q=${q('中文测试')}&token=${q(token)}`);
  assert.equal(res.status, 200, res.text);
  assert.ok(
    res.json.results.some((r) => r.path === 'legacy.txt'),
    `GBK file not found: ${JSON.stringify(res.json.results.map((r) => r.path))}`
  );
});

// ───────── /api/move: tree drag & drop ─────────
/*
 * The client only decides *where* a drop landed; every rule about whether the
 * move is legal has to be enforced here, because each refusal below is a case
 * where a bare fs.rename would lose data or wreck the tree.
 */

test('/api/move moves a file into a folder', async () => {
  await fsp.mkdir(path.join(workspace, 'box'), { recursive: true });
  await fsp.writeFile(path.join(workspace, 'movable.md'), '# m\n', 'utf8');
  const res = await request('/api/move', {
    method: 'POST',
    token,
    body: { path: 'movable.md', toDir: 'box' },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.path, 'box/movable.md');
  assert.equal(await fsp.readFile(path.join(workspace, 'box', 'movable.md'), 'utf8'), '# m\n');
  assert.equal(await exists(path.join(workspace, 'movable.md')), false);
});

test('/api/move back to the workspace root', async () => {
  const res = await request('/api/move', {
    method: 'POST',
    token,
    body: { path: 'box/movable.md', toDir: '' },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.path, 'movable.md');
});

test('/api/move into the same folder is a no-op, not an error', async () => {
  const res = await request('/api/move', {
    method: 'POST',
    token,
    body: { path: 'movable.md', toDir: '' },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.moved, false);
});

test('/api/move refuses to overwrite an existing name', async () => {
  await fsp.writeFile(path.join(workspace, 'box', 'movable.md'), 'keep me\n', 'utf8');
  const res = await request('/api/move', {
    method: 'POST',
    token,
    body: { path: 'movable.md', toDir: 'box' },
  });
  assert.equal(res.status, 409);
  // both files still there, neither clobbered
  assert.equal(await fsp.readFile(path.join(workspace, 'box', 'movable.md'), 'utf8'), 'keep me\n');
  assert.equal(await exists(path.join(workspace, 'movable.md')), true);
});

test('/api/move refuses to put a folder inside itself', async () => {
  await fsp.mkdir(path.join(workspace, 'outer', 'inner'), { recursive: true });
  for (const toDir of ['outer', 'outer/inner']) {
    const res = await request('/api/move', {
      method: 'POST',
      token,
      body: { path: 'outer', toDir },
    });
    assert.equal(res.status, 400, `${toDir} → ${res.text}`);
    assert.equal(await exists(path.join(workspace, 'outer', 'inner')), true);
  }
});

test('/api/move cannot escape the workspace', async () => {
  for (const body of [
    { path: 'movable.md', toDir: '..' },
    { path: '../secret.md', toDir: '' },
  ]) {
    const res = await request('/api/move', { method: 'POST', token, body });
    assert.equal(res.status, 403, res.text);
  }
});

test('/api/move refuses a non-folder destination', async () => {
  const res = await request('/api/move', {
    method: 'POST',
    token,
    body: { path: 'movable.md', toDir: 'box/movable.md' },
  });
  assert.equal(res.status, 400);
});

// ───────── /api/upload: where pasted images land ─────────
/*
 * The rule comes from a client setting, so the server has to be the thing that
 * decides the final path — and it must always answer with a *relative* mdPath,
 * because that is what gets written into the document and has to keep working
 * when the file is opened by anything else.
 */

const dataUrl = `data:image/png;base64,${PNG.toString('base64')}`;

async function upload(body) {
  const res = await request('/api/upload', {
    method: 'POST',
    token,
    body: { data: dataUrl, ...body },
  });
  assert.equal(res.status, 200, res.text);
  return res.json;
}

test('/api/upload default rule: assets/ next to the document', async () => {
  await fsp.mkdir(path.join(workspace, 'notes'), { recursive: true });
  await fsp.writeFile(path.join(workspace, 'notes', 'a.md'), '# a\n', 'utf8');
  const out = await upload({ docPath: 'notes/a.md', name: 'shot.png' });
  assert.equal(out.path, 'notes/assets/shot.png');
  assert.equal(out.mdPath, './assets/shot.png');
  assert.deepEqual(await fsp.readFile(path.join(workspace, 'notes', 'assets', 'shot.png')), PNG);
});

test('/api/upload perDoc rule: a folder named after the document', async () => {
  const out = await upload({ docPath: 'notes/a.md', name: 'per.png', dir: 'perDoc' });
  assert.equal(out.path, 'notes/assets/a/per.png');
  assert.equal(out.mdPath, './assets/a/per.png');
});

test('/api/upload root rule: one assets/ folder for the whole workspace', async () => {
  const out = await upload({ docPath: 'notes/a.md', name: 'root.png', dir: 'root' });
  assert.equal(out.path, 'assets/root.png');
  // Still relative to the document, so the markdown stays portable
  assert.equal(out.mdPath, '../assets/root.png');
});

test('/api/upload falls back to the default for an unknown rule', async () => {
  // A stale client preference must not make pasting an image fail
  const out = await upload({ docPath: 'notes/a.md', name: 'weird.png', dir: 'nonsense' });
  assert.equal(out.path, 'notes/assets/weird.png');
});

test('/api/upload cannot be steered outside the workspace', async () => {
  const res = await request('/api/upload', {
    method: 'POST',
    token,
    body: { data: dataUrl, docPath: '../../evil.md', name: 'x.png' },
  });
  assert.equal(res.status, 403);
});

// ───────── tree / search ─────────

test('/api/tree lists the workspace, folders first and dot-dirs hidden', async () => {
  await fsp.mkdir(path.join(workspace, '.hidden'), { recursive: true });
  const res = await request('/api/tree', { token });
  assert.equal(res.status, 200);
  const names = res.json.tree.map((n) => n.name);
  assert.ok(names.includes('doc.md'));
  assert.ok(!names.includes('.hidden'), 'dot directories must stay hidden');
  const firstFileIndex = res.json.tree.findIndex((n) => n.type === 'file');
  const lastDirIndex = res.json.tree.map((n) => n.type).lastIndexOf('dir');
  assert.ok(lastDirIndex < firstFileIndex, 'directories should sort before files');
});

test('/api/search finds a line and reports a 1-based line number', async () => {
  await fsp.writeFile(path.join(workspace, 'search-me.md'), 'first\n找我\nlast\n', 'utf8');
  const res = await request(`/api/search?q=${q('找我')}`, { token });
  assert.equal(res.status, 200);
  const hit = res.json.results.find((r) => r.path === 'search-me.md');
  assert.ok(hit, 'expected a hit in search-me.md');
  assert.equal(hit.line, 2);
});

// ───────── WebSocket handshake (P0-9) ─────────

test('WS handshake without a token is rejected', async () => {
  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', reject);
        ws.on('unexpected-response', () => reject(new Error('rejected')));
      })
  );
});

test('WS handshake with the token gets the hello frame', async () => {
  const hello = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${q(token)}`);
    ws.on('message', (data) => {
      ws.close();
      resolve(JSON.parse(data.toString()));
    });
    ws.on('error', reject);
  });
  assert.equal(hello.type, 'hello');
  assert.equal(hello.workspace, workspace);
});
