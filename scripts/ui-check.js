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
    filler('链', 10),
    '',
    '## 第二节',
    '',
    '锚点目的地。',
    '',
  ].join('\n'),
  'table.md': ['# 表格', '', '| 名称 | 数量 |', '| --- | --- |', '| 苹果 | 3 |', ''].join('\n'),
  'plain.txt': 'line one\nline two\nALPHA on line three\nline four\n',
};

const results = [];
let client = null;

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`  ${mark}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function check(name, fn) {
  const only = process.argv.slice(2);
  if (only.length && !only.some((frag) => name.includes(frag))) return;
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : '');
  } catch (e) {
    record(name, false, e.message);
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
    for (const id of ['search-overlay', 'quickopen-overlay', 'folder-modal', 'prompt-modal',
                      'draft-modal', 'guard-modal']) {
      const node = document.getElementById(id);
      if (node) node.hidden = true;
    }
    const host = document.querySelector('.pane.active .vditor-host') ||
                 document.querySelector('.vditor-host');
    if (host) host.scrollTop = 0;
    if (typeof CSS !== 'undefined' && CSS.highlights) CSS.highlights.clear();
    return true;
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
    await fsp.writeFile(path.join(dir, name), body, 'utf8');
  }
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

// ───────── runner ─────────

async function main() {
  const workspace = await makeWorkspace();
  console.log(`workspace: ${workspace}`);
  const app = await cdp.launchApp({
    onExit: (code, log) => {
      if (code !== 0 && code !== null) console.error(`app exited ${code}\n${log.slice(-1500)}`);
    },
  });
  try {
    client = await cdp.connect();
    await cdp.openWorkspace(client, workspace);
    for (const group of [
      checkSearchOptionsAndJump,
      checkOutlineFollow,
      checkMiddleClickClose,
      checkThemeKeepsEditor,
      checkTablePopover,
      checkLinks,
    ]) {
      await group();
      // A failed check must not poison the next group with a leftover modal
      await resetUi();
    }
    if (client.errors.length) {
      record('no uncaught renderer exceptions', false, client.errors.slice(0, 3).join(' / '));
    } else {
      record('no uncaught renderer exceptions', true, '');
    }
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

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
