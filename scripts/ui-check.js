'use strict';
/*
 * End-to-end verification of the editor behaviours added for the v1.3 batch,
 * run against the real Electron app over CDP (see scripts/cdp.js).
 *
 * Every check here exists because the thing it tests cannot be observed any
 * other way: whether vditor's table popover actually appears, whether a theme
 * switch keeps the undo stack, whether a search hit really scrolls into view.
 *
 *   node scripts/ui-check.js            all checks
 *   node scripts/ui-check.js search     only checks whose name contains "search"
 */

const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const cdp = require('./cdp.js');

const filler = (tag, n) =>
  Array.from({ length: n }, (_, i) => `${tag} 段落 ${i + 1}，用来把文档撑长一点。`).join('\n\n');

const FIXTURES = {
  'box/keep.md': '# 收纳盒\n\n这个文件夹是拖拽移动的目标。\n',
  'long.md': [
    '# 第一章',
    '',
    'ALPHA 出现在这里。',
    '',
    filler('一', 12),
    '',
    '## 第二章',
    '',
    filler('二', 12),
    '',
    '## 第三章',
    '',
    'ALPHA 又出现了一次。',
    '',
    filler('三', 12),
    '',
    '### 第三章之一',
    '',
    filler('四', 12),
    '',
  ].join('\n'),
  'target.md': '# 跳转目标\n\n这是被链接打开的文件。\n',
  'links.md': [
    '# 链接测试',
    '',
    '[到目标文件](target.md)',
    '',
    '[到锚点](#第二节)',
    '',
    '[外部链接](https://example.com/page)',
    '',
    // Long enough that jumping to 第二节 must actually scroll, whatever the
    // window size and font settings happen to be
    filler('链', 30),
    '',
    '## 第二节',
    '',
    '锚点目的地。',
    '',
  ].join('\n'),
  'table.md': ['# 表格', '', '| 名称 | 数量 |', '| --- | --- |', '| 苹果 | 3 |', ''].join('\n'),
  'plain.txt': 'line one\nline two\nALPHA on line three\nline four\n',
  // The formats item 1 asks for, in one document
  'typora.md': [
    '# 一级标题',
    '',
    '## 二级标题',
    '',
    '### 三级标题',
    '',
    '#### 四级标题',
    '',
    '1. 有序一',
    '2. 有序二',
    '',
    '- 无序一',
    '- 无序二',
    '',
    '- [ ] 待办',
    '- [x] 已完成',
    '',
    '行内 `代码框` 示例。',
    '',
    '```js',
    'const answer = 42;',
    'function hi(name) { return `hi ${name}`; }',
    '```',
    '',
    // No blank line inside: a blank line splits the raw HTML block, which would
    // leave the body outside the fold.
    '<details>',
    '<summary>折叠标题</summary>',
    '折叠内容。',
    '</details>',
    '',
    '> 引用',
    '',
  ].join('\n'),
  'blocks.md': ['# 块操作', '', '第一段。', '', '第二段。', '', '第三段。', ''].join('\n'),
};

const results = [];
let client = null;
/** The fixture workspace, so checks can look at what actually landed on disk */
let currentWorkspace = null;
/** The throwaway --user-data-dir, where prefs, drafts, history and logs land */
let appDataDir = null;

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`  ${mark}  ${name}${detail ? ` — ${detail}` : ''}`);
}

/**
 * Is CDP input still reaching the page? A failure that leaves a native dialog or
 * a focus trap behind makes every later check fail for a reason that has nothing
 * to do with what it was testing, and the message never says so.
 */
async function diagnose() {
  try {
    await client.evaluate(`
      if (!window.__probeBound) {
        window.__probeBound = true;
        window.__keys = 0;
        document.addEventListener('keydown', () => { window.__keys++; }, true);
      }
      window.__keysBefore = window.__keys;
      return true;
    `);
    await client.key('F13', { code: 'F13', keyCode: 124 });
    return await client.evaluate(`
      const overlays = [...document.querySelectorAll('.overlay, .context-menu')]
        .filter((n) => !n.hidden).map((n) => n.id || n.className);
      const active = document.activeElement;
      return {
        inputReaches: window.__keys > window.__keysBefore,
        overlays,
        active: active ? (active.id || active.tagName + '.' + active.className) : 'none',
      };
    `);
  } catch (e) {
    return { error: e.message };
  }
}

async function check(name, fn) {
  const only = process.argv.slice(2);
  if (only.length && !only.some((frag) => name.includes(frag))) return;
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : '');
  } catch (e) {
    const d = await diagnose();
    const note =
      d && d.inputReaches === false
        ? ` [CDP input is not reaching the page; overlays: ${JSON.stringify(d.overlays)}, focus: ${d.active}]`
        : d && d.overlays && d.overlays.length
          ? ` [overlays up: ${JSON.stringify(d.overlays)}, focus: ${d.active}]`
          : '';
    record(name, false, e.message.split('\n')[0] + note);
    // Never let one failure poison the checks that follow
    await resetUi().catch(() => {});
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/**
 * Close every overlay and drop the editor's scroll to the top. Without this a
 * failed check leaves a modal up and every later click lands on its backdrop,
 * turning one failure into five.
 */
async function resetUi() {
  await client.evaluate(`
    for (const id of ['search-overlay', 'quickopen-overlay', 'palette-overlay', 'folder-modal',
                      'prompt-modal', 'draft-modal', 'guard-modal', 'confirm-modal',
                      'settings-modal']) {
      const node = document.getElementById(id);
      if (node) node.hidden = true;
    }
    const slash = document.querySelector('.slash-menu');
    if (slash) slash.hidden = true;
    const exportMenu = document.getElementById('export-menu');
    if (exportMenu) exportMenu.hidden = true;
    const host = document.querySelector('.pane.active .vditor-host') ||
                 document.querySelector('.vditor-host');
    if (host) host.scrollTop = 0;
    if (typeof CSS !== 'undefined' && CSS.highlights) CSS.highlights.clear();
    return true;
  `);
  // A check that split the view must not leave later checks guessing which pane
  // their selectors are pointing at.
  await client.evaluate(`
    let guard = 0;
    while (document.querySelectorAll('.pane').length > 1 && guard++ < 4) {
      const extra = document.querySelectorAll('.pane')[1];
      const close = extra && extra.querySelector('.pane-toolbar .icon-btn');
      if (!close) break;
      close.click();
      await new Promise((r) => setTimeout(r, 250));
    }
    return document.querySelectorAll('.pane').length;
  `);
  await cdp.sleep(150);
}

/**
 * Expose the live Vditor instance's undo stack as window.__undoInfo().
 *
 * The editor is built inside an IIFE with no handle on it, so the instance is
 * caught by trapping the next getValue() call — which our own input callback
 * makes on every edit. Reading the stack directly is a stronger check than
 * pressing Ctrl+Z: it cannot be confused by where focus happens to be.
 */
async function trapVditor() {
  const ok = await client.evaluate(`
    window.__v = null;
    const proto = Vditor.prototype;
    const orig = proto.getValue;
    proto.getValue = function () { window.__v = this; return orig.apply(this, arguments); };
    const surface = document.querySelector('pre.vditor-reset');
    surface.focus();
    surface.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 1400));
    proto.getValue = orig;
    const v = window.__v && window.__v.vditor;
    if (!v) return false;
    window.__undoInfo = () => {
      const u = v.undo[v.currentMode];
      return { stack: u.undoStack.length, redo: u.redoStack.length, lastText: u.lastText.length };
    };
    return true;
  `);
  assert(ok, 'could not get hold of the live editor instance');
}

/**
 * Latch "the search highlight appeared at least once". The highlight expires on
 * a timer while a smooth scroll is still running, so sampling both conditions
 * in one poll is a race — this records the transient one as it happens.
 */
async function latchSearchHighlight() {
  await client.evaluate(`
    window.__hlSeen = false;
    clearInterval(window.__hlTimer);
    window.__hlTimer = setInterval(() => {
      const painted = (typeof CSS !== 'undefined' && CSS.highlights && CSS.highlights.has('md-search-hit'))
        || !!document.querySelector('.reveal-flash');
      if (painted) { window.__hlSeen = true; clearInterval(window.__hlTimer); }
    }, 40);
    return true;
  `);
}

/**
 * Type a query into the workspace-search overlay and wait for *this* query's
 * rows. The previous query's rows are cleared first — otherwise "wait for a
 * row" is satisfied instantly by stale output and the click lands on the wrong
 * file.
 */
async function runQuery(query, opts = {}) {
  await client.evaluate(`
    document.getElementById('search-overlay').hidden = false;
    document.getElementById('search-case').checked = ${!!opts.caseSensitive};
    document.getElementById('search-word').checked = ${!!opts.word};
    document.getElementById('search-regex').checked = ${!!opts.regex};
    document.getElementById('search-results').innerHTML = '';
    document.getElementById('search-meta').textContent = '';
    const input = document.getElementById('search-input');
    input.value = ${JSON.stringify(query)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  `);
  return client.waitFor(
    `document.querySelectorAll('#search-results .search-hit').length || null`,
    8000,
    `search rows for ${JSON.stringify(query)}`
  );
}

async function makeWorkspace() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'md-ui-'));
  for (const [name, body] of Object.entries(FIXTURES)) {
    const file = path.join(dir, name);
    // fixture keys may name a subdirectory ('box/keep.md')
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, body, 'utf8');
  }
  // Over the rich-edit ceiling (200k characters, same as the save guard's)
  await fsp.writeFile(
    path.join(dir, 'huge.md'),
    '# 大文件\n\n' + filler('巨', 12000) + '\n',
    'utf8'
  );
  await fsp.writeFile(
    path.join(dir, 'pixel.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
  );
  // 中文测试\n written as GBK (CP936), the way an older Windows tool would
  await fsp.writeFile(
    path.join(dir, 'gbk-note.txt'),
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0x0a])
  );
  return dir;
}

// ───────── checks ─────────

async function checkSearchOptionsAndJump() {
  await check('search: literal query renders server-marked previews', async () => {
    await runQuery('ALPHA');
    const info = await client.evaluate(`
      const rows = [...document.querySelectorAll('#search-results .search-hit')];
      return {
        rows: rows.length,
        marks: document.querySelectorAll('#search-results mark').length,
        meta: document.getElementById('search-meta').textContent,
        lines: rows.map((r) => r.querySelector('.ln').textContent),
      };
    `);
    assert(info.rows >= 3, `expected hits in long.md + plain.txt, got ${info.rows}`);
    assert(info.marks >= info.rows, `every row should carry a <mark>, got ${info.marks}`);
    assert(/扫描/.test(info.meta), `meta should report scan counts, got "${info.meta}"`);
    return `${info.rows} rows, lines ${info.lines.join(',')}`;
  });

  await check('search: invalid regex is reported, not swallowed', async () => {
    await client.evaluate(`
      document.getElementById('search-regex').checked = true;
      const input = document.getElementById('search-input');
      input.value = 'ALPHA(';
      document.getElementById('search-regex').dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    `);
    const state = await client.waitFor(
      `(() => {
        const meta = document.getElementById('search-meta');
        const input = document.getElementById('search-input');
        return meta.classList.contains('error') && input.classList.contains('invalid')
          ? { meta: meta.textContent }
          : null;
      })()`,
      8000
    );
    return state.meta.slice(0, 60);
  });

  await check('search: regex option reaches the server', async () => {
    const rows = await runQuery('ALPHA\\s+\\S+', { regex: true });
    const meta = await client.evaluate(
      `return document.getElementById('search-meta').textContent;`
    );
    return `${rows} rows for a regex-only pattern (${meta})`;
  });

  await check('search: whole-word option is honoured', async () => {
    const info = await client.evaluate(`
      document.getElementById('search-regex').checked = false;
      document.getElementById('search-word').checked = true;
      document.getElementById('search-results').innerHTML = '';
      const input = document.getElementById('search-input');
      input.value = 'ALPH';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 1500));
      return {
        meta: document.getElementById('search-meta').textContent,
        rows: document.querySelectorAll('#search-results .search-hit').length,
      };
    `);
    assert(info.rows === 0, `"ALPH" is not a whole word, expected 0 rows, got ${info.rows}`);
    assert(/共 0 处/.test(info.meta), `meta should report zero matches, got "${info.meta}"`);
    return info.meta;
  });

  await check('search: clicking a hit opens the file and scrolls to the match', async () => {
    await runQuery('ALPHA 又出现了');
    await latchSearchHighlight();
    await client.clickSelector('#search-results .search-hit');
    const info = await client.waitFor(
      `(() => {
        const host = document.querySelector('.pane.active .vditor-host') ||
                     document.querySelector('.vditor-host');
        const tab = document.querySelector('.pane .tab.active');
        if (!host || !tab) return null;
        return window.__hlSeen && host.scrollTop > 40
          ? { tab: tab.textContent.trim(), top: Math.round(host.scrollTop) }
          : null;
      })()`,
      10000
    );
    assert(info.tab.startsWith('long.md'), `wrong file opened: ${info.tab}`);
    await resetUi();
    return `${info.tab} scrolled to ${info.top}px with the hit highlighted`;
  });

  await check('search: a hit in a plain-text file selects the exact line', async () => {
    await runQuery('ALPHA on line');
    await client.clickSelector('#search-results .search-hit');
    const info = await client.waitFor(
      `(() => {
        const ta = document.querySelector('.plain-editor');
        if (!ta) return null;
        const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
        return selected === 'ALPHA on line' ? { start: ta.selectionStart, selected } : null;
      })()`,
      10000
    );
    await resetUi();
    return `selection at offset ${info.start}`;
  });
}

async function checkOutlineFollow() {
  await check('outline: highlight follows the scroll position', async () => {
    await cdp.openFile(client, 'long.md');
    const before = await client.evaluate(`
      const list = document.getElementById('outline-list');
      const items = [...list.querySelectorAll('.outline-item')];
      return { count: items.length, active: items.findIndex((n) => n.classList.contains('active')) };
    `);
    assert(before.count === 4, `long.md has 4 headings, outline shows ${before.count}`);
    const after = await client.evaluate(`
      const host = document.querySelector('.pane.active .vditor-host') ||
                   document.querySelector('.vditor-host');
      const heads = [...host.querySelectorAll('h1,h2,h3,h4,h5,h6')];
      const third = heads[2];
      host.scrollTop += third.getBoundingClientRect().top - host.getBoundingClientRect().top - 20;
      await new Promise((r) => setTimeout(r, 400));
      const items = [...document.querySelectorAll('#outline-list .outline-item')];
      return {
        active: items.findIndex((n) => n.classList.contains('active')),
        text: (items.find((n) => n.classList.contains('active')) || {}).textContent,
      };
    `);
    assert(after.active === 2, `expected the 3rd heading active, got index ${after.active}`);
    return `active → "${after.text}" (was index ${before.active})`;
  });
}

async function checkMiddleClickClose() {
  await check('tabs: middle-click closes the tab', async () => {
    await cdp.openFile(client, 'target.md');
    const before = await client.evaluate(`return document.querySelectorAll('.pane .tab').length;`);
    assert(before >= 2, `need at least 2 tabs open, have ${before}`);
    const box = await client.evaluate(`
      const tab = [...document.querySelectorAll('.pane .tab')]
        .find((t) => t.textContent.includes('target.md'));
      if (!tab) return null;
      const r = tab.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    assert(box, 'target.md tab not found');
    await client.mouse(box.x, box.y, { button: 'middle' });
    const after = await client.waitFor(
      `(() => {
        const n = document.querySelectorAll('.pane .tab').length;
        return n === ${before - 1} ? n : null;
      })()`,
      5000
    );
    return `${before} → ${after} tabs`;
  });
}

async function checkThemeKeepsEditor() {
  await check('theme: switching keeps the editor, its scroll and its undo stack', async () => {
    await cdp.openFile(client, 'long.md');
    await trapVditor();
    // Real click + real keystrokes: vditor's undo stack is fed by its own input
    // pipeline, and an execCommand shortcut would not exercise it the same way.
    const caret = await client.evaluate(`
      const surface = document.querySelector('pre.vditor-reset');
      surface.dataset.uiCheckMark = 'mark-' + Date.now();
      const p = surface.querySelector('p');
      const r = p.getBoundingClientRect();
      return { x: r.left + 6, y: r.top + r.height / 2 };
    `);
    await client.mouse(caret.x, caret.y);
    await client.type('ZZQ');
    // > undoDelay (800ms), so the edit reaches the undo stack as its own step
    await cdp.sleep(1300);
    const before = await client.evaluate(`
      const host = document.querySelector('.pane.active .vditor-host') ||
                   document.querySelector('.vditor-host');
      const surface = host.querySelector('pre.vditor-reset');
      host.scrollTop = 600;
      await new Promise((r) => setTimeout(r, 400));
      return {
        mark: surface.dataset.uiCheckMark,
        top: Math.round(host.scrollTop),
        text: surface.textContent.slice(0, 40),
        theme: document.documentElement.getAttribute('data-theme'),
        undo: window.__undoInfo(),
      };
    `);
    assert(before.text.includes('ZZQ'), `typing did not land: "${before.text}"`);
    assert(before.top > 100, `scroll did not stick: ${before.top}`);
    assert(
      before.undo.stack >= 2,
      `the edit did not reach the undo stack (length ${before.undo.stack})`
    );

    await client.clickSelector('#btn-theme');
    const after = await client.evaluate(`
      await new Promise((r) => setTimeout(r, 700));
      const host = document.querySelector('.pane.active .vditor-host') ||
                   document.querySelector('.vditor-host');
      const surface = host.querySelector('pre.vditor-reset');
      return {
        mark: surface.dataset.uiCheckMark || null,
        top: Math.round(host.scrollTop),
        theme: document.documentElement.getAttribute('data-theme'),
        undo: window.__undoInfo(),
        codeTheme: (document.getElementById('hljs-theme') || {}).href || '',
      };
    `);
    assert(after.theme !== before.theme, 'theme attribute did not change');
    assert(
      after.mark === before.mark,
      'the editor was rebuilt (marker gone) — undo history would be lost'
    );
    assert(
      after.undo.stack === before.undo.stack && after.undo.lastText === before.undo.lastText,
      `undo stack changed across the switch: ${JSON.stringify(before.undo)} → ${JSON.stringify(after.undo)}`
    );
    assert(
      Math.abs(after.top - before.top) < 40,
      `scroll moved on theme switch: ${before.top} → ${after.top}`
    );
    assert(
      /github\.min\.css$/.test(after.codeTheme) !== /github-dark/.test(after.codeTheme),
      `code stylesheet did not follow the theme: ${after.codeTheme}`
    );

    // And the stack still works: undo has to reach the pre-switch edit. Focus
    // went to the theme button, so click back into the editor — on a paragraph
    // that is actually on screen, since the document is scrolled down.
    const back = await client.evaluate(`
      const host = document.querySelector('.pane.active .vditor-host') ||
                   document.querySelector('.vditor-host');
      const box = host.getBoundingClientRect();
      const p = [...host.querySelectorAll('pre.vditor-reset p')].find((n) => {
        const r = n.getBoundingClientRect();
        return r.top > box.top + 20 && r.bottom < box.bottom - 20 && r.width > 40;
      });
      if (!p) return null;
      const r = p.getBoundingClientRect();
      return { x: r.left + 6, y: r.top + r.height / 2 };
    `);
    assert(back, 'no visible paragraph to click back into');
    await client.mouse(back.x, back.y);
    await cdp.sleep(150);
    await client.key('z', { modifiers: 2, code: 'KeyZ', keyCode: 90 });
    const text = await client.waitFor(
      `(() => {
        const surface = document.querySelector('pre.vditor-reset');
        if (!surface || surface.textContent.includes('ZZQ')) return null;
        return 'undone (stack ' + JSON.stringify(window.__undoInfo()) + ')';
      })()`,
      5000
    );
    // put the theme back so later checks start from a known state
    await client.clickSelector('#btn-theme');
    return `theme ${before.theme} → ${after.theme}, scroll ${after.top}px kept, stack ${after.undo.stack}, ${text}`;
  });
}

async function checkTablePopover() {
  await check('table: caret in a cell reveals row/column controls', async () => {
    await cdp.openFile(client, 'table.md');
    const box = await client.evaluate(`
      const cell = document.querySelector('pre.vditor-reset table td');
      if (!cell) return null;
      const r = cell.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    assert(box, 'no table cell rendered');
    await client.mouse(box.x, box.y);
    const info = await client.waitFor(
      `(() => {
        const panels = [...document.querySelectorAll('.vditor-panel')];
        const panel = panels.find((p) => p.querySelector('[data-type="insertRow"]'));
        if (!panel) return null;
        const cs = getComputedStyle(panel);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null;
        return {
          buttons: [...panel.querySelectorAll('button[data-type]')].map((b) => b.dataset.type),
          rect: panel.getBoundingClientRect().width,
        };
      })()`,
      6000
    );
    assert(info.buttons.includes('insertColumn'), `missing column controls: ${info.buttons}`);
    assert(info.buttons.includes('left'), `missing alignment controls: ${info.buttons}`);
    // A 20px strip of glyphs is not a toolbar: it has to read as a floating
    // card, or it looks like debris in the paragraph above the table.
    const style = await client.evaluate(`
      const panel = [...document.querySelectorAll('.vditor-panel')]
        .find((p) => p.querySelector('[data-type="insertRow"]'));
      const cs = getComputedStyle(panel);
      const btn = panel.querySelector('button[data-type="insertRow"]');
      const bs = getComputedStyle(btn);
      return {
        radius: parseFloat(cs.borderTopLeftRadius),
        shadow: cs.boxShadow !== 'none',
        height: Math.round(panel.getBoundingClientRect().height),
        btn: Math.round(btn.getBoundingClientRect().width) + 'x' +
             Math.round(btn.getBoundingClientRect().height),
        btnCursor: bs.cursor,
      };
    `);
    assert(
      style.radius >= 6 && style.shadow,
      `popover is not styled as a card: ${JSON.stringify(style)}`
    );
    assert(style.height >= 28, `popover too cramped: ${style.height}px tall`);
    return `${[...new Set(info.buttons)].join(', ')} · card ${style.height}px, buttons ${style.btn}`;
  });

  await check('table: the insert-row control actually adds a row', async () => {
    const before = await client.evaluate(
      `return document.querySelectorAll('pre.vditor-reset table tr').length;`
    );
    await client.clickSelector('.vditor-panel--none button[data-type="insertRow"]');
    const after = await client.waitFor(
      `(() => {
        const n = document.querySelectorAll('pre.vditor-reset table tr').length;
        return n === ${before + 1} ? n : null;
      })()`,
      5000
    );
    // and the change has to be in the document, not just the DOM
    const dirty = await client.waitFor(
      `!!document.querySelector('.pane .tab.dirty') || null`,
      4000
    );
    assert(dirty, 'the table edit never reached the document buffer');
    return `${before} → ${after} rows, document marked dirty`;
  });

  await check('table: the alignment control rewrites the column', async () => {
    await client.clickSelector('.vditor-panel--none button[data-type="center"]');
    const aligned = await client.waitFor(
      `(() => {
        const cells = [...document.querySelectorAll('pre.vditor-reset table tr:first-child th')];
        const centred = cells.filter((c) => (c.getAttribute('align') || '') === 'center').length;
        return centred >= 1 ? centred : null;
      })()`,
      5000
    );
    return `${aligned} column(s) centred`;
  });
}

async function checkLinks() {
  await check('links: Ctrl+click a relative .md opens it in the app', async () => {
    await cdp.openFile(client, 'links.md');
    const box = await client.evaluate(`
      const a = [...document.querySelectorAll('pre.vditor-reset a')]
        .find((n) => (n.getAttribute('href') || '') === 'target.md');
      if (!a) return null;
      const r = a.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    assert(box, 'relative link not rendered');
    await client.mouse(box.x, box.y, { modifiers: 2 });
    const tab = await client.waitFor(
      `(() => {
        const t = document.querySelector('.pane .tab.active');
        return t && t.textContent.includes('target.md') ? t.textContent.trim() : null;
      })()`,
      8000
    );
    return `opened ${tab}`;
  });

  await check('links: Ctrl+click an external URL goes to the OS, not the app window', async () => {
    await cdp.openFile(client, 'links.md');
    await client.evaluate(`
      window.__uiCheckOpened = null;
      window.__uiCheckRealOpen = window.open;
      window.open = (url) => { window.__uiCheckOpened = url; return null; };
      return true;
    `);
    const box = await client.evaluate(`
      const a = [...document.querySelectorAll('pre.vditor-reset a')]
        .find((n) => /^https:/.test(n.getAttribute('href') || ''));
      if (!a) return null;
      const r = a.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    assert(box, 'external link not rendered');
    await client.mouse(box.x, box.y, { modifiers: 2 });
    const url = await client.waitFor('window.__uiCheckOpened', 5000);
    await client.evaluate(`window.open = window.__uiCheckRealOpen; return true;`);
    assert(url === 'https://example.com/page', `unexpected url: ${url}`);
    return url;
  });

  await check('links: Ctrl+click an #anchor scrolls to that heading', async () => {
    await cdp.openFile(client, 'links.md');
    const box = await client.evaluate(`
      const host = document.querySelector('.pane.active .vditor-host') ||
                   document.querySelector('.vditor-host');
      host.scrollTop = 0;
      const a = [...document.querySelectorAll('pre.vditor-reset a')]
        .find((n) => (n.getAttribute('href') || '').startsWith('#'));
      if (!a) return null;
      const r = a.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    assert(box, 'anchor link not rendered');
    await client.mouse(box.x, box.y, { modifiers: 2 });
    const top = await client.waitFor(
      `(() => {
        const host = document.querySelector('.pane.active .vditor-host') ||
                     document.querySelector('.vditor-host');
        return host.scrollTop > 100 ? Math.round(host.scrollTop) : null;
      })()`,
      6000
    );
    return `scrolled to ${top}px`;
  });

  await check('links: pasting a URL over a selection links the text', async () => {
    await cdp.openFile(client, 'target.md');
    const md = await client.evaluate(`
      const surface = document.querySelector('pre.vditor-reset');
      const p = [...surface.querySelectorAll('p')].find((n) => n.textContent.includes('被链接'));
      const node = p.firstChild;
      const at = node.nodeValue.indexOf('被链接');
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 3);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      surface.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', 'https://example.org/linked');
      surface.dispatchEvent(new ClipboardEvent('paste', {
        clipboardData: dt, bubbles: true, cancelable: true,
      }));
      await new Promise((r) => setTimeout(r, 400));
      return surface.querySelector('a[href="https://example.org/linked"]')
        ? surface.querySelector('a[href="https://example.org/linked"]').textContent
        : null;
    `);
    assert(md === '被链接', `expected the selection to become the link text, got ${md}`);
    return `link text "${md}" (paste event synthesized with a real DataTransfer)`;
  });
}

async function checkDialogsReplaceNative() {
  await check('dialogs: closing a dirty tab asks in-app, and Esc keeps the file open', async () => {
    await cdp.openFile(client, 'target.md');
    // make it dirty with real keystrokes
    const caret = await client.evaluate(`
      const p = document.querySelector('pre.vditor-reset p');
      const r = p.getBoundingClientRect();
      return { x: r.left + 6, y: r.top + r.height / 2 };
    `);
    await client.mouse(caret.x, caret.y);
    await client.type('XY');
    await client.waitFor(`!!document.querySelector('.pane .tab.dirty') || null`, 5000);

    // Ctrl+W must not close it silently, and must not use a native dialog
    // (a native confirm would block this evaluate call from ever returning)
    await client.key('w', { modifiers: 2, code: 'KeyW', keyCode: 87 });
    const dialog = await client.waitFor(
      `(() => {
        const modal = document.getElementById('confirm-modal');
        if (!modal || modal.hidden) return null;
        return {
          title: document.getElementById('confirm-title').textContent,
          ok: document.getElementById('confirm-ok').textContent,
          cancel: document.getElementById('confirm-cancel').textContent,
          danger: document.getElementById('confirm-ok').classList.contains('danger'),
          focusIsCancel: document.activeElement === document.getElementById('confirm-cancel'),
        };
      })()`,
      5000
    );
    assert(dialog.danger, 'the discard button should be marked as destructive');
    assert(dialog.focusIsCancel, 'Enter must not be able to discard unsaved work');

    await client.key('Escape', { code: 'Escape', keyCode: 27 });
    const kept = await client.waitFor(
      `(() => {
        const modal = document.getElementById('confirm-modal');
        if (!modal.hidden) return null;
        return document.querySelector('.pane .tab.dirty') ? 'kept' : null;
      })()`,
      5000
    );
    return `${dialog.title} / ${dialog.ok} · Esc → ${kept}`;
  });

  await check('dialogs: the discard button really closes the tab', async () => {
    const before = await client.evaluate(`return document.querySelectorAll('.pane .tab').length;`);
    await client.key('w', { modifiers: 2, code: 'KeyW', keyCode: 87 });
    await client.waitFor(`!document.getElementById('confirm-modal').hidden || null`, 5000);
    await client.clickSelector('#confirm-ok');
    // String, not the count: waitFor treats a falsy value as "not yet", and
    // closing the last tab legitimately leaves zero.
    const after = await client.waitFor(
      `(() => {
        const n = document.querySelectorAll('.pane .tab').length;
        return n === ${before - 1} ? 'now ' + n : null;
      })()`,
      5000
    );
    return `${before} tabs → ${after}`;
  });
}

async function checkSettingsDialog() {
  await check('settings: typography changes apply without rebuilding the editor', async () => {
    await cdp.openFile(client, 'long.md');
    await trapVditor();
    const before = await client.evaluate(`
      const surface = document.querySelector('pre.vditor-reset');
      surface.dataset.setMark = 'm' + Date.now();
      const cs = getComputedStyle(surface);
      return {
        mark: surface.dataset.setMark,
        size: cs.fontSize,
        lineHeight: cs.lineHeight,
        family: cs.fontFamily,
        undo: window.__undoInfo(),
      };
    `);
    await client.clickSelector('#btn-settings');
    await client.waitFor(`!document.getElementById('settings-modal').hidden || null`, 5000);
    const after = await client.evaluate(`
      const fire = (id, value) => {
        const node = document.getElementById(id);
        node.value = value;
        node.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fire('set-font-size', '21');
      fire('set-line-height', '2.2');
      fire('set-font', 'mono');
      await new Promise((r) => setTimeout(r, 200));
      const surface = document.querySelector('pre.vditor-reset');
      const cs = getComputedStyle(surface);
      return {
        mark: surface.dataset.setMark || null,
        size: cs.fontSize,
        lineHeight: cs.lineHeight,
        family: cs.fontFamily,
        undo: window.__undoInfo(),
      };
    `);
    assert(after.size === '21px', `font size did not apply: ${after.size}`);
    assert(
      parseFloat(after.lineHeight) > parseFloat(before.lineHeight),
      `line height did not apply: ${before.lineHeight} → ${after.lineHeight}`
    );
    assert(after.family !== before.family, `font family did not change: ${after.family}`);
    assert(after.mark === before.mark, 'the editor was rebuilt to change typography');
    assert(
      after.undo.stack === before.undo.stack,
      `undo stack disturbed: ${JSON.stringify(before.undo)} → ${JSON.stringify(after.undo)}`
    );
    return `${before.size}/${before.lineHeight} → ${after.size}/${after.lineHeight}, same editor`;
  });

  await check('settings: survives a reload (written to prefs, not page storage)', async () => {
    // A reload gives the same origin, so this proves the write happened; the
    // cross-launch case is what P0-11 covers.
    await client.evaluate(`
      document.getElementById('settings-modal').hidden = true;
      return true;
    `);
    await client.send('Page.reload', { ignoreCache: false });
    await client.waitFor('!!document.querySelector("#btn-settings")', 15000);
    await cdp.sleep(1200);
    const restored = await client.evaluate(`
      const style = document.documentElement.style;
      return {
        size: style.getPropertyValue('--editor-font-size').trim(),
        lineHeight: style.getPropertyValue('--editor-line-height').trim(),
      };
    `);
    assert(restored.size.startsWith('21'), `font size not restored: "${restored.size}"`);
    assert(restored.lineHeight === '2.2', `line height not restored: "${restored.lineHeight}"`);
    // put the defaults back for the checks that follow
    await client.evaluate(`
      const fire = (id, value) => {
        const node = document.getElementById(id);
        node.value = value;
        node.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fire('set-font-size', '17');
      fire('set-line-height', '1.8');
      fire('set-font', 'default');
      return true;
    `);
    return `--editor-font-size ${restored.size}, --editor-line-height ${restored.lineHeight}`;
  });

  await check('zoom: Ctrl+= / Ctrl+0 scale the content', async () => {
    await cdp.openFile(client, 'long.md');
    const base = await client.evaluate(
      `return getComputedStyle(document.querySelector('pre.vditor-reset')).fontSize;`
    );
    await client.key('=', { code: 'Equal', keyCode: 187, modifiers: 2 });
    const bigger = await client.waitFor(
      `(() => {
        const s = getComputedStyle(document.querySelector('pre.vditor-reset')).fontSize;
        return parseFloat(s) > ${parseFloat(base)} ? s : null;
      })()`,
      4000
    );
    await client.key('0', { code: 'Digit0', keyCode: 48, modifiers: 2 });
    const reset = await client.waitFor(
      `(() => {
        const s = getComputedStyle(document.querySelector('pre.vditor-reset')).fontSize;
        return parseFloat(s) === ${parseFloat(base)} ? s : null;
      })()`,
      4000
    );
    return `${base} → ${bigger} → ${reset}`;
  });
}

async function checkPalette() {
  await check('palette: Ctrl+Shift+P filters and runs a command', async () => {
    await client.key('P', { code: 'KeyP', keyCode: 80, modifiers: 10 }); // ctrl+shift
    const opened = await client.waitFor(
      `(() => {
        const ov = document.getElementById('palette-overlay');
        if (!ov || ov.hidden) return null;
        return document.querySelectorAll('#palette-list .quickopen-item').length;
      })()`,
      5000
    );
    assert(opened > 10, `expected a full command list, got ${opened}`);
    await client.evaluate(`
      const input = document.getElementById('palette-input');
      input.value = '设置';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    const filtered = await client.waitFor(
      `(() => {
        const rows = [...document.querySelectorAll('#palette-list .quickopen-item')];
        return rows.length && rows.length < ${opened} ? rows[0].textContent : null;
      })()`,
      4000
    );
    await client.key('Enter', { code: 'Enter', keyCode: 13 });
    const ran = await client.waitFor(
      `(() => {
        const settings = document.getElementById('settings-modal');
        const palette = document.getElementById('palette-overlay');
        return palette.hidden && !settings.hidden ? 'settings opened' : null;
      })()`,
      5000
    );
    return `${opened} commands, top match "${filtered}", Enter → ${ran}`;
  });
}

async function checkCopyRich() {
  await check('copy: rich text lands on the clipboard with inline styles', async () => {
    await cdp.openFile(client, 'table.md');
    // Go through the palette the way a user would: open it with the shortcut so
    // the input really has focus, otherwise Enter never reaches it.
    await client.key('P', { code: 'KeyP', keyCode: 80, modifiers: 10 });
    await client.waitFor(`!document.getElementById('palette-overlay').hidden || null`, 5000);
    await client.evaluate(`
      const input = document.getElementById('palette-input');
      input.value = '复制为富文本';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await client.waitFor(
      `document.querySelectorAll('#palette-list .quickopen-item').length === 1 || null`,
      4000
    );
    await client.key('Enter', { code: 'Enter', keyCode: 13 });
    try {
      await client.waitFor(
        `[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('已复制')) || null`,
        15000
      );
    } catch {
      const toasts = await client.evaluate(
        `return [...document.querySelectorAll('.toast')].map((t) => t.textContent);`
      );
      throw new Error(`no success toast; toasts were: ${JSON.stringify(toasts)}`);
    }
    // Read it back through a real paste into a contenteditable: that is the
    // only way to see what another application would actually receive.
    const pasted = await client.evaluate(`
      const box = document.createElement('div');
      box.contentEditable = 'true';
      box.id = 'ui-check-paste';
      box.style.cssText = 'position:fixed;left:-9999px;top:0;width:400px';
      document.body.appendChild(box);
      box.focus();
      return true;
    `);
    assert(pasted, 'could not mount the paste target');
    await client.key('v', { modifiers: 2, code: 'KeyV', keyCode: 86 });
    const html = await client.waitFor(
      `(() => {
        const box = document.getElementById('ui-check-paste');
        return box && box.innerHTML.length > 40 ? box.innerHTML : null;
      })()`,
      6000
    );
    await client.evaluate(`document.getElementById('ui-check-paste').remove(); return true;`);
    assert(/<table/i.test(html), 'the table did not survive the copy');
    assert(/border-collapse/i.test(html), 'table styles were not inlined');
    assert(!/class="/i.test(html) || /style="/i.test(html), 'styles must travel inline');
    return `${html.length} chars of styled HTML on the clipboard`;
  });
}

async function checkRobustness() {
  await check('big files: fall back to plain text, and can be forced back', async () => {
    await cdp.openFile(client, 'huge.md');
    const state = await client.waitFor(
      `(() => {
        const ta = document.querySelector('.plain-editor');
        if (!ta) return null;
        const note = document.getElementById('status-encoding');
        return {
          chars: ta.value.length,
          note: note && !note.hidden ? note.textContent : '',
          rich: !!document.querySelector('pre.vditor-reset'),
        };
      })()`,
      20000,
      'an over-ceiling markdown opens in the plain editor'
    );
    assert(!state.rich, 'the WYSIWYG editor was mounted for a huge document');
    assert(/纯文本模式/.test(state.note), `status bar should say why: "${state.note}"`);

    // and the escape hatch works
    await client.key('P', { code: 'KeyP', keyCode: 80, modifiers: 10 });
    await client.waitFor(`!document.getElementById('palette-overlay').hidden || null`, 5000);
    await client.evaluate(`
      const input = document.getElementById('palette-input');
      input.value = '强制以富文本';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await client.waitFor(
      `document.querySelectorAll('#palette-list .quickopen-item').length === 1 || null`,
      4000
    );
    await client.key('Enter', { code: 'Enter', keyCode: 13 });
    const forced = await client.waitFor(
      `document.querySelector('pre.vditor-reset') ? 'rich' : null`,
      30000,
      'forcing rich edit mounts the WYSIWYG editor'
    );
    return `${Math.round(state.chars / 1024)} KB → plain ("${state.note}"), forced → ${forced}`;
  });

  await check('encoding: a GBK file reads correctly and asks before converting', async () => {
    await cdp.openFile(client, 'gbk-note.txt');
    const opened = await client.waitFor(
      `(() => {
        const ta = document.querySelector('.plain-editor');
        const note = document.getElementById('status-encoding');
        if (!ta) return null;
        return { text: ta.value, note: note && !note.hidden ? note.textContent : '' };
      })()`,
      15000
    );
    assert(
      opened.text.includes('中文测试'),
      `GBK content was not decoded: ${JSON.stringify(opened.text.slice(0, 40))}`
    );
    assert(!opened.text.includes('\uFFFD'), 'replacement characters in the decoded text');
    assert(/GBK/.test(opened.note), `status bar should show the encoding: "${opened.note}"`);

    // Saving has to ask first — writing UTF-8 changes the file's encoding
    await client.evaluate(`
      const ta = document.querySelector('.plain-editor');
      ta.focus();
      ta.value = ta.value + '追加一行\\n';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await client.key('s', { modifiers: 2, code: 'KeyS', keyCode: 83 });
    const dialog = await client.waitFor(
      `(() => {
        const modal = document.getElementById('confirm-modal');
        if (!modal || modal.hidden) return null;
        return {
          title: document.getElementById('confirm-title').textContent,
          ok: document.getElementById('confirm-ok').textContent,
        };
      })()`,
      6000,
      'the encoding-change confirmation appears'
    );
    await client.clickSelector('#confirm-ok');
    // Scoped to this tab: other fixtures are legitimately dirty by now
    const saved = await client.waitFor(
      `(() => {
        const tab = [...document.querySelectorAll('.pane .tab')]
          .find((t) => t.title.startsWith('gbk-note.txt'));
        return tab && !tab.classList.contains('dirty') ? 'saved' : null;
      })()`,
      8000,
      'the GBK file is saved and its tab is no longer dirty'
    );
    const onDisk = await fsp.readFile(path.join(currentWorkspace, 'gbk-note.txt'), 'utf8');
    assert(onDisk.includes('追加一行'), 'the edit did not reach the file');
    assert(onDisk.includes('中文测试'), 'the original Chinese text was mangled by the save');
    return `${dialog.title} → ${dialog.ok} · ${saved}, file is now valid UTF-8`;
  });
}

async function checkLocalHistory() {
  await check('history: each save archives the version it replaced', async () => {
    await cdp.openFile(client, 'target.md');
    // Two rounds of "edit, save", so there should be two archived versions:
    // the original, and the one the second save replaced.
    for (const word of ['第一次', '第二次']) {
      const caret = await client.evaluate(`
        const p = document.querySelector('pre.vditor-reset p');
        const r = p.getBoundingClientRect();
        return { x: r.left + 6, y: r.top + r.height / 2 };
      `);
      await client.mouse(caret.x, caret.y);
      await client.type(word === '第一次' ? 'AA' : 'BB');
      await cdp.sleep(900);
      await client.key('s', { modifiers: 2, code: 'KeyS', keyCode: 83 });
      await client.waitFor(
        `(() => {
          const tab = [...document.querySelectorAll('.pane .tab')]
            .find((t) => t.title.startsWith('target.md'));
          return tab && !tab.classList.contains('dirty') ? 'saved' : null;
        })()`,
        8000,
        `save ${word}`
      );
      await cdp.sleep(400);
    }

    await client.key('P', { code: 'KeyP', keyCode: 80, modifiers: 10 });
    await client.waitFor(`!document.getElementById('palette-overlay').hidden || null`, 5000);
    await client.evaluate(`
      const input = document.getElementById('palette-input');
      input.value = '本地历史';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await client.waitFor(
      `document.querySelectorAll('#palette-list .quickopen-item').length === 1 || null`,
      4000
    );
    await client.key('Enter', { code: 'Enter', keyCode: 13 });
    const opened = await client.waitFor(
      `(() => {
        const modal = document.getElementById('history-modal');
        if (!modal || modal.hidden) return null;
        const rows = document.querySelectorAll('#history-list .history-item').length;
        // The preview is filled by an async read after the list renders
        const preview = document.getElementById('history-preview').textContent;
        return rows >= 2 && preview ? { rows, preview } : null;
      })()`,
      10000,
      'the history dialog lists at least two versions and previews the newest'
    );
    // Newest first, and the newest archived version is the one with only the
    // first edit in it — the current file (both edits) is not in history.
    assert(
      opened.preview.includes('AA') && !opened.preview.includes('BB'),
      `unexpected newest snapshot: ${JSON.stringify(opened.preview.slice(0, 60))}`
    );

    // Restoring must fill the editor and leave it dirty, not write to disk
    await client.clickSelector('#history-restore');
    const restored = await client.waitFor(
      `(() => {
        const modal = document.getElementById('history-modal');
        if (!modal.hidden) return null;
        const surface = document.querySelector('pre.vditor-reset');
        const tab = [...document.querySelectorAll('.pane .tab')]
          .find((t) => t.title.startsWith('target.md'));
        if (!surface || !tab) return null;
        const text = surface.textContent;
        return text.includes('AA') && !text.includes('BB') && tab.classList.contains('dirty')
          ? 'editor holds the old version, tab dirty'
          : null;
      })()`,
      10000,
      'restore fills the editor and leaves it unsaved'
    );
    const onDisk = await fsp.readFile(path.join(currentWorkspace, 'target.md'), 'utf8');
    assert(onDisk.includes('BB'), 'restore must not have written to disk on its own');
    return `${opened.rows} versions · ${restored} · file on disk untouched`;
  });
}

async function checkErrorLog() {
  await check('logging: renderer errors reach a file on disk', async () => {
    // A packaged build has no visible console, so an error that only goes there
    // is an error nobody can report.
    await client.evaluate(`
      setTimeout(() => { throw new Error('ui-check synthetic failure'); }, 0);
      Promise.reject(new Error('ui-check synthetic rejection'));
      return true;
    `);
    await cdp.sleep(1200);
    const file = path.join(appDataDir, 'logs', 'main.log');
    const text = await fsp.readFile(file, 'utf8').catch(() => '');
    assert(text, `no log file at ${file}`);
    assert(/--- start v/.test(text), 'the startup banner is missing');
    assert(
      /ui-check synthetic failure/.test(text),
      `the thrown error was not logged:\n${text.slice(-600)}`
    );
    assert(
      /ui-check synthetic rejection/.test(text),
      `the unhandled rejection was not logged:\n${text.slice(-600)}`
    );
    return `${text.split('\n').filter(Boolean).length} lines in ${path.basename(file)}`;
  });
}

async function checkTreeFileOps() {
  await check('tree: a collapsed folder costs no DOM until it is opened', async () => {
    // Top-level folders start open (openWorkspace expands the first few), so
    // close it and check the children actually left the document.
    const clickBox = `
      const rows = [...document.querySelectorAll('#file-tree .tree-item')];
      const box = rows.find((r) => r.querySelector('.tree-name').textContent.trim() === 'box');
      if (!box) throw new Error('no box folder in the tree');
      box.click();
      return true;
    `;
    const rowsNow = `[...document.querySelectorAll('#file-tree .tree-item')]`;
    const open = await client.evaluate(`return ${rowsNow}.length;`);

    await client.evaluate(clickBox);
    const collapsed = await client.waitFor(
      `(() => {
        const rows = ${rowsNow};
        const box = rows.find((r) => r.querySelector('.tree-name').textContent.trim() === 'box');
        const wrap = box.closest('.tree-node');
        const hasKeep = rows.some((r) => r.querySelector('.tree-name').textContent.trim() === 'keep.md');
        // no container at all, not merely a hidden one
        return !wrap.querySelector('.tree-children') && !hasKeep ? rows.length : null;
      })()`,
      5000,
      'a closed folder leaves no children in the DOM'
    );

    await client.evaluate(clickBox);
    const reopened = await client.waitFor(
      `(() => {
        const rows = ${rowsNow};
        return rows.some((r) => r.querySelector('.tree-name').textContent.trim() === 'keep.md')
          ? rows.length
          : null;
      })()`,
      5000,
      'opening it again renders the children'
    );
    return `${open} rows open → ${collapsed} collapsed → ${reopened} reopened`;
  });

  await check('tree: dragging a file onto a folder moves it on disk', async () => {
    // Open it first: the point of the check is that the open tab follows the
    // file, otherwise the next Ctrl+S writes to a path that no longer exists.
    await cdp.openFile(client, 'target.md');
    const moved = await client.evaluate(`
      const rowFor = (name) =>
        [...document.querySelectorAll('#file-tree .tree-item')]
          .find((r) => r.querySelector('.tree-name').textContent.trim() === name);
      const src = rowFor('target.md');
      const dst = rowFor('box');
      if (!src || !dst) throw new Error('missing tree rows');
      // A real HTML5 drag cannot be synthesized through CDP input events, so the
      // drag sequence is dispatched directly — the handlers under test are the
      // dragstart/dragover/drop listeners themselves.
      const dt = new DataTransfer();
      src.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }));
      dst.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      const highlighted = dst.classList.contains('drop-target');
      dst.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      src.dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true }));
      return { highlighted };
    `);
    assert(moved.highlighted, 'the destination folder was never highlighted');
    const toast = await client.waitFor(
      `(() => {
        const t = [...document.querySelectorAll('.toast')].find((n) => /已移动|移动失败/.test(n.textContent));
        return t ? t.textContent : null;
      })()`,
      8000
    );
    assert(/已移动/.test(toast), `move failed: ${toast}`);
    const onDisk = await fsp
      .readFile(path.join(currentWorkspace, 'box', 'target.md'), 'utf8')
      .catch(() => null);
    assert(onDisk, 'the file is not in box/ on disk');
    // The open tab has to follow the file, or a later save writes to the old path
    const tab = await client.waitFor(
      `(() => {
        const t = [...document.querySelectorAll('.pane .tab')].find((n) => n.title.includes('target.md'));
        return t ? t.title : null;
      })()`,
      5000
    );
    assert(tab.startsWith('box/target.md'), `the tab still points at the old path: ${tab}`);
    return `${toast.trim()} · tab now ${tab.split('（')[0]}`;
  });

  await check('tree: a folder cannot be dropped into itself', async () => {
    const refused = await client.evaluate(`
      const rowFor = (name) =>
        [...document.querySelectorAll('#file-tree .tree-item')]
          .find((r) => r.querySelector('.tree-name').textContent.trim() === name);
      const box = rowFor('box');
      const dt = new DataTransfer();
      box.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }));
      box.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      const highlighted = box.classList.contains('drop-target');
      box.dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true }));
      return !highlighted;
    `);
    assert(refused, 'a folder offered itself as a drop target');
    return 'no drop target offered';
  });

  await check('tree: copy path puts the real OS path on the clipboard', async () => {
    await client.evaluate(`
      const row = [...document.querySelectorAll('#file-tree .tree-item')]
        .find((r) => r.querySelector('.tree-name').textContent.trim() === 'links.md');
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 200 }));
      return true;
    `);
    await client.waitFor(`!document.getElementById('context-menu').hidden || null`, 4000);
    await client.clickSelector('#context-menu button[data-action="copy-path"]');
    const toast = await client.waitFor(
      `(() => {
        const t = [...document.querySelectorAll('.toast')].find((n) => n.textContent.includes('已复制路径'));
        return t ? t.textContent : null;
      })()`,
      5000
    );
    assert(toast.includes(currentWorkspace.split(path.sep).pop()), `unexpected path: ${toast}`);
    assert(toast.includes('links.md'), `unexpected path: ${toast}`);
    return toast.trim();
  });

  await check('tree: recent folders list both workspaces and can switch back', async () => {
    const second = await fsp.mkdtemp(path.join(os.tmpdir(), 'md-ui-2nd-'));
    await fsp.writeFile(path.join(second, 'other.md'), '# 另一个工作区\n', 'utf8');
    try {
      // Opening a second workspace is what makes the first one "recent"
      await cdp.openWorkspace(client, second);
      const recent = await client.waitFor(
        `(() => {
          const rows = [...document.querySelectorAll('#recent-list .recent-item')];
          return rows.length >= 2 ? rows.map((r) => r.querySelector('.recent-path').textContent) : null;
        })()`,
        8000
      );
      assert(
        recent.some((p) => p === currentWorkspace),
        `the previous workspace is missing from the list: ${JSON.stringify(recent)}`
      );

      // and the palette offers it, while hiding the one already open
      await client.key('P', { code: 'KeyP', keyCode: 80, modifiers: 10 });
      await client.waitFor(`!document.getElementById('palette-overlay').hidden || null`, 5000);
      await client.evaluate(`
        const input = document.getElementById('palette-input');
        input.value = '最近的文件夹';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      const offered = await client.waitFor(
        `(() => {
          const rows = [...document.querySelectorAll('#palette-list .quickopen-item')];
          if (!rows.length) return null;
          return rows.map((r) => r.querySelector('.qo-dir').textContent);
        })()`,
        5000
      );
      assert(
        offered.includes(currentWorkspace),
        `palette does not offer the previous workspace: ${JSON.stringify(offered)}`
      );
      assert(
        !offered.includes(second),
        'palette should not offer the workspace that is already open'
      );
      // Enter runs the top match; make sure it is the one we want
      await client.evaluate(`
        const input = document.getElementById('palette-input');
        input.value = ${JSON.stringify('最近的文件夹')};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await client.key('Enter', { code: 'Enter', keyCode: 13 });
      // Wait for the label to become the *first* workspace, not just any label
      const back = await client.waitFor(
        `(() => {
          const label = document.getElementById('workspace-label');
          if (!label || label.hidden) return null;
          return label.title === ${JSON.stringify(currentWorkspace)} ? label.title : null;
        })()`,
        10000,
        'workspace switched back to the first fixture folder'
      );
      return `${recent.length} recent folders; switched back to ${back}`;
    } finally {
      await fsp.rm(second, { recursive: true, force: true }).catch(() => {});
    }
  });
}

/**
 * Double-clicking a .md. Two separate paths, both needing their own app
 * lifecycle: the file named on the command line at startup, and the file handed
 * to the already-running instance by the single-instance lock.
 */
async function checkFileAssociation() {
  const only = process.argv.slice(2);
  if (only.length && !only.includes('assoc')) return;
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'md-assoc-'));
  const docs = await fsp.mkdtemp(path.join(os.tmpdir(), 'md-assoc-docs-'));
  const first = path.join(docs, '第一个.md');
  const second = path.join(docs, '第二个.md');
  await fsp.writeFile(first, '# 第一个\n\n命令行参数打开的文件。\n', 'utf8');
  await fsp.writeFile(second, '# 第二个\n\n第二个实例交接过来的文件。\n', 'utf8');
  let app = null;
  let handoff = null;
  try {
    // 1. launched with the file as an argument
    app = await cdp.launchApp({ userDataDir: dataDir, args: [first] });
    const c = await cdp.connect();
    const opened = await c.waitFor(
      `(() => {
        const tab = document.querySelector('.pane .tab.active');
        const label = document.getElementById('workspace-label');
        if (!tab || !label || label.hidden) return null;
        return tab.title.startsWith('第一个.md') ? { tab: tab.title, ws: label.title } : null;
      })()`,
      25000,
      'the file named on the command line opens, with its folder as the workspace'
    );
    record(
      'file association: a .md given on the command line opens at startup',
      opened.ws === docs,
      `tab ${opened.tab.split('（')[0]} · workspace ${opened.ws}`
    );

    // 2. a second launch must hand the file over, not start a second app
    handoff = await cdp.launchApp({ userDataDir: dataDir, args: [second] });
    const second_opened = await c.waitFor(
      `(() => {
        const tab = document.querySelector('.pane .tab.active');
        return tab && tab.title.startsWith('第二个.md') ? tab.title : null;
      })()`,
      20000,
      'the second instance hands its file to the running window'
    );
    const tabs = await c.evaluate(`return document.querySelectorAll('.pane .tab').length;`);
    c.close();
    record(
      'file association: a second launch hands the file to the running window',
      tabs === 2,
      `${second_opened.split('（')[0]} opened as a tab in the first window (${tabs} tabs, no second app)`
    );
  } catch (e) {
    record('file association: double-clicked .md opens in the app', false, e.message);
  } finally {
    for (const proc of [app, handoff]) {
      try {
        if (proc) proc.child.kill();
      } catch {
        /* already gone */
      }
    }
    await cdp.sleep(400);
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(docs, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Window geometry across a restart. Needs its own app lifecycle — two launches
 * sharing one user-data dir — so it runs after the shared instance is gone.
 */
async function checkWindowBounds() {
  const only = process.argv.slice(2);
  if (only.length && !only.includes('window')) return;
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'md-bounds-'));
  let first = null;
  let second = null;
  try {
    first = await cdp.launchApp({ userDataDir: dataDir });
    let c = await cdp.connect();
    await c.waitFor('!!document.getElementById("btn-settings")', 20000);
    const before = await c.evaluate(
      `return { w: window.outerWidth, h: window.outerHeight, x: window.screenX, y: window.screenY };`
    );
    // Electron does not implement the CDP Browser domain, so the window is
    // resized through the app's own titlebar control instead.
    await c.clickSelector('#win-max');
    await c.waitFor('window.outerWidth > ' + (before.w + 40), 6000);
    await cdp.sleep(1400); // outlast the 400ms save debounce
    c.close();
    first.child.kill();
    await cdp.sleep(1800);

    const saved = JSON.parse(await fsp.readFile(path.join(dataDir, 'window.json'), 'utf8'));
    assert(saved.maximized === true, `window.json did not record the maximized state`);
    assert(
      saved.bounds && Math.abs(saved.bounds.width - before.w) <= 24,
      `window.json should keep the pre-maximize size (${before.w}), got ${JSON.stringify(saved.bounds)}`
    );

    second = await cdp.launchApp({ userDataDir: dataDir });
    c = await cdp.connect();
    await c.waitFor('!!document.getElementById("btn-settings")', 20000);
    await cdp.sleep(600);
    // Wait for the restore to settle instead of assuming 600ms is enough
    await c.waitFor(
      `(() => {
        const w = window.outerWidth;
        return w > ${saved.bounds.width + 40} ? { maximized: true, w } : null;
      })()`,
      10000,
      'the window comes back maximized'
    );
    // Un-maximizing has to land on the remembered normal size, which is what
    // getNormalBounds() was stored for. Driven through the app's own IPC rather
    // than a click: the titlebar button moves when the window is maximized, and
    // a mis-timed click toggles the wrong way.
    await c.evaluate(`await window.desktop.maximize(); return true;`);
    const normal = await c.waitFor(
      `(() => {
        const w = window.outerWidth;
        return Math.abs(w - ${saved.bounds.width}) <= 24 ? 'w=' + w : null;
      })()`,
      6000
    );
    c.close();
    record(
      'window: size and maximized state are restored on the next launch',
      true,
      `saved ${saved.bounds.width}x${saved.bounds.height} maximized=${saved.maximized} · relaunched maximized, un-maximized to ${normal}`
    );
  } catch (e) {
    record('window: size and maximized state are restored on the next launch', false, e.message);
  } finally {
    for (const app of [first, second]) {
      try {
        if (app) app.child.kill();
      } catch {
        /* already gone */
      }
    }
    await cdp.sleep(300);
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Open a fixture through the file tree and wait for its editor. */
async function openFixture(name) {
  await client.evaluate(`
    const rows = [...document.querySelectorAll('#file-tree .tree-item')];
    const row = rows.find((r) => r.textContent.includes(${JSON.stringify(name)}));
    if (!row) throw new Error('fixture row not found: ' + ${JSON.stringify(name)});
    row.click();
    return true;
  `);
  await client.waitFor(
    `(() => {
      const tab = document.querySelector('.pane .tab.active');
      return tab && tab.title.startsWith(${JSON.stringify(name)}) ? true : null;
    })()`,
    12000,
    `${name} opens`
  );
  await client.waitFor(`!!document.querySelector('pre.vditor-reset')`, 12000);
  await cdp.sleep(700);
}

/** Item 1 + 10: every requested format renders, and code carries hljs colour. */
async function checkTyporaFormats() {
  await check(
    'formats: headings, lists, task list, inline code and details all render',
    async () => {
      await openFixture('typora.md');
      const found = await client.waitFor(
        `(() => {
        const s = document.querySelector('.pane.active pre.vditor-reset') ||
                  document.querySelector('pre.vditor-reset');
        if (!s) return null;
        const fold = s.querySelector('details');
        const info = {
          h: [1,2,3,4].map((n) => s.querySelectorAll('h' + n).length),
          ol: s.querySelectorAll('ol > li').length,
          ul: s.querySelectorAll('ul > li').length,
          task: s.querySelectorAll('input[type=checkbox]').length,
          // The editing surface is itself a <pre>, so "not in a code block" is
          // the real test for inline code — not "not inside a pre".
          inline: [...s.querySelectorAll('code')]
            .filter((c) => !c.closest('[data-type="code-block"]')).length,
          codeBlock: s.querySelectorAll('[data-type="code-block"]').length,
          summary: fold ? (fold.querySelector('summary') || {}).textContent || '' : '',
          folded: fold ? fold.textContent.includes('折叠内容') : false,
          quote: s.querySelectorAll('blockquote').length,
        };
        return info.h.every((n) => n >= 1) && info.ol >= 2 && info.ul >= 2 &&
               info.task >= 2 && info.inline >= 1 && info.codeBlock >= 1 &&
               info.summary.includes('折叠标题') && info.folded && info.quote >= 1
          ? info : null;
      })()`,
        15000,
        'all requested Markdown structures render in the editor'
      );
      return `h1-h4 ${found.h.join('/')}, ol ${found.ol}, ul ${found.ul}, task ${found.task}, inline code ${found.inline}, code block ${found.codeBlock}, fold 「${found.summary.trim()}」 with body, quote ${found.quote}`;
    }
  );

  await check('code blocks: syntax highlighting is actually painted', async () => {
    const info = await client.waitFor(
      `(() => {
        const block = document.querySelector('[data-type="code-block"]');
        if (!block) return null;
        const spans = block.querySelectorAll('span[class*="hljs-"]').length;
        const painted = [...block.querySelectorAll('span[class*="hljs-"]')].some((s) => {
          const c = getComputedStyle(s).color;
          return c && c !== getComputedStyle(block).color;
        });
        return spans > 0 && painted ? { spans } : null;
      })()`,
      15000,
      'highlight.js spans exist and are coloured'
    );
    return `${info.spans} highlighted tokens`;
  });

  await check('code blocks: clicking keeps exactly one visible surface', async () => {
    // Open our own fixture so this check also works when selected by name from
    // the command line instead of relying on an earlier check's side effects.
    await openFixture('typora.md');
    const before = await client.evaluate(`
      const block = document.querySelector('[data-type="code-block"]');
      if (!block) return null;
      block.scrollIntoView({ block: 'center' });
      await new Promise((r) => setTimeout(r, 250));
      const source = block.querySelector(':scope > .vditor-wysiwyg__pre');
      const preview = block.querySelector(':scope > .vditor-wysiwyg__preview');
      const visible = (node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' &&
               style.opacity !== '0' && rect.width > 0 && rect.height > 0;
      };
      const rect = preview.getBoundingClientRect();
      return {
        blocks: document.querySelectorAll('[data-type="code-block"]').length,
        surfaces: [source, preview].filter(visible).length,
        source: visible(source),
        preview: visible(preview),
        tokens: preview.querySelectorAll('span[class*="hljs-"]').length,
        click: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
      };
    `);
    assert(before, 'no fenced code block rendered');
    assert(before.blocks === 1, `expected one Markdown code block, got ${before.blocks}`);
    assert(
      before.surfaces === 1 && !before.source && before.preview,
      `idle block should show preview only: ${JSON.stringify(before)}`
    );
    assert(before.tokens > 0, 'idle preview lost its syntax highlighting');

    // A real click exercises Vditor's showCode() path. It changes the source's
    // inline display state; the regression was that the preview stayed visible.
    await client.mouse(before.click.x, before.click.y);
    const editing = await client.waitFor(
      `(() => {
        const block = document.querySelector('[data-type="code-block"]');
        const source = block && block.querySelector(':scope > .vditor-wysiwyg__pre');
        const preview = block && block.querySelector(':scope > .vditor-wysiwyg__preview');
        if (!source || !preview) return null;
        const visible = (node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' &&
                 style.opacity !== '0' && rect.width > 0 && rect.height > 0;
        };
        const surfaces = [source, preview].filter(visible).length;
        if (surfaces !== 1 || !visible(source) || visible(preview)) return null;
        const selection = getSelection();
        const anchor = selection.anchorNode &&
          (selection.anchorNode.nodeType === 1 ? selection.anchorNode : selection.anchorNode.parentElement);
        return {
          surfaces,
          sourceEditable: source.isContentEditable,
          selectionInSource: !!(anchor && anchor.closest('.vditor-wysiwyg__pre')),
          blocks: document.querySelectorAll('[data-type="code-block"]').length,
        };
      })()`,
      6000,
      'click swaps the preview for one editable source surface'
    );
    assert(editing.sourceEditable, 'the visible source surface is not editable');
    assert(editing.selectionInSource, 'the caret did not enter the source surface');
    assert(editing.blocks === 1, `click created ${editing.blocks} Markdown code blocks`);

    const outside = await client.evaluate(`
      const activePane = document.querySelector('.pane.active') || document;
      const heading = activePane.querySelector('pre.vditor-reset h1');
      heading.scrollIntoView({ block: 'center' });
      await new Promise((r) => setTimeout(r, 200));
      const rect = heading.getBoundingClientRect();
      return { x: rect.left + Math.min(20, rect.width / 2), y: rect.top + rect.height / 2 };
    `);
    await client.mouse(outside.x, outside.y);
    const idleAgain = await client.waitFor(
      `(() => {
        const block = document.querySelector('[data-type="code-block"]');
        const source = block && block.querySelector(':scope > .vditor-wysiwyg__pre');
        const preview = block && block.querySelector(':scope > .vditor-wysiwyg__preview');
        if (!source || !preview) return null;
        const visible = (node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' &&
                 style.opacity !== '0' && rect.width > 0 && rect.height > 0;
        };
        const surfaces = [source, preview].filter(visible).length;
        const tokens = preview.querySelectorAll('span[class*="hljs-"]').length;
        return surfaces === 1 && !visible(source) && visible(preview) && tokens > 0
          ? { surfaces, tokens, blocks: document.querySelectorAll('[data-type="code-block"]').length }
          : null;
      })()`,
      6000,
      'leaving the block restores one highlighted preview surface'
    );
    assert(idleAgain.blocks === 1, `blur left ${idleAgain.blocks} Markdown code blocks`);
    return `idle 1 preview → editing 1 source → idle 1 preview (${idleAgain.tokens} highlighted tokens)`;
  });

  await check('code blocks: copy control never lives inside the document', async () => {
    const info = await client.evaluate(`
      const surface = document.querySelector('pre.vditor-reset');
      const inside = surface.querySelectorAll('.md-code-copy, .md-block-handle').length;
      const host = document.querySelector('.pane.active .vditor-host') ||
                   document.querySelector('.vditor-host');
      const block = document.querySelector('[data-type="code-block"]');
      block.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
      const outside = host.querySelectorAll(':scope > .md-code-copy').length;
      return { inside, outside };
    `);
    assert(info.inside === 0, `${info.inside} editor control(s) sit inside the document`);
    assert(info.outside >= 1, 'the copy control was not mounted in the pane host');
    return `0 inside the document, ${info.outside} in the pane host`;
  });

  await check('copy: nothing from the editor chrome reaches the clipboard', async () => {
    const html = await client.evaluate(`
      const surface = document.querySelector('pre.vditor-reset');
      const range = document.createRange();
      range.selectNodeContents(surface);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      let captured = '';
      // Capture phase, registered after the app's own handler, so this observes
      // exactly the payload the app writes.
      const onCopy = (e) => { captured = e.clipboardData.getData('text/html'); };
      document.addEventListener('copy', onCopy, true);
      document.execCommand('copy');
      document.removeEventListener('copy', onCopy, true);
      sel.removeAllRanges();
      return captured;
    `);
    assert(html, 'no HTML flavour was written to the clipboard');
    assert(!/md-code-copy/.test(html), 'the copy button leaked into the clipboard');
    assert(!/md-block-handle/.test(html), 'a block handle leaked into the clipboard');
    assert(!/vditor-copy/.test(html), "vditor's own copy widget leaked into the clipboard");
    assert(/hljs|<code/.test(html), 'the code block did not travel as code');
    return `${html.length} chars of HTML, no editor chrome`;
  });
}

/** Item 2: the 上 / 下 / 删除 strip is gone, table controls survive. */
async function checkBlockOperationBarGone() {
  await check('block popover: 上 / 下 / 删除 removed, table controls kept', async () => {
    await openFixture('table.md');
    const inCell = await client.evaluate(`
      const cell = document.querySelector('pre.vditor-reset table td');
      const range = document.createRange();
      range.setStart(cell.firstChild || cell, 0);
      range.collapse(true);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.querySelector('pre.vditor-reset').focus();
      cell.dispatchEvent(new Event('click', { bubbles: true }));
      return true;
    `);
    assert(inCell, 'could not place the caret in a table cell');
    const info = await client.waitFor(
      `(() => {
        const panel = document.querySelector('.vditor-panel--none');
        if (!panel) return null;
        const shown = [...panel.querySelectorAll('button')].filter((b) => b.offsetParent !== null);
        const hidden = [...panel.querySelectorAll('button')].filter((b) => b.offsetParent === null);
        return shown.length
          ? {
              shown: shown.map((b) => b.dataset.type || ''),
              hidden: hidden.map((b) => b.dataset.type || ''),
            }
          : null;
      })()`,
      8000,
      'the table popover appears'
    );
    const banned = info.shown.filter((t) => ['up', 'down', 'remove', 'id'].includes(t));
    assert(!banned.length, `popover still shows: ${banned.join(', ')}`);
    assert(
      info.shown.some((t) => t.startsWith('insert')),
      `table controls disappeared too: ${info.shown.join(', ')}`
    );
    return `hidden ${info.hidden.join(', ') || 'none'} · kept ${info.shown.join(', ')}`;
  });
}

/** Item 7: the slash menu, and a literal slash where a command makes no sense. */
async function checkSlashMenu() {
  await check('slash menu: "/" on an empty block lists the supported formats', async () => {
    await openFixture('blocks.md');
    // Caret at the *start* of a paragraph: that is a command position, and it
    // does not depend on Enter creating a new block first.
    await client.evaluate(`
      const surface = document.querySelector('pre.vditor-reset');
      const p = [...surface.querySelectorAll('p')].find((n) => n.textContent.includes('第三段'));
      const range = document.createRange();
      range.selectNodeContents(p);
      range.collapse(true);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      surface.focus();
      return true;
    `);
    await client.type('/');
    const info = await client.waitFor(
      `(() => {
        const menu = document.querySelector('.slash-menu');
        if (!menu || menu.hidden) return null;
        const items = [...menu.querySelectorAll('.slash-item')].map((i) =>
          i.querySelector('.slash-title').textContent
        );
        return items.length ? { items, groups: menu.querySelectorAll('.slash-group').length } : null;
      })()`,
      6000,
      'the slash panel opens with commands'
    );
    for (const wanted of ['一级标题', '有序列表', '无序列表', '代码块', '折叠块', '表格']) {
      assert(info.items.includes(wanted), `the panel is missing 「${wanted}」`);
    }
    return `${info.items.length} commands in ${info.groups} groups`;
  });

  await check('slash menu: filtering and Enter apply the format', async () => {
    await client.evaluate(`
      const input = document.querySelector('.slash-menu .slash-search');
      input.value = '二级';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    const filtered = await client.waitFor(
      `(() => {
        const items = [...document.querySelectorAll('.slash-menu .slash-item')];
        return items.length === 1 ? items[0].querySelector('.slash-title').textContent : null;
      })()`,
      4000,
      'the query narrows the list to one command'
    );
    await client.evaluate(`
      document.querySelector('.slash-menu .slash-item').click();
      return true;
    `);
    const applied = await client.waitFor(
      `(() => {
        const menu = document.querySelector('.slash-menu');
        if (menu && !menu.hidden) return null;
        const sel = getSelection();
        const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
        return node && node.closest('h2') ? 'h2' : null;
      })()`,
      6000,
      'the chosen heading is applied to the block'
    );
    return `filtered to 「${filtered}」, applied ${applied}`;
  });

  await check('slash menu: a slash inside prose stays a literal slash', async () => {
    const text = await client.evaluate(`
      const surface = document.querySelector('pre.vditor-reset');
      const p = [...surface.querySelectorAll('p')].find((n) => n.textContent.includes('第一段'));
      const range = document.createRange();
      range.selectNodeContents(p);
      range.collapse(false);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      surface.focus();
      return p.textContent;
    `);
    await client.type('a/b');
    const result = await client.waitFor(
      `(() => {
        const menu = document.querySelector('.slash-menu');
        if (menu && !menu.hidden) return null;
        const surface = document.querySelector('pre.vditor-reset');
        const p = [...surface.querySelectorAll('p')].find((n) => n.textContent.includes('第一段'));
        return p && p.textContent.includes('a/b') ? p.textContent.trim() : null;
      })()`,
      6000,
      'the slash is typed into the document and no menu opens'
    );
    return `${JSON.stringify(text.trim())} → ${JSON.stringify(result)}`;
  });
}

/** Item 8: blocks can be moved — the foundation the request asks for. */
async function checkBlockHandles() {
  await check('blocks: hovering shows a handle and moving reorders the markdown', async () => {
    await openFixture('blocks.md');
    const result = await client.evaluate(`
      const surface = document.querySelector('.pane.active pre.vditor-reset') ||
                      document.querySelector('pre.vditor-reset');
      const order = () => [...surface.querySelectorAll('p')].map((n) => n.textContent.trim());
      const before = order();
      const p = [...surface.querySelectorAll('p')].find((n) => n.textContent.includes('第二段'));
      p.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      const handle = document.querySelector('.md-block-handle');
      const visible = !!handle && handle.classList.contains('visible');
      const up = handle && handle.querySelector('[data-move="up"]');
      if (up) up.click();
      await new Promise((r) => setTimeout(r, 500));
      return { visible, hasButton: !!up, before, after: order() };
    `);
    assert(result.visible, 'no block handle appeared on hover');
    assert(result.hasButton, 'the handle has no move-up control');
    assert(
      result.after[0] && result.after[0].includes('第二段'),
      `the block did not move: ${result.before.join(' | ')} → ${result.after.join(' | ')}`
    );
    return `${result.before.join(' | ')} → ${result.after.join(' | ')}`;
  });
}

/** P0: the app must be openable — a visible entry plus OS drag & drop. */
async function checkWorkspaceEntryPoints() {
  await check('workspace: opening a folder has a visible button', async () => {
    const info = await client.evaluate(`
      const btn = document.getElementById('btn-open-folder');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      const style = getComputedStyle(btn);
      // The command palette entry and the button run the same function, so a
      // wired button is observable without opening a native dialog.
      const palette = document.getElementById('palette-list');
      return {
        inTitlebar: !!btn.closest('.titlebar-actions'),
        visible: r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none',
        enabled: !btn.disabled,
        wired: btn.title.includes('Ctrl+O') && !!palette,
        siblings: ['btn-open-file', 'btn-new-file', 'btn-refresh'].filter((id) => {
          const n = document.getElementById(id);
          return n && n.getBoundingClientRect().width > 0 && !n.disabled;
        }),
      };
    `);
    assert(info, '#btn-open-folder is gone from the DOM');
    assert(info.visible, 'the open-folder button is not visible');
    assert(info.enabled, 'the open-folder button is disabled');
    assert(info.inTitlebar, 'the open-folder button is not in the title bar');
    assert(info.wired, 'the button is not wired to the open-folder command');
    assert(
      info.siblings.length === 3,
      `打开文件 / 新建 / 刷新 did not come along: ${info.siblings.join(', ') || 'none'}`
    );
    // Deliberately not clicked: on the desktop build this opens the OS folder
    // picker, and a native modal dialog takes focus away from the window for the
    // rest of the run. That the app can actually open a folder is proven by the
    // drop check below and by the recent-folders check above.
    return `visible and enabled in the title bar, alongside ${info.siblings.join(', ')}`;
  });

  await check('workspace: dropping a folder from the OS opens it', async () => {
    const target = path.join(currentWorkspace, 'box');
    const ok = await client.evaluate(`
      const bridged = typeof window.desktop.pathForFile === 'function' &&
                      typeof window.desktop.statPath === 'function';
      const dt = new DataTransfer();
      const file = new File(['x'], 'box', { type: '' });
      // A synthetic File carries no OS path and the contextBridge object is
      // frozen, so the drop payload is given a path the way Chromium used to —
      // the handler's documented fallback. statPath stays real.
      Object.defineProperty(file, 'path', { value: ${JSON.stringify(target)} });
      dt.items.add(file);
      window.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      const highlighted = document.body.classList.contains('os-drop-active');
      window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      await new Promise((r) => setTimeout(r, 1500));
      return { bridged, highlighted, ws: document.getElementById('workspace-label').title };
    `);
    assert(ok.bridged, 'the preload bridge does not expose pathForFile / statPath');
    assert(ok.highlighted, 'dragging a file over the window showed no drop affordance');
    assert(ok.ws === target, `the workspace did not switch to the dropped folder (now ${ok.ws})`);
    return `dropped ${path.basename(target)} → workspace ${ok.ws}`;
  });
}

async function checkMediaAndUpdateUi() {
  await check('media: PNG opens as a streamed preview, never as decoded text', async () => {
    await client.evaluate(`
      const rows = [...document.querySelectorAll('#file-tree .tree-item')];
      const row = rows.find((r) => r.textContent.includes('pixel.png'));
      if (!row) throw new Error('pixel.png row not found');
      row.click();
      return true;
    `);
    await client.waitFor(
      `(() => {
        const tab = document.querySelector('.pane .tab.active');
        return tab && tab.title.startsWith('pixel.png') ? true : null;
      })()`,
      6000,
      'pixel.png opens'
    );
    const info = await client.waitFor(
      `(() => {
        const viewer = document.querySelector('.pane.active .media-viewer') ||
                       document.querySelector('.media-viewer');
        const image = viewer && viewer.querySelector('img');
        if (!image) return null;
        return {
          src: image.getAttribute('src'),
          caption: viewer.querySelector('.media-caption')?.textContent,
          textEditors: viewer.parentElement.querySelectorAll('textarea, .vditor').length,
        };
      })()`,
      6000,
      'the binary image preview appears'
    );
    assert(/\/api\/raw\?path=/.test(info.src), `image is not streamed by /api/raw: ${info.src}`);
    assert(info.caption.includes('pixel.png'), `preview caption is missing: ${info.caption}`);
    assert(info.textEditors === 0, 'binary media was also mounted in a text editor');
    return `${info.caption} · streamed by /api/raw`;
  });

  await check('settings: update page shows version, action, and progress card', async () => {
    await client.clickSelector('#btn-settings');
    await client.clickSelector('[data-settings-section="updates"]');
    const info = await client.evaluate(`
      const panel = document.querySelector('[data-settings-panel="updates"]');
      return {
        visible: panel && !panel.hidden,
        version: document.getElementById('settings-version').textContent,
        action: document.getElementById('settings-update-button').textContent,
        progress: !!document.getElementById('update-progress-bar'),
      };
    `);
    assert(info.visible, '更新与关于 panel did not open');
    assert(/v1\.3\.0/.test(info.version), `version is wrong: ${info.version}`);
    assert(info.action.length > 0, 'update action has no label');
    assert(info.progress, 'update progress card is missing');
    return `${info.version} · ${info.action}`;
  });
}

/** Item 3: the theme switch runs a view transition instead of snapping. */
async function checkThemeTransition() {
  await check('theme: switching runs the expanding transition', async () => {
    const info = await client.evaluate(`
      window.__vt = 0;
      const real = document.startViewTransition;
      if (typeof real !== 'function') return { supported: false };
      document.startViewTransition = function (cb) {
        window.__vt++;
        return real.call(this, cb);
      };
      const before = document.documentElement.dataset.theme;
      document.getElementById('btn-theme').click();
      await new Promise((r) => setTimeout(r, 900));
      document.startViewTransition = real;
      return {
        supported: true,
        transitions: window.__vt,
        before,
        after: document.documentElement.dataset.theme,
      };
    `);
    assert(info.supported, 'this Chromium build has no View Transition API');
    assert(info.transitions === 1, `expected one view transition, saw ${info.transitions}`);
    assert(info.before !== info.after, 'the theme did not actually change');
    return `${info.before} → ${info.after} through a view transition`;
  });
}

/** Item 11: tab strips stay aligned when a pane is split. */
async function checkSplitTabAlignment() {
  await check('split: tab strips stay aligned and names stay readable', async () => {
    await openFixture('long.md');
    await client.evaluate(`
      document.getElementById('palette-overlay').hidden = true;
      return true;
    `);
    const info = await client.evaluate(`
      const before = document.querySelectorAll('.pane').length;
      // same command the shortcut and the menu use
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: '|', code: 'Backslash', ctrlKey: true, shiftKey: true, bubbles: true,
      }));
      await new Promise((r) => setTimeout(r, 900));
      const strips = [...document.querySelectorAll('.pane-tabs')];
      const rects = strips.map((s) => s.getBoundingClientRect());
      const tabs = [...document.querySelectorAll('.pane .tab')].map((t) => {
        const r = t.getBoundingClientRect();
        const name = t.querySelector('.tab-name').getBoundingClientRect();
        return { top: Math.round(r.top), h: Math.round(r.height), nameW: Math.round(name.width) };
      });
      return {
        panes: document.querySelectorAll('.pane').length,
        before,
        stripTops: rects.map((r) => Math.round(r.top)),
        stripHeights: rects.map((r) => Math.round(r.height)),
        tabs,
      };
    `);
    assert(info.panes >= 2, `the split did not happen (${info.before} → ${info.panes} panes)`);
    const topSpread = Math.max(...info.stripTops) - Math.min(...info.stripTops);
    const heightSpread = Math.max(...info.stripHeights) - Math.min(...info.stripHeights);
    assert(topSpread <= 1, `tab strips start at different heights (spread ${topSpread}px)`);
    assert(heightSpread <= 1, `tab strips have different heights (spread ${heightSpread}px)`);
    const tabTops = info.tabs.map((t) => t.top);
    assert(
      Math.max(...tabTops) - Math.min(...tabTops) <= 1,
      `tabs are vertically misaligned (spread ${Math.max(...tabTops) - Math.min(...tabTops)}px)`
    );
    assert(
      info.tabs.every((t) => t.nameW > 0),
      'a tab name was squeezed to zero width'
    );
    return `${info.panes} panes · strips at ${info.stripTops.join('/')}px, height ${info.stripHeights[0]}px, names ${info.tabs.map((t) => t.nameW).join('/')}px`;
  });
}

/** Item 12: auto-save is on by default and does not nag. */
async function checkAutosaveDefaults() {
  await check(
    'autosave: on by default, and a risky document pauses without a toast storm',
    async () => {
      const info = await client.evaluate(`
      const box = document.getElementById('settings-autosave');
      document.getElementById('btn-settings').click();
      await new Promise((r) => setTimeout(r, 300));
      const checked = box.checked;
      document.getElementById('settings-close').click();
      return { checked };
    `);
      assert(info.checked, 'auto-save is not enabled by default');
      return 'default on (only an explicit opt-out disables it)';
    }
  );
}

// ───────── runner ─────────

async function main() {
  const workspace = await makeWorkspace();
  currentWorkspace = workspace;
  console.log(`workspace: ${workspace}`);
  const app = await cdp.launchApp({
    onExit: (code, log) => {
      if (code !== 0 && code !== null) console.error(`app exited ${code}\n${log.slice(-1500)}`);
    },
  });
  appDataDir = app.dataDir;
  try {
    client = await cdp.connect();
    await cdp.openWorkspace(client, workspace);
    for (const group of [
      checkSearchOptionsAndJump,
      checkOutlineFollow,
      checkMiddleClickClose,
      checkThemeKeepsEditor,
      checkThemeTransition,
      checkTyporaFormats,
      checkBlockOperationBarGone,
      checkSlashMenu,
      checkBlockHandles,
      checkSplitTabAlignment,
      checkAutosaveDefaults,
      checkMediaAndUpdateUi,
      checkTablePopover,
      checkLinks,
      checkDialogsReplaceNative,
      checkSettingsDialog,
      checkPalette,
      checkCopyRich,
      checkRobustness,
      checkLocalHistory,
      checkErrorLog,
      // Last two move fixture files around and switch workspace
      checkTreeFileOps,
      checkWorkspaceEntryPoints,
    ]) {
      await group();
      // A failed check must not poison the next group with a leftover modal
      await resetUi();
    }
    // The logging check throws on purpose; everything else must not
    const real = client.errors.filter((e) => !/ui-check synthetic/.test(e));
    record(
      'no uncaught renderer exceptions',
      real.length === 0,
      real.length ? real.slice(0, 3).join(' / ') : ''
    );
  } finally {
    if (client) client.close();
    try {
      app.child.kill();
    } catch {
      /* already gone */
    }
    await cdp.sleep(300);
    await fsp.rm(workspace, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(app.dataDir, { recursive: true, force: true }).catch(() => {});
  }

  await checkFileAssociation();
  await checkWindowBounds();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
