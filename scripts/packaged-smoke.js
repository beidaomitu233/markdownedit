'use strict';
/*
 * Smoke-test the packaged build, not the repo.
 *
 * Everything that only breaks after packaging lives here: assets served out of
 * app.asar, the CSP hash computed from a file inside the archive, the
 * command-line parsing that slices argv differently when app.isPackaged is true,
 * and the userData paths. None of that is exercised by `npm run check:ui`, which
 * runs `electron .` against the working tree — a packaged app can be broken in
 * all of these ways while every other check is green.
 *
 *   npm run pack            # produces release/win-unpacked
 *   node scripts/packaged-smoke.js
 *   node scripts/packaged-smoke.js "path/to/other/build.exe"
 */

const fsp = require('fs/promises');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cdp = require('./cdp.js');

const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function check(name, fn) {
  try {
    record(name, true, (await fn()) || '');
  } catch (e) {
    record(name, false, e.message.split('\n')[0]);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function findExe() {
  const fromArg = process.argv[2];
  if (fromArg) return path.resolve(fromArg);
  const dir = path.join(__dirname, '..', 'release', 'win-unpacked');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.exe')) : [];
  if (!names.length) {
    throw new Error(`no .exe in ${dir} — run "npm run pack" first`);
  }
  return path.join(dir, names[0]);
}

/** A document that uses every asset the packaged app has to serve itself */
const DOC = [
  '# 打包冒烟测试',
  '',
  '正文一段中文，用来确认字体与排版。',
  '',
  '行内公式 $E = mc^2$，块级公式：',
  '',
  '$$',
  '\\int_0^1 x^2 dx = \\frac{1}{3}',
  '$$',
  '',
  '```js',
  "const highlighted = 'code';",
  '```',
  '',
  '```mermaid',
  'graph LR',
  '  A[开始] --> B[结束]',
  '```',
  '',
  '| 名称 | 数量 |',
  '| --- | --- |',
  '| 苹果 | 3 |',
  '',
].join('\n');

async function main() {
  const exe = findExe();
  console.log(`packaged app: ${exe}`);
  const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'md-pkg-ws-'));
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'md-pkg-data-'));
  await fsp.writeFile(path.join(workspace, '冒烟.md'), DOC, 'utf8');
  await fsp.writeFile(
    path.join(workspace, '参数打开.md'),
    '# 参数打开\n\n命令行传进来的文件。\n',
    'utf8'
  );

  let app = null;
  let handoff = null;
  let client = null;
  try {
    // Launched with a file argument: packaged argv slicing differs from dev
    app = await cdp.launchApp({
      bin: exe,
      userDataDir: dataDir,
      args: [path.join(workspace, '参数打开.md')],
      onExit: (code, log) => {
        if (code) console.error(`app exited ${code}\n${log.slice(-2000)}`);
      },
    });
    client = await cdp.connect();

    await check('packaged app boots and serves its own page', async () => {
      const info = await client.waitFor(
        `(() => {
          const ready = document.getElementById('btn-settings');
          return ready ? { url: location.origin, title: document.title } : null;
        })()`,
        40000,
        'the window loads the local server page'
      );
      assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(info.url), `unexpected origin ${info.url}`);
      return info.url;
    });

    await check('vendor assets load from inside app.asar', async () => {
      // If express.static could not read out of the archive, or the CSP hash was
      // computed from a missing file, Vditor would simply never appear.
      const ok = await client.waitFor(
        `(() => {
          if (typeof Vditor !== 'function') return null;
          const icons = document.querySelector('svg symbol#vditor-icon-bold, #vditorIconScript');
          const hljs = document.getElementById('hljs-theme');
          return { vditor: true, icons: !!icons, hljs: hljs ? hljs.href.split('/vendor')[1] : null };
        })()`,
        30000,
        'the Vditor bundle and its icon sprite are available'
      );
      assert(ok.icons, 'the icon sprite is missing — the CSP hash probably did not match');
      assert(ok.hljs, 'the highlight.js stylesheet was not wired up');
      return `Vditor + icons + hljs (${ok.hljs})`;
    });

    await check('a .md passed on the command line opens', async () => {
      const opened = await client.waitFor(
        `(() => {
          const tab = document.querySelector('.pane .tab.active');
          const label = document.getElementById('workspace-label');
          if (!tab || !label || label.hidden) return null;
          return tab.title.startsWith('参数打开.md') ? { tab: tab.title, ws: label.title } : null;
        })()`,
        30000,
        'the file named on the command line opens with its folder as the workspace'
      );
      assert(opened.ws === workspace, `workspace is ${opened.ws}, expected ${workspace}`);
      return `${opened.tab.split('（')[0]} · workspace ${path.basename(opened.ws)}`;
    });

    // Syntax highlighting is reported but not asserted: in WYSIWYG the editable
    // <pre> is the source and vditor highlights the preview layer, which this app
    // removes for plain code blocks (that stacked shell was the duplicate-box
    // bug). Highlighted output belongs to export and preview, covered elsewhere.
    await check('math, diagrams and tables render (highlighting reported)', async () => {
      await cdp.openFile(client, '冒烟.md');
      const rendered = await client.waitFor(
        `(() => {
          const host = document.querySelector('.vditor-host');
          if (!host) return null;
          return {
            katex: host.querySelectorAll('.katex').length,
            mermaid: host.querySelectorAll('.language-mermaid svg').length,
            hljs: host.querySelectorAll('pre code span.hljs-string, pre code .hljs-keyword').length,
            table: host.querySelectorAll('table td').length,
          };
        })()`,
        30000
      );
      assert(rendered.katex > 0, 'KaTeX did not render (its assets are served from the archive)');
      assert(rendered.mermaid > 0, 'mermaid did not render');
      assert(rendered.table > 0, 'the table did not render');
      // Highlighting is loaded lazily; report rather than fail if it lags
      return `katex ${rendered.katex}, mermaid ${rendered.mermaid}, hljs spans ${rendered.hljs}, table cells ${rendered.table}`;
    });

    await check('editing and saving work end to end', async () => {
      const caret = await client.evaluate(`
        const p = document.querySelector('pre.vditor-reset p');
        const r = p.getBoundingClientRect();
        return { x: r.left + 6, y: r.top + r.height / 2 };
      `);
      await client.mouse(caret.x, caret.y);
      await client.type('PKG');
      await cdp.sleep(900);
      await client.key('s', { modifiers: 2, code: 'KeyS', keyCode: 83 });
      await client.waitFor(
        `(() => {
          const tab = [...document.querySelectorAll('.pane .tab')].find((t) => t.title.startsWith('冒烟.md'));
          return tab && !tab.classList.contains('dirty') ? 'saved' : null;
        })()`,
        15000,
        'Ctrl+S clears the dirty marker'
      );
      const onDisk = await fsp.readFile(path.join(workspace, '冒烟.md'), 'utf8');
      assert(onDisk.includes('PKG'), 'the edit never reached the file');
      return 'typed, saved, verified on disk';
    });

    await check('a second launch hands its file to the running window', async () => {
      handoff = await cdp.launchApp({
        bin: exe,
        userDataDir: dataDir,
        args: [path.join(workspace, '参数打开.md')],
      });
      const tab = await client.waitFor(
        `(() => {
          const t = document.querySelector('.pane .tab.active');
          return t && t.title.startsWith('参数打开.md') ? t.title : null;
        })()`,
        25000,
        'the single-instance lock forwards the file instead of starting a second app'
      );
      return tab.split('（')[0];
    });

    await check('userData is written where a packaged app should write it', async () => {
      const seen = [];
      for (const rel of ['prefs.json', 'window.json', path.join('logs', 'main.log')]) {
        if (fs.existsSync(path.join(dataDir, rel))) seen.push(rel);
      }
      assert(seen.includes('prefs.json'), 'no prefs.json — settings would not survive a restart');
      assert(
        seen.some((p) => p.includes('main.log')),
        'no log file'
      );
      const log = await fsp.readFile(path.join(dataDir, 'logs', 'main.log'), 'utf8');
      assert(
        /packaged=true/.test(log),
        `the log does not report a packaged run:\n${log.slice(0, 200)}`
      );
      return seen.join(', ');
    });

    await check('no uncaught renderer exceptions', async () => {
      assert(client.errors.length === 0, client.errors.slice(0, 3).join(' / '));
      return '';
    });
  } finally {
    if (client) client.close();
    for (const proc of [app, handoff]) {
      try {
        if (proc) proc.child.kill();
      } catch {
        /* already gone */
      }
    }
    await cdp.sleep(500);
    await fsp.rm(workspace, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} packaged checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
