/* Typora-style local Markdown editor with multi-pane, outline, search */
(() => {
  'use strict';

  // ───────── State ─────────
  const state = {
    workspace: null,
    workspaceName: null,
    tree: [],
    expanded: new Set(),
    docs: new Map(),
    panes: [],
    activePaneId: null,
    theme: 'dark',
    // Content width as % of editor pane: 60 | 65 | 70
    contentWidth: 60,
    // Typography (settings dialog) — applied as CSS custom properties
    editorFont: 'default',
    fontSize: 17,
    lineHeight: '1.8',
    // Ctrl+= / Ctrl+- multiplier applied on top of fontSize
    zoom: 1,
    // Where a pasted image lands: sibling | perDoc | root
    imageDir: 'sibling',
    autosaveDelay: 1500,
    // File explorer hideable; outline: hover-reveal, pin to keep
    sidebarCollapsed: false,
    outlinePinned: false,
    outlineHover: false,
    suppressFs: false,
    outlineLeaveTimer: null,
    contextTarget: null,
    ws: null,
    searchTimer: null,
    outlineTimer: null,
    autosave: false,
    // Restore tabs / splits / scroll on next launch (settings toggle)
    sessionRestore: true,
    // Refuse to silently write markdown that reopens as something else
    saveGuard: true,
    // Paths the user already answered "仍然保存" for — asking twice about the
    // same unchanged content is nagging, not protecting.
    guardAccepted: new Map(),
    // path → scrollTop, kept live so a tab switch does not lose the offset
    scroll: new Map(),
    // path → caret snapshot, so a tab switch / theme change keeps the cursor
    caret: new Map(),
  };

  let paneSeq = 0;

  // ───────── DOM ─────────
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  const el = {
    html: document.documentElement,
    fileTree: $('#file-tree'),
    treeEmpty: $('#tree-empty'),
    workspaceLabel: $('#workspace-label'),
    welcome: $('#welcome'),
    panes: $('#panes'),
    tabs: $('#tabs'),
    sidebar: $('#sidebar'),
    outlinePanel: $('#outline-panel'),
    outlineList: $('#outline-list'),
    outlineHotEdge: $('#outline-hot-edge'),
    outlinePin: $('#outline-pin'),
    winControls: $('#win-controls'),
    folderModal: $('#folder-modal'),
    folderPathInput: $('#folder-path-input'),
    driveList: $('#drive-list'),
    browsePath: $('#browse-path'),
    browseList: $('#browse-list'),
    contextMenu: $('#context-menu'),
    promptModal: $('#prompt-modal'),
    promptTitle: $('#prompt-title'),
    promptInput: $('#prompt-input'),
    draftModal: $('#draft-modal'),
    draftLead: $('#draft-lead'),
    draftMeta: $('#draft-meta'),
    draftPreview: $('#draft-preview'),
    guardModal: $('#guard-modal'),
    guardTitle: $('#guard-title'),
    guardLead: $('#guard-lead'),
    guardCause: $('#guard-cause'),
    guardBefore: $('#guard-before'),
    guardAfter: $('#guard-after'),
    confirmModal: $('#confirm-modal'),
    confirmLead: $('#confirm-lead'),
    confirmDetail: $('#confirm-detail'),
    settingsModal: $('#settings-modal'),
    historyModal: $('#history-modal'),
    paletteOverlay: $('#palette-overlay'),
    paletteInput: $('#palette-input'),
    paletteList: $('#palette-list'),
    btnSave: $('#btn-save'),
    btnNewFile: $('#btn-new-file'),
    btnNewFolder: $('#btn-new-folder'),
    btnRefresh: $('#btn-refresh'),
    windowTitle: $('#window-title'),
    dirtyDot: $('#dirty-dot'),
    statusBar: $('#status-bar'),
    statusPath: $('#status-path'),
    statusDirty: $('#status-dirty'),
    statusWords: $('#status-words'),
    statusEncoding: $('#status-encoding'),
    statusPanes: $('#status-panes'),
    searchOverlay: $('#search-overlay'),
    searchInput: $('#search-input'),
    searchCase: $('#search-case'),
    searchWord: $('#search-word'),
    searchRegex: $('#search-regex'),
    searchMeta: $('#search-meta'),
    searchResults: $('#search-results'),
    findPanel: $('#find-panel'),
    findInput: $('#find-input'),
    findCount: $('#find-count'),
    findReplaceRow: $('#find-replace-row'),
    findReplaceInput: $('#find-replace-input'),
    findCase: $('#find-case'),
    findWord: $('#find-word'),
    findRegex: $('#find-regex'),
  };

  // ───────── Utils ─────────
  // API token handed over by the server via the page URL (see server/index.js)
  const API_TOKEN = (() => {
    const q = new URLSearchParams(location.search).get('token');
    try {
      if (q) {
        sessionStorage.setItem('md-token', q);
        return q;
      }
      return sessionStorage.getItem('md-token') || '';
    } catch {
      return q || '';
    }
  })();

  /**
   * encodeURIComponent leaves !'()* unescaped, which breaks any downstream
   * parsing of the URL (and markdown link syntax). Escape them too so a raw
   * URL only ever contains [A-Za-z0-9%._~-].
   */
  function encPath(p) {
    return encodeURIComponent(p).replace(
      /[!'()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
    );
  }

  function rawUrl(relPath) {
    return `/api/raw?path=${encPath(relPath)}&token=${encodeURIComponent(API_TOKEN)}`;
  }

  // Matches only URLs this session generated: the exact token acts as the
  // discriminator, so literal `/api/raw?path=…` text inside a document
  // (code samples, docs about this app) is never rewritten.
  const RAW_URL_RE = new RegExp(
    '(?:https?://[^/\\s"\'()<>]+)?/api/raw\\?path=([A-Za-z0-9%._~-]+)&token=' +
      String(API_TOKEN).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    'g'
  );

  async function api(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Token': API_TOKEN,
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || res.statusText);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function isMarkdownPath(p) {
    return /\.(md|markdown|mdx)$/i.test(String(p || ''));
  }

  /** Return the browser preview kind for a path, or null for editable text. */
  function mediaKindForPath(p) {
    const match = String(p || '')
      .toLowerCase()
      .match(/\.([a-z0-9]+)$/);
    const ext = match ? match[1] : '';
    if (/^(png|jpe?g|webp|webg|gif|bmp|svg|ico|avif)$/.test(ext)) return 'image';
    if (/^(mp4|webm|ogv|mov|m4v|avi)$/.test(ext)) return 'video';
    if (/^(mp3|wav|ogg|m4a|aac|flac)$/.test(ext)) return 'audio';
    return null;
  }

  function formatBytes(value) {
    let size = Math.max(0, Number(value) || 0);
    const units = ['B', 'KB', 'MB', 'GB'];
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit += 1;
    }
    return `${size < 10 && unit ? size.toFixed(1) : Math.round(size)} ${units[unit]}`;
  }

  // ───────── Toast ─────────
  let toastHost = null;
  function showToast(msg, type = 'info', timeout = 3600) {
    if (!toastHost) {
      toastHost = document.createElement('div');
      toastHost.className = 'toast-host';
      document.body.appendChild(toastHost);
    }
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.textContent = msg;
    toastHost.appendChild(t);
    requestAnimationFrame(() => t.classList.add('show'));
    setTimeout(() => {
      t.classList.remove('show');
      setTimeout(() => t.remove(), 300);
    }, timeout);
  }

  // ───────── Persistent state ─────────
  /**
   * Settings must NOT live in localStorage on the desktop: the server binds an
   * ephemeral port, so the page origin changes every launch and web storage
   * comes back empty. Desktop keeps them in userData via the main process and
   * mirrors them in memory so reads stay synchronous; the browser build falls
   * back to localStorage.
   */
  const store = (() => {
    let mem = null;
    let flushTimer = null;
    const flush = () => {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(() => {
        window.desktop.prefsSave(mem).catch(() => {});
      }, 250);
    };
    return {
      async init() {
        if (!isDesktopApp() || typeof window.desktop.prefsLoad !== 'function') return;
        try {
          mem = (await window.desktop.prefsLoad()) || {};
        } catch {
          mem = {};
        }
      },
      getItem(key) {
        if (mem) return Object.prototype.hasOwnProperty.call(mem, key) ? mem[key] : null;
        try {
          return localStorage.getItem(key);
        } catch {
          return null;
        }
      },
      setItem(key, value) {
        if (mem) {
          mem[key] = String(value);
          flush();
          return;
        }
        try {
          localStorage.setItem(key, String(value));
        } catch {
          /* quota — non-fatal for settings */
        }
      },
      removeItem(key) {
        if (mem) {
          delete mem[key];
          flush();
          return;
        }
        try {
          localStorage.removeItem(key);
        } catch {
          /* ignore */
        }
      },
      /**
       * Write pending changes without waiting out the debounce. Used on the
       * quit path, where the window can be destroyed before the timer fires.
       * The browser build writes through synchronously, so it is a no-op there.
       */
      flushNow() {
        if (!mem) return Promise.resolve();
        clearTimeout(flushTimer);
        return window.desktop.prefsSave(mem).catch(() => {});
      },
    };
  })();

  // ───────── Crash-recovery drafts ─────────
  // Idle debounce keeps the common case cheap; the ceiling is what makes the
  // draft a crash guarantee. Without it every keystroke rescheduled the timer,
  // so a fast typist never stopped long enough for anything to reach disk and a
  // crash mid-paragraph lost the whole paragraph.
  const DRAFT_IDLE_MS = 800;
  const DRAFT_MAX_WAIT_MS = 2000;

  function draftKey(docPath) {
    return `md-draft:${state.workspace || ''}:${docPath}`;
  }

  function useDesktopDrafts() {
    return isDesktopApp() && typeof window.desktop.draftWrite === 'function';
  }

  function writeDraft(doc) {
    if (!doc) return;
    // The ceiling is per burst of edits: once something reached disk the next
    // burst gets a fresh window.
    doc.draftDeadline = 0;
    if (!isDirty(doc)) return;
    // Identity guard: a pending debounce may fire after the doc was closed or
    // deleted (its draft already cleared) — never resurrect it.
    if (state.docs.get(doc.path) !== doc) return;
    if ((doc.content || '').length > 8 * 1024 * 1024) return;
    const record = { content: doc.content, baseMtime: doc.mtime, savedAt: Date.now() };
    if (useDesktopDrafts()) {
      window.desktop.draftWrite(draftKey(doc.path), record).catch(() => {});
      return;
    }
    try {
      localStorage.setItem(draftKey(doc.path), JSON.stringify(record));
    } catch {
      /* storage full — skip draft */
    }
  }

  async function readDraft(docPath) {
    if (useDesktopDrafts()) {
      try {
        return await window.desktop.draftRead(draftKey(docPath));
      } catch {
        return null;
      }
    }
    try {
      const raw = localStorage.getItem(draftKey(docPath));
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function clearDraft(docPath) {
    if (useDesktopDrafts()) {
      window.desktop.draftDelete(draftKey(docPath)).catch(() => {});
      return;
    }
    try {
      localStorage.removeItem(draftKey(docPath));
    } catch {
      /* ignore */
    }
  }

  /** All stored drafts as {key, content, …}, for post-rename key migration */
  async function listDrafts() {
    if (useDesktopDrafts()) {
      try {
        return await window.desktop.draftList();
      } catch {
        return [];
      }
    }
    const out = [];
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith('md-draft:')) continue;
        try {
          out.push({ key, ...JSON.parse(localStorage.getItem(key)) });
        } catch {
          /* skip */
        }
      }
    } catch {
      /* ignore */
    }
    return out;
  }

  function writeDraftRaw(key, record) {
    if (useDesktopDrafts()) {
      window.desktop.draftWrite(key, record).catch(() => {});
      return;
    }
    try {
      localStorage.setItem(key, JSON.stringify(record));
    } catch {
      /* ignore */
    }
  }

  function clearDraftRaw(key) {
    if (useDesktopDrafts()) {
      window.desktop.draftDelete(key).catch(() => {});
      return;
    }
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }

  /**
   * Recovery prompt for a crash draft. Resolves to 'restore' | 'later' | 'discard'.
   *
   * Deliberately NOT confirm(): a native dialog freezes the entire renderer
   * (blank editor, no repaint, no IPC) until it is answered, and its cancel
   * branch — which is also what Esc, a mis-click or an automatically dismissed
   * dialog produces — used to delete the only surviving copy of the unsaved
   * work. Here nothing is deleted unless the user explicitly asks for it.
   */
  let draftPromptQueue = Promise.resolve();

  function askDraftRecovery(doc, draft, diskContent) {
    const run = () =>
      new Promise((resolve) => {
        const okBtn = $('#draft-restore');
        const laterBtn = $('#draft-later');
        const discardBtn = $('#draft-discard');
        const lines = (s) => String(s || '').split('\n').length;
        const when = draft.savedAt ? new Date(draft.savedAt) : null;

        el.draftLead.textContent = `「${doc.name}」有一份未保存的草稿，可能来自上次崩溃或异常退出。`;
        el.draftMeta.textContent =
          `草稿时间：${when && !isNaN(when) ? when.toLocaleString('zh-CN') : '未知'} · ` +
          `草稿 ${lines(draft.content)} 行，磁盘 ${lines(diskContent)} 行`;
        // textContent, never innerHTML — the preview is arbitrary file content
        const preview = String(draft.content || '');
        el.draftPreview.textContent =
          preview.length > 4000 ? preview.slice(0, 4000) + '\n…（已截断）' : preview;
        el.draftModal.hidden = false;
        okBtn.focus();

        const cleanup = (choice) => {
          el.draftModal.hidden = true;
          okBtn.removeEventListener('click', onOk);
          laterBtn.removeEventListener('click', onLater);
          discardBtn.removeEventListener('click', onDiscard);
          el.draftModal.removeEventListener('mousedown', onBackdrop);
          document.removeEventListener('keydown', onKey, true);
          resolve(choice);
        };
        const onOk = () => cleanup('restore');
        const onLater = () => cleanup('later');
        const onDiscard = () => cleanup('discard');
        // Esc / backdrop must be the harmless answer, never the destructive one
        const onBackdrop = (e) => {
          if (e.target === el.draftModal) cleanup('later');
        };
        const onKey = (e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cleanup('later');
          }
        };
        okBtn.addEventListener('click', onOk);
        laterBtn.addEventListener('click', onLater);
        discardBtn.addEventListener('click', onDiscard);
        el.draftModal.addEventListener('mousedown', onBackdrop);
        document.addEventListener('keydown', onKey, true);
      });
    // One modal, possibly several drafts (multi-file restore): queue them.
    const next = draftPromptQueue.then(run, run);
    draftPromptQueue = next.catch(() => {});
    return next;
  }

  /** Offer to restore a crash draft for an already-mounted doc. */
  async function offerDraftRestore(doc, draft) {
    const diskContent = doc.savedContent;
    const choice = await askDraftRecovery(doc, draft, diskContent);
    // The tab may have been closed (and its draft cleared) while the prompt
    // was up — acting on a detached doc would resurrect it.
    if (state.docs.get(doc.path) !== doc) return;
    if (choice === 'discard') {
      clearDraft(doc.path);
      showToast(`已丢弃「${doc.name}」的草稿`, 'info');
      return;
    }
    if (choice !== 'restore') {
      showToast(`已保留「${doc.name}」的草稿，下次打开仍可恢复`, 'info');
      return;
    }
    doc.content = draft.content;
    // Remount rather than setValue(): the editor may still be booting, and
    // initVditor is the one path known to load content safely.
    let owner = null;
    for (const pane of state.panes) {
      if (pane.activePath !== doc.path) continue;
      initVditor(pane, doc.content);
      owner = owner || pane;
    }
    if (owner) doc.editedInPaneId = owner.id;
    const active = getActiveDoc();
    el.btnSave.disabled = !active || !isDirty(active);
    renderAllTabs();
    refreshTreeMarkers();
    updateStatus();
    updateOutline();
    showToast(`已恢复「${doc.name}」的草稿，按 Ctrl+S 写入文件`, 'success', 5000);
  }

  /**
   * Reverse of fixRenderedImages: wysiwyg getValue() serializes the live DOM
   * (lute.VditorDOM2Md), so rewritten `/api/raw?path=…` srcs would otherwise
   * leak into the saved markdown. Convert them back to doc-relative paths.
   */
  function denormalizeAssetUrls(docPath, md) {
    if (!md || md.indexOf('/api/raw?') === -1) return md;
    const docDir =
      docPath && docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : '';
    RAW_URL_RE.lastIndex = 0;
    return md.replace(RAW_URL_RE, (match, enc) => {
      let rel;
      try {
        rel = decodeURIComponent(enc);
      } catch {
        return match;
      }
      const from = docDir ? docDir.split('/') : [];
      const to = rel.split('/');
      while (from.length && to.length && from[0] === to[0]) {
        from.shift();
        to.shift();
      }
      const out = [...from.map(() => '..'), ...to].join('/');
      return out.startsWith('.') ? out : `./${out}`;
    });
  }

  /** Single safe path for reading editor content back into the doc buffer */
  function markdownFromPane(pane) {
    if (pane.plainEl) return pane.plainEl.value;
    if (!pane.vditor) return null;
    let v;
    try {
      v = pane.vditor.getValue();
    } catch {
      return null;
    }
    return denormalizeAssetUrls(pane.activePath, v);
  }

  // ───────── Local history ─────────
  /*
   * Versions of a file as it was before each save. Deliberately separate from
   * crash drafts: a draft is unsaved work that must survive a crash, history is
   * saved work that a later save replaced. The two protect against different
   * accidents and neither substitutes for the other.
   */
  function historyKey(docPath) {
    return `md-history:${state.workspace || ''}:${docPath}`;
  }

  function historyAvailable() {
    return isDesktopApp() && typeof window.desktop.historyWrite === 'function';
  }

  function writeHistory(doc, content) {
    if (!historyAvailable() || !doc || !content) return;
    window.desktop.historyWrite(historyKey(doc.path), content).catch(() => {});
  }

  const history = { path: null, items: [], index: -1, content: '' };

  function formatWhen(ms) {
    const d = new Date(Number(ms) || 0);
    if (isNaN(d)) return '未知时间';
    const pad = (n) => String(n).padStart(2, '0');
    const today = new Date();
    const sameDay =
      d.getFullYear() === today.getFullYear() &&
      d.getMonth() === today.getMonth() &&
      d.getDate() === today.getDate();
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return sameDay ? `今天 ${time}` : `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
  }

  async function openHistory() {
    const doc = getActiveDoc();
    if (!doc) {
      showToast('请先打开一个文档', 'warn');
      return;
    }
    if (!historyAvailable()) {
      showToast('本地历史需要在桌面版中使用', 'warn');
      return;
    }
    flushAllPanes();
    history.path = doc.path;
    history.items = await window.desktop.historyList(historyKey(doc.path)).catch(() => []);
    history.index = history.items.length ? 0 : -1;
    history.content = '';
    if (el.historyModal) el.historyModal.hidden = false;
    $('#history-title').textContent = `本地历史 — ${doc.name}`;
    renderHistoryList();
    if (history.index >= 0) await selectHistory(0);
    else {
      $('#history-preview').textContent =
        '这个文件还没有历史版本。每次保存都会把被覆盖掉的那一版存进来（最多 30 版）。';
      $('#history-restore').disabled = true;
    }
  }

  function closeHistory() {
    if (el.historyModal) el.historyModal.hidden = true;
  }

  function renderHistoryList() {
    const list = $('#history-list');
    if (!list) return;
    list.innerHTML = '';
    history.items.forEach((item, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'history-item' + (i === history.index ? ' active' : '');
      const when = document.createElement('span');
      when.className = 'history-when';
      when.textContent = formatWhen(item.savedAt);
      const size = document.createElement('span');
      size.className = 'history-size';
      size.textContent = `${Math.max(1, Math.round(item.size / 1024))} KB`;
      row.appendChild(when);
      row.appendChild(size);
      row.addEventListener('click', () => selectHistory(i));
      list.appendChild(row);
    });
  }

  async function selectHistory(i) {
    const item = history.items[i];
    if (!item) return;
    history.index = i;
    renderHistoryList();
    const text = await window.desktop
      .historyRead(historyKey(history.path), item.id)
      .catch(() => null);
    history.content = typeof text === 'string' ? text : '';
    // textContent, never innerHTML: this is arbitrary file content
    $('#history-preview').textContent = history.content || '（这一版读不出来了）';
    $('#history-restore').disabled = !history.content;
  }

  /**
   * Put the selected version into the editor and leave it dirty. Writing it
   * straight to disk would replace the current file with no way back short of
   * another history entry — this way the user reads it first and presses Ctrl+S.
   */
  function restoreHistory() {
    const doc = history.path ? state.docs.get(history.path) : null;
    if (!doc || !history.content) return;
    doc.content = history.content;
    doc.inputDirty = false;
    let owner = null;
    for (const pane of state.panes) {
      if (pane.activePath !== doc.path) continue;
      initVditor(pane, doc.content);
      owner = owner || pane;
    }
    if (owner) doc.editedInPaneId = owner.id;
    else {
      openFile(doc.path).catch(() => {});
    }
    renderAllTabs();
    refreshTreeMarkers();
    updateStatus();
    updateOutline();
    el.btnSave.disabled = !isDirty(doc);
    closeHistory();
    showToast('已把这一版放回编辑器，确认无误后按 Ctrl+S 写入文件', 'success', 6000);
  }

  function bindHistoryDialog() {
    $('#history-close')?.addEventListener('click', closeHistory);
    $('#history-restore')?.addEventListener('click', restoreHistory);
    el.historyModal?.addEventListener('mousedown', (e) => {
      if (e.target === el.historyModal) closeHistory();
    });
  }

  // ───────── Save guard (round-trip safety) ─────────
  /*
   * lute can drop content when it *parses* markdown, and the editor writes
   * markdown it produced from a DOM that was never parsed — so a document can
   * be written to disk in a shape that loses text the next time it is opened.
   * Two such shapes are confirmed (docs/block-syntax.md §4); the nastier one is
   * a `|` typed into a table cell, where the neighbouring cell disappears only
   * on reopen, long after the edit the user could connect it to.
   *
   * The check: parse the exact bytes we are about to write and render them
   * back. That composition is literally "save, then reopen", so any difference
   * is a difference the user will actually experience. Content that came out of
   * the editor is already lute-normalized and is a fixed point, which is why
   * this does not fire on ordinary documents — see scripts/idempotence-guard-check.js
   * for the corpus sweep, and note the comment there about why testing the
   * *second* hop instead would silently miss the table-pipe case.
   */

  // Serializing is ~1s per 200 KB, and it runs on the UI thread during Ctrl+S.
  const GUARD_MAX_CHARS = 200000;

  function guardNormalize(s) {
    return String(s == null ? '' : s)
      .replace(/\r\n/g, '\n')
      .replace(/\s+$/, '');
  }

  /** Any mounted WYSIWYG editor's engine; they are all built with one config. */
  function getLute() {
    for (const pane of state.panes) {
      const lute = pane.vditor && pane.vditor.vditor && pane.vditor.vditor.lute;
      if (lute && typeof lute.Md2VditorDOM === 'function') return lute;
    }
    return null;
  }

  /** Split a table row on unescaped pipes, ignoring the outer delimiters. */
  function splitTableCells(row) {
    const inner = row.replace(/^\s*\|/, '').replace(/\|\s*$/, '');
    const out = [];
    let buf = '';
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '\\' && inner[i + 1] === '|') {
        buf += '\\|';
        i++;
      } else if (inner[i] === '|') {
        out.push(buf);
        buf = '';
      } else {
        buf += inner[i];
      }
    }
    out.push(buf);
    return out;
  }

  /**
   * Rows carrying more cells than their table has columns — the fingerprint of
   * an unescaped `|` typed into a cell. Used only to name the cause; no repair
   * is attempted, because `| a|b | 2 |` could equally have meant "a|b","2" or
   * "a","b|2" and guessing would corrupt the very file the guard protects.
   */
  function overflowingTableRows(md) {
    const ROW = /^\s*\|.*\|\s*$/;
    const DELIM = /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$/;
    const lines = md.split('\n');
    const hits = [];
    let inFence = false;
    let cols = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (!ROW.test(line)) {
        cols = 0;
        continue;
      }
      if (DELIM.test(line)) {
        cols = splitTableCells(line).length;
        continue;
      }
      // A header row defines the width; it cannot itself be too wide.
      if (DELIM.test(lines[i + 1] || '')) {
        cols = 0;
        continue;
      }
      if (cols && splitTableCells(line).length > cols) {
        hits.push({ line: i + 1, text: line.trim() });
      }
    }
    return hits;
  }

  /** 1-based first line whose text differs; 0 when the two agree. */
  function firstDivergentLine(a, b) {
    const la = a.split('\n');
    const lb = b.split('\n');
    for (let i = 0; i < Math.max(la.length, lb.length); i++) {
      if (la[i] !== lb[i]) return i + 1;
    }
    return 0;
  }

  /** A few lines of context around `line`, for the side-by-side preview. */
  function guardExcerpt(text, line, span = 4) {
    const lines = text.split('\n');
    const from = Math.max(0, line - 1 - span);
    const to = Math.min(lines.length, line - 1 + span + 1);
    const body = lines.slice(from, to).map((s, i) => `${from + i + 1}  ${s}`);
    if (from > 0) body.unshift('…');
    if (to < lines.length) body.push('…');
    return body.join('\n');
  }

  /**
   * null when `md` survives a parse unchanged (or the check cannot run),
   * otherwise a report of what the parse would do to it.
   */
  function roundTripReport(md) {
    if (!state.saveGuard) return null;
    if (!md || md.length > GUARD_MAX_CHARS) return null;
    const lute = getLute();
    if (!lute) return null;
    let reopened;
    try {
      reopened = lute.VditorDOM2Md(lute.Md2VditorDOM(md));
    } catch {
      // The engine failing is not evidence of damage — stay out of the way.
      return null;
    }
    const before = guardNormalize(md);
    const after = guardNormalize(reopened);
    if (before === after) return null;
    const line = firstDivergentLine(before, after);
    return {
      line,
      before: guardExcerpt(before, line),
      after: guardExcerpt(after, line),
      lost: before.length - after.length,
      pipeRows: overflowingTableRows(before).filter((h) => Math.abs(h.line - line) <= 3),
    };
  }

  /** Same check, gated on the things that only matter when writing a file. */
  function inspectSaveSafety(doc) {
    if (!doc || !isMarkdownPath(doc.path)) return null;
    if (state.guardAccepted.get(doc.path) === doc.content) return null;
    return roundTripReport(doc.content);
  }

  /** Why it happened, in terms of something the user can act on. */
  function guardCauseText(report) {
    if (report.pipeRows.length) {
      const rows = report.pipeRows.map((h) => h.line).join('、');
      return (
        `第 ${rows} 行的表格里有没有转义的 “|”，重新打开时会被当成列分隔符，` +
        '右边的单元格会被丢掉。把单元格文字里的 “|” 改写成 “\\|” 即可。'
      );
    }
    if (/<\/?\w+/.test(report.before) && report.lost > 0) {
      return (
        '这段原始 HTML（常见于从飞书 / Notion 导出的含合并单元格的表格）跨越了空行，' +
        'Markdown 解析器会在空行处截断它。把整块 HTML 写成不含空行的形式即可。'
      );
    }
    return '重新打开这个文件时，下面这段内容会被解析成不一样的东西。';
  }

  let guardPromptQueue = Promise.resolve();

  /**
   * Resolves 'ok' | 'cancel'. Queued: one bulk save can trip over several docs.
   * `lead` says what is about to happen; the rest of the card is the evidence.
   */
  function askRoundTripRisk(
    report,
    { lead, title = '保存会改变文件内容', confirmLabel = '仍然保存' }
  ) {
    const run = () =>
      new Promise((resolve) => {
        if (!el.guardModal) return resolve('ok');
        if (el.guardTitle) el.guardTitle.textContent = title;
        el.guardLead.textContent = lead;
        el.guardCause.textContent = guardCauseText(report);
        el.guardBefore.textContent = report.before;
        el.guardAfter.textContent = report.after;
        el.guardModal.hidden = false;

        const saveBtn = $('#guard-save');
        const cancelBtn = $('#guard-cancel');
        saveBtn.textContent = confirmLabel;
        const cleanup = (choice) => {
          el.guardModal.hidden = true;
          saveBtn.removeEventListener('click', onSave);
          cancelBtn.removeEventListener('click', onCancel);
          el.guardModal.removeEventListener('mousedown', onBackdrop);
          document.removeEventListener('keydown', onKey, true);
          resolve(choice);
        };
        const onSave = () => cleanup('ok');
        const onCancel = () => cleanup('cancel');
        // Esc / backdrop must pick the option that cannot lose anything
        const onBackdrop = (e) => {
          if (e.target === el.guardModal) cleanup('cancel');
        };
        const onKey = (e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cleanup('cancel');
          }
        };
        saveBtn.addEventListener('click', onSave);
        cancelBtn.addEventListener('click', onCancel);
        el.guardModal.addEventListener('mousedown', onBackdrop);
        document.addEventListener('keydown', onKey, true);
      });
    const next = guardPromptQueue.then(run, run);
    guardPromptQueue = next.catch(() => {});
    return next;
  }

  // ───────── Confirmation dialog ─────────
  let confirmQueue = Promise.resolve();

  /**
   * In-app replacement for window.confirm(). Resolves true only when the user
   * picks the confirm button; Esc, the backdrop and cancel all mean "no", so the
   * answer that cannot lose anything is also the easiest one to give.
   *
   * A native confirm() is not an option here: it blocks the whole renderer for
   * as long as it is up (that is what froze the editor during crash-draft
   * recovery, see askDraftRecovery) and it draws OS chrome in a frameless
   * window. Queued, because one bulk operation can ask several times.
   */
  function askConfirm({
    title = '确认',
    lead = '',
    detail = '',
    confirmLabel = '确定',
    cancelLabel = '取消',
    danger = false,
  } = {}) {
    const run = () =>
      new Promise((resolve) => {
        const modal = el.confirmModal;
        const okBtn = $('#confirm-ok');
        const cancelBtn = $('#confirm-cancel');
        if (!modal || !okBtn || !cancelBtn) return resolve(false);
        $('#confirm-title').textContent = title;
        el.confirmLead.textContent = lead;
        el.confirmDetail.textContent = detail;
        el.confirmDetail.hidden = !detail;
        okBtn.textContent = confirmLabel;
        okBtn.classList.toggle('danger', !!danger);
        cancelBtn.textContent = cancelLabel;
        modal.hidden = false;
        // Focus the safe option: Enter must not be able to confirm a delete
        (danger ? cancelBtn : okBtn).focus();

        const cleanup = (answer) => {
          modal.hidden = true;
          okBtn.removeEventListener('click', onOk);
          cancelBtn.removeEventListener('click', onCancel);
          modal.removeEventListener('mousedown', onBackdrop);
          document.removeEventListener('keydown', onKey, true);
          resolve(answer);
        };
        const onOk = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onBackdrop = (e) => {
          if (e.target === modal) cleanup(false);
        };
        const onKey = (e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            cleanup(false);
          }
        };
        okBtn.addEventListener('click', onOk);
        cancelBtn.addEventListener('click', onCancel);
        modal.addEventListener('mousedown', onBackdrop);
        document.addEventListener('keydown', onKey, true);
      });
    const next = confirmQueue.then(run, run);
    confirmQueue = next.catch(() => false);
    return next;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isDirty(doc) {
    if (!doc) return false;
    // inputDirty: keystrokes that are still on screen but not yet serialized
    // into doc.content (the flush below trails typing by a fraction of a
    // second). Comparing buffers alone would report "clean" mid-typing and
    // markDocChanged would then clear the crash draft under the user's hands.
    return doc.inputDirty === true || doc.content !== doc.savedContent;
  }

  function anyDirtyForPath(path) {
    const doc = state.docs.get(path);
    return isDirty(doc);
  }

  function parentDir(p, isDir) {
    if (!p) return '';
    if (isDir) return p;
    const i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(0, i) : '';
  }

  function getPane(id) {
    return state.panes.find((p) => p.id === id) || null;
  }

  function getActivePane() {
    return getPane(state.activePaneId) || state.panes[0] || null;
  }

  function getActiveDoc() {
    const pane = getActivePane();
    if (!pane || !pane.activePath) return null;
    return state.docs.get(pane.activePath) || null;
  }

  // ───────── Appearance ─────────
  function applyContentWidth(pct) {
    const w = [60, 65, 70].includes(Number(pct)) ? Number(pct) : 60;
    state.contentWidth = w;
    store.setItem('md-content-width', String(w));
    document.documentElement.style.setProperty('--content-width-pct', w + '%');
    $$('.settings-width-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.width) === w);
    });
    scheduleAllPaneEnhancements();
  }

  /*
   * Typography is applied as CSS custom properties that the document stylesheet
   * reads. That is deliberate: changing the font or size never touches the
   * editor instance, so it cannot cost the undo stack, the caret or the scroll
   * position the way a remount would.
   */
  const EDITOR_FONTS = {
    default: 'var(--font-editor)',
    serif: '"Songti SC", "SimSun", Georgia, "Times New Roman", serif',
    sans: '"Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
    mono: 'var(--font-mono)',
  };
  const FONT_SIZES = [15, 16, 17, 18, 19, 21];
  const LINE_HEIGHTS = ['1.5', '1.8', '2', '2.2'];
  const AUTOSAVE_DELAYS = [1500, 3000, 5000, 10000];
  const IMAGE_DIRS = ['sibling', 'perDoc', 'root'];
  // Ctrl+= / Ctrl+- steps through these; the settings dialog sets the base size
  const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8];

  function applyEditorFont(key) {
    const name = Object.prototype.hasOwnProperty.call(EDITOR_FONTS, key) ? key : 'default';
    state.editorFont = name;
    store.setItem('md-editor-font', name);
    document.documentElement.style.setProperty('--editor-font', EDITOR_FONTS[name]);
    scheduleAllPaneEnhancements();
  }

  /** Rendered size = the size chosen in settings, scaled by the zoom level */
  function applyEditorMetrics() {
    const px = state.fontSize * state.zoom;
    document.documentElement.style.setProperty('--editor-font-size', `${px.toFixed(2)}px`);
    scheduleAllPaneEnhancements();
  }

  function applyFontSize(px) {
    const size = FONT_SIZES.includes(Number(px)) ? Number(px) : 17;
    state.fontSize = size;
    store.setItem('md-font-size', String(size));
    applyEditorMetrics();
  }

  function applyLineHeight(value) {
    const lh = LINE_HEIGHTS.includes(String(value)) ? String(value) : '1.8';
    state.lineHeight = lh;
    store.setItem('md-line-height', lh);
    document.documentElement.style.setProperty('--editor-line-height', lh);
    scheduleAllPaneEnhancements();
  }

  function applyZoom(factor) {
    const z = ZOOM_STEPS.includes(Number(factor)) ? Number(factor) : 1;
    state.zoom = z;
    store.setItem('md-zoom', String(z));
    applyEditorMetrics();
  }

  /** A delta of 0 resets to 100% */
  function stepZoom(delta) {
    if (!delta) {
      applyZoom(1);
      return;
    }
    const at = ZOOM_STEPS.indexOf(state.zoom);
    const next = Math.min(ZOOM_STEPS.length - 1, Math.max(0, (at < 0 ? 2 : at) + delta));
    applyZoom(ZOOM_STEPS[next]);
  }

  function applyTheme(theme) {
    state.theme = theme;
    el.html.setAttribute('data-theme', theme);
    store.setItem('md-theme', theme);
    const hljsLink = document.getElementById('hljs-theme');
    if (hljsLink) {
      hljsLink.href =
        theme === 'dark'
          ? '/vendor/vditor/dist/js/highlight.js/styles/github-dark.min.css'
          : '/vendor/vditor/dist/js/highlight.js/styles/github.min.css';
    }
    for (const pane of state.panes) {
      if (!pane.vditor) continue;
      try {
        // setTheme swaps a class and two stylesheet links in place. Rebuilding
        // the editor — what this used to do — threw away the undo stack, the
        // caret and the scroll position on every Ctrl+\.
        pane.vditor.setTheme(
          theme === 'dark' ? 'dark' : 'classic',
          theme === 'dark' ? 'dark' : 'light',
          theme === 'dark' ? 'github-dark' : 'github'
        );
      } catch {
        recreateVditor(pane);
        continue;
      }
      rerenderMermaid(pane);
      schedulePaneEnhancements(pane);
    }
  }

  /**
   * Mermaid bakes the colour scheme into the SVG it emits and refuses to touch a
   * diagram it has already processed, so after a theme switch the diagrams are
   * the one thing left in the old colours. Put their source back (it is still in
   * the editable <pre> beside the preview) and let vditor render them again.
   * Only the preview layer is written to, and that layer is regenerated from the
   * same source on every keystroke — nothing here can reach the markdown.
   */
  function rerenderMermaid(pane) {
    if (!pane || !pane.host) return;
    if (typeof Vditor === 'undefined' || typeof Vditor.mermaidRender !== 'function') return;
    const rendered = pane.host.querySelectorAll(
      '.vditor-wysiwyg__preview .language-mermaid[data-processed="true"]'
    );
    let any = false;
    rendered.forEach((node) => {
      const block = node.closest('.vditor-wysiwyg__block');
      const source = block && block.querySelector('pre.vditor-wysiwyg__pre code');
      const code = source ? source.textContent : '';
      if (!code || !code.trim()) return;
      node.removeAttribute('data-processed');
      node.textContent = code;
      any = true;
    });
    if (!any) return;
    try {
      Vditor.mermaidRender(pane.host, '/vendor/vditor', state.theme);
    } catch {
      /* diagrams keep the old colours until the next edit */
    }
  }

  // ───────── WebSocket ─────────
  let wsRetries = 0;
  function connectWs() {
    if (!API_TOKEN) return; // handshake would be rejected — see showTokenBanner
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/?token=${encodeURIComponent(API_TOKEN)}`);
    state.ws = ws;
    ws.onopen = () => {
      wsRetries = 0;
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === 'fs') onFsEvent(msg);
    };
    ws.onclose = () => {
      // Back off instead of hammering forever: after a server restart the
      // token is stale and every handshake is rejected.
      wsRetries += 1;
      if (wsRetries > 6) {
        showTokenBanner(
          '与本地服务的连接已断开（可能是服务已重启）。请重新打开控制台打印的带 ?token= 的地址。'
        );
        return;
      }
      setTimeout(connectWs, Math.min(1500 * wsRetries, 10000));
    };
  }

  /** Persistent, non-dismissable notice for states the user must act on */
  function showTokenBanner(text) {
    let bar = document.getElementById('token-banner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'token-banner';
      bar.className = 'token-banner';
      document.body.appendChild(bar);
    }
    bar.textContent = text;
  }

  let fsTimer = null;
  function onFsEvent(msg) {
    if (state.suppressFs) return;
    clearTimeout(fsTimer);
    fsTimer = setTimeout(async () => {
      try {
        await refreshTree();
        if (msg.event === 'change' && state.docs.has(msg.path)) {
          const doc = state.docs.get(msg.path);
          if (doc.mediaKind) {
            const meta = await api(`/api/file/meta?path=${encodeURIComponent(msg.path)}`);
            doc.mtime = meta.mtime;
            doc.size = meta.size;
            for (const pane of state.panes) {
              if (pane.activePath === msg.path) initMediaViewer(pane, doc);
            }
            updateStatus();
            return;
          }
          const file = await api(`/api/file?path=${encodeURIComponent(msg.path)}`);
          // Our own write can arrive after suppressFs has expired (AV scan,
          // slow disk). Compare content rather than trusting the timer, so we
          // neither reload over the cursor nor cry "externally modified".
          if (file.content === doc.savedContent) {
            doc.mtime = file.mtime;
            return;
          }
          if (!isDirty(doc)) {
            doc.content = file.content;
            doc.savedContent = file.content;
            doc.mtime = file.mtime;
            // The external write may have changed the encoding too
            doc.encoding = file.encoding || 'utf8';
            doc.bom = !!file.bom;
            doc.externalNotice = false;
            clearDraft(doc.path);
            for (const pane of state.panes) {
              if (pane.activePath === msg.path) setPaneContent(pane, file.content);
            }
            renderAllTabs();
            updateStatus();
          } else if (!doc.externalNotice) {
            doc.externalNotice = true;
            showToast(`「${doc.name}」已在磁盘上被外部修改，保存时将提示冲突`, 'warn', 5000);
          }
        }
      } catch {
        /* ignore */
      }
    }, 180);
  }

  // ───────── Workspace / tree ─────────
  /**
   * Open a file given by absolute OS path — a double-clicked .md, or one handed
   * over by a second instance. Its folder becomes the workspace when the file is
   * not already inside the open one; every server path is resolved against that
   * root, so there is no "loose file" mode to keep working.
   */
  async function openExternalFile(absPath) {
    const norm = String(absPath || '').replace(/\\/g, '/');
    if (!norm) return;
    const cut = norm.lastIndexOf('/');
    if (cut < 0) return;
    const dir = norm.slice(0, cut) || '/';
    const name = norm.slice(cut + 1);

    const inside = (() => {
      if (!state.workspace) return null;
      const root = state.workspace.replace(/\\/g, '/').replace(/\/+$/, '');
      if (norm === root) return null;
      if (!norm.toLowerCase().startsWith(root.toLowerCase() + '/')) return null;
      return norm.slice(root.length + 1);
    })();

    if (inside) {
      await openFile(inside);
      return;
    }
    await openWorkspace(dir);
    await openFile(name);
  }

  async function openWorkspace(folderPath) {
    const data = await api('/api/workspace/open', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    });
    state.workspace = data.root;
    state.workspaceName = data.name;
    state.tree = data.tree || [];
    state.expanded = new Set(
      state.tree
        .filter((n) => n.type === 'dir')
        .slice(0, 10)
        .map((n) => n.path)
    );
    store.setItem('md-last-workspace', data.root);
    rememberWorkspace(data.root);
    updateWorkspaceUI();
    renderTree();
    enableWorkspaceActions(true);
    announcePendingDrafts();
  }

  /**
   * A crash draft is only discoverable by reopening the exact file, which is a
   * poor bet right after a crash — say what is still pending as soon as the
   * workspace is back.
   */
  async function announcePendingDrafts() {
    const prefix = `md-draft:${state.workspace || ''}:`;
    let paths = [];
    try {
      paths = (await listDrafts())
        .map((rec) => (rec && typeof rec.key === 'string' ? rec.key : ''))
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    } catch {
      return;
    }
    if (!paths.length) return;
    showToast(
      `检测到 ${paths.length} 个文件有未保存的草稿：` +
        paths.slice(0, 3).join('、') +
        (paths.length > 3 ? ' 等' : '') +
        '，打开对应文件即可恢复',
      'warn',
      8000
    );
  }

  async function refreshTree() {
    if (!state.workspace) return;
    const data = await api('/api/tree');
    state.tree = data.tree || [];
    state.workspace = data.root;
    state.workspaceName = data.name;
    updateWorkspaceUI();
    renderTree();
  }

  function updateWorkspaceUI() {
    if (state.workspace) {
      el.treeEmpty.hidden = true;
      el.workspaceLabel.hidden = false;
      el.workspaceLabel.textContent = state.workspaceName || state.workspace;
      el.workspaceLabel.title = state.workspace;
    } else {
      el.treeEmpty.hidden = false;
      el.workspaceLabel.hidden = true;
    }
  }

  function enableWorkspaceActions(on) {
    el.btnNewFile.disabled = !on;
    el.btnNewFolder.disabled = !on;
    el.btnRefresh.disabled = !on;
  }

  function renderTree() {
    el.fileTree.innerHTML = '';
    if (!state.tree.length && state.workspace) {
      el.fileTree.innerHTML =
        '<div style="padding:12px;color:var(--fg-muted);font-size:12px;">文件夹为空</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const node of state.tree) frag.appendChild(renderNode(node, 0));
    el.fileTree.appendChild(frag);
  }

  /**
   * Active / dirty markers only, with no DOM rebuild.
   *
   * These two classes were the whole reason renderTree() ran on every keystroke
   * (markDocChanged → renderTree) and on every click into a pane: it re-created
   * every row, collapsed subtrees included, to move one CSS class.
   */
  function refreshTreeMarkers() {
    if (!el.fileTree) return;
    const active = getActiveDoc();
    const activePath = active ? active.path : null;
    for (const wrap of el.fileTree.querySelectorAll('.tree-node')) {
      const row = wrap.querySelector(':scope > .tree-item');
      if (!row) continue;
      const path = wrap.dataset.path;
      row.classList.toggle('active', !!activePath && path === activePath);
      if (wrap.dataset.type === 'file') row.classList.toggle('dirty', anyDirtyForPath(path));
    }
  }

  function renderNode(node, depth) {
    const wrap = document.createElement('div');
    wrap.className = 'tree-node';
    wrap.dataset.path = node.path;
    wrap.dataset.type = node.type;

    const row = document.createElement('div');
    row.className = 'tree-item';
    const activeDoc = getActiveDoc();
    if (activeDoc && activeDoc.path === node.path) row.classList.add('active');
    if (node.type === 'file' && anyDirtyForPath(node.path)) row.classList.add('dirty');

    for (let i = 0; i < depth; i++) {
      const ind = document.createElement('span');
      ind.className = 'tree-indent';
      row.appendChild(ind);
    }

    const twistie = document.createElement('span');
    twistie.className = 'tree-twistie' + (node.type === 'file' ? ' empty' : '');
    if (node.type === 'dir') {
      twistie.textContent = state.expanded.has(node.path) ? '▼' : '▶';
      twistie.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleExpand(node.path);
      });
    }
    row.appendChild(twistie);

    const icon = document.createElement('span');
    const isMd = node.ext === '.md' || node.ext === '.markdown' || node.ext === '.mdx';
    icon.className = `tree-icon ${node.type === 'dir' ? 'folder' : isMd ? 'md' : 'file'}`;
    // Quiet icons — no emoji noise
    icon.textContent = node.type === 'dir' ? '' : isMd ? '·' : '';
    row.appendChild(icon);

    const name = document.createElement('span');
    name.className = 'tree-name';
    name.textContent = node.name;
    name.title = node.path;
    row.appendChild(name);

    row.addEventListener('click', () => {
      if (node.type === 'dir') toggleExpand(node.path);
      else openFile(node.path, { paneId: state.activePaneId });
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, node);
    });
    setupTreeDrag(row, node);

    wrap.appendChild(row);
    // Children are built only while the folder is open. Rendering them anyway
    // and hiding them with CSS meant a workspace paid for every file it has on
    // every tree render, however little of it was on screen.
    if (node.type === 'dir' && node.children && state.expanded.has(node.path)) {
      const kids = document.createElement('div');
      kids.className = 'tree-children';
      for (const child of node.children) kids.appendChild(renderNode(child, depth + 1));
      wrap.appendChild(kids);
    }
    return wrap;
  }

  // ───────── Tree drag & drop (move files) ─────────
  /**
   * Dragging inside the tree moves the item on disk. Only the drop target is
   * decided here; every rule about whether a move is legal (a folder into
   * itself, a name collision, anything outside the workspace) is the server's
   * call — see /api/move. The client cannot be the authority on that, and the
   * feedback the user gets is the server's message.
   */
  let dragNode = null;

  function dropTargetDir(node) {
    if (!node) return null;
    return node.type === 'dir' ? node.path : parentDir(node.path, false);
  }

  function setupTreeDrag(row, node) {
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      dragNode = node;
      e.dataTransfer.effectAllowed = 'move';
      // Some platforms cancel a drag that carries no data at all
      e.dataTransfer.setData('text/plain', node.path);
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
      row.classList.remove('dragging');
      dragNode = null;
      clearDropHighlight();
    });
    row.addEventListener('dragover', (e) => {
      if (!dragNode || !canDropOn(node)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      clearDropHighlight();
      row.classList.add('drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', (e) => {
      if (!dragNode || !canDropOn(node)) return;
      e.preventDefault();
      e.stopPropagation();
      clearDropHighlight();
      moveNode(dragNode, dropTargetDir(node));
      dragNode = null;
    });
  }

  /**
   * Cheap local rejections only — they exist to avoid drawing a drop highlight
   * on something that is obviously wrong, not to police the move.
   */
  function canDropOn(target) {
    if (!dragNode || !target) return false;
    if (target.path === dragNode.path) return false;
    const dir = dropTargetDir(target);
    if (dir === parentDir(dragNode.path, false)) return false;
    if (dragNode.type === 'dir' && (dir === dragNode.path || dir.startsWith(dragNode.path + '/'))) {
      return false;
    }
    return true;
  }

  function clearDropHighlight() {
    $$('.tree-item.drop-target', el.fileTree).forEach((n) => n.classList.remove('drop-target'));
  }

  /** Drop onto empty space in the tree = move to the workspace root */
  function setupTreeRootDrop() {
    const scroll = $('#tree-scroll');
    if (!scroll) return;
    scroll.addEventListener('dragover', (e) => {
      if (!dragNode || e.target.closest('.tree-item')) return;
      if (!parentDir(dragNode.path, false)) return; // already at the root
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      scroll.classList.add('drop-root');
    });
    scroll.addEventListener('dragleave', () => scroll.classList.remove('drop-root'));
    scroll.addEventListener('drop', (e) => {
      scroll.classList.remove('drop-root');
      if (!dragNode || e.target.closest('.tree-item')) return;
      e.preventDefault();
      moveNode(dragNode, '');
      dragNode = null;
    });
  }

  async function moveNode(node, toDir) {
    if (!node || toDir == null) return;
    state.suppressFs = true;
    try {
      // Same ordering as renameNode: flush first, because rendered <img> srcs are
      // absolute /api/raw URLs that get relativised against the document's
      // directory — after the move that directory is a different one.
      flushAllPanes();
      const res = await api('/api/move', {
        method: 'POST',
        body: JSON.stringify({ path: node.path, toDir }),
      });
      if (res.moved === false) return;
      await remapPaths(node.path, res.path);
      if (toDir) state.expanded.add(toDir);
      for (const pane of state.panes) {
        if (!pane.activePath) continue;
        const doc = state.docs.get(pane.activePath);
        if (doc) initVditor(pane, doc.content);
      }
      await refreshTree();
      renderAllTabs();
      updateStatus();
    } catch (e) {
      showToast(`移动失败：${e.message}`, 'error', 5000);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
    }
  }

  function toggleExpand(path) {
    if (state.expanded.has(path)) state.expanded.delete(path);
    else state.expanded.add(path);
    renderTree();
  }

  function expandParents(filePath) {
    const parts = filePath.split('/');
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      state.expanded.add(cur);
    }
  }

  // ───────── Documents & panes ─────────
  function ensurePanesVisible() {
    const hasTabs = state.panes.some((p) => p.tabs.length);
    el.welcome.hidden = hasTabs;
    el.panes.hidden = !hasTabs;
  }

  function applyChromeVisibility() {
    el.sidebar?.classList.toggle('collapsed', state.sidebarCollapsed);
    $('#btn-expand-sidebar')?.toggleAttribute('hidden', !state.sidebarCollapsed);
    // full-bleed content when file tree hidden — no curved join
    $('#editor-area')?.classList.toggle('full-bleed', state.sidebarCollapsed);
    applyOutlineVisibility();
    scheduleAllPaneEnhancements();
  }

  function isOutlineOpen() {
    return state.outlinePinned || state.outlineHover;
  }

  function applyOutlineVisibility() {
    const open = isOutlineOpen();
    el.outlinePanel?.classList.toggle('is-open', open);
    el.outlinePanel?.classList.toggle('is-pinned', state.outlinePinned);
    el.outlineHotEdge?.classList.toggle('disabled', state.outlinePinned);
    if (el.outlinePin) {
      el.outlinePin.textContent = state.outlinePinned ? '«' : '📌';
      el.outlinePin.title = state.outlinePinned ? '取消固定并隐藏' : '固定打开大纲';
    }
    if (open) updateOutline();
  }

  function setOutlineHover(on) {
    if (state.outlinePinned) {
      state.outlineHover = false;
      applyOutlineVisibility();
      return;
    }
    state.outlineHover = on;
    applyOutlineVisibility();
  }

  function pinOutline() {
    if (state.outlinePinned) {
      state.outlinePinned = false;
      state.outlineHover = false;
    } else {
      state.outlinePinned = true;
      state.outlineHover = false;
    }
    store.setItem('md-outline-pin', state.outlinePinned ? '1' : '0');
    applyOutlineVisibility();
  }

  function setupOutlineHover() {
    const edge = el.outlineHotEdge;
    const panel = el.outlinePanel;
    if (!edge || !panel) return;

    const clearLeave = () => {
      if (state.outlineLeaveTimer) {
        clearTimeout(state.outlineLeaveTimer);
        state.outlineLeaveTimer = null;
      }
    };

    const scheduleHide = () => {
      if (state.outlinePinned) return;
      clearLeave();
      state.outlineLeaveTimer = setTimeout(() => setOutlineHover(false), 220);
    };

    edge.addEventListener('mouseenter', () => {
      clearLeave();
      setOutlineHover(true);
    });
    edge.addEventListener('mouseleave', scheduleHide);

    panel.addEventListener('mouseenter', () => {
      clearLeave();
      setOutlineHover(true);
    });
    panel.addEventListener('mouseleave', scheduleHide);

    el.outlinePin?.addEventListener('click', (e) => {
      e.stopPropagation();
      pinOutline();
    });
  }

  function createPane(atIndex = -1) {
    if (state.panes.length >= 3) {
      showToast('最多支持 3 个分栏', 'warn');
      return null;
    }
    const id = `pane-${++paneSeq}`;
    const pane = {
      id,
      tabs: [], // paths
      activePath: null,
      vditor: null,
      root: null,
      host: null,
    };
    if (atIndex >= 0 && atIndex < state.panes.length) {
      state.panes.splice(atIndex, 0, pane);
    } else {
      state.panes.push(pane);
    }
    state.activePaneId = id;
    mountPanesDOM();
    ensurePanesVisible();
    updateStatus();
    return pane;
  }

  /** Move a tab into another pane; optional create split on left/right of target */
  function moveTabToSplit(path, fromPaneId, side) {
    const from = getPane(fromPaneId);
    if (!from || !from.tabs.includes(path)) return;

    if (state.panes.length >= 3) {
      const edge = side === 'left' ? state.panes[0] : state.panes[state.panes.length - 1];
      if (edge.id === fromPaneId) return;
      relocateTab(path, fromPaneId, edge.id);
      return;
    }

    flushPane(from);
    // snapshot before mutations
    const fromIdx = state.panes.findIndex((p) => p.id === fromPaneId);
    from.tabs = from.tabs.filter((t) => t !== path);
    if (from.activePath === path) {
      from.activePath = from.tabs[from.tabs.length - 1] || null;
    }

    const insertAt = side === 'left' ? fromIdx : fromIdx + 1;
    const destId = `pane-${++paneSeq}`;
    const dest = {
      id: destId,
      tabs: [path],
      activePath: path,
      vditor: null,
      root: null,
      host: null,
    };
    state.panes.splice(Math.max(0, Math.min(insertAt, state.panes.length)), 0, dest);

    // drop empty source
    if (!from.tabs.length) {
      const i = state.panes.findIndex((p) => p.id === fromPaneId);
      if (i >= 0) {
        const gone = state.panes[i];
        releasePaneOwnership(gone.id);
        destroyPaneEditor(gone);
        state.panes.splice(i, 1);
      }
    }

    state.activePaneId = destId;
    mountPanesDOM();
    ensurePanesVisible();
    updateOutline();
    updateStatus();
    refreshTreeMarkers();
  }

  function relocateTab(path, fromPaneId, toPaneId) {
    if (fromPaneId === toPaneId) return;
    const from = getPane(fromPaneId);
    const to = getPane(toPaneId);
    if (!from || !to) return;
    flushPane(from);
    flushPane(to);
    from.tabs = from.tabs.filter((t) => t !== path);
    if (from.activePath === path) from.activePath = from.tabs[from.tabs.length - 1] || null;
    if (!to.tabs.includes(path)) to.tabs.push(path);
    to.activePath = path;
    if (!from.tabs.length && state.panes.length > 1) {
      closePane(from.id);
    } else {
      mountPanesDOM();
    }
    ensurePanesVisible();
    const live = getPane(toPaneId) || getActivePane();
    if (live) {
      setActivePane(live.id);
      const doc = state.docs.get(path);
      if (doc && live.activePath === path) initVditor(live, doc.content);
    }
    updateOutline();
    updateStatus();
    refreshTreeMarkers();
  }

  let dragTabPayload = null;

  function ensureSplitOverlay() {
    if (!el.panes) return null;
    let overlay = el.panes.querySelector('.split-drop-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'split-drop-overlay';
      overlay.innerHTML =
        '<div class="split-zone left" data-side="left" data-hint="在左侧打开"></div>' +
        '<div class="split-zone right" data-side="right" data-hint="在右侧打开"></div>';
      el.panes.appendChild(overlay);
      overlay.querySelectorAll('.split-zone').forEach((zone) => {
        zone.addEventListener('dragenter', (e) => {
          e.preventDefault();
          zone.classList.add('hot');
        });
        zone.addEventListener('dragover', (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          zone.classList.add('hot');
        });
        zone.addEventListener('dragleave', () => zone.classList.remove('hot'));
        zone.addEventListener('drop', (e) => {
          e.preventDefault();
          e.stopPropagation();
          zone.classList.remove('hot');
          hideSplitOverlay();
          const side = zone.dataset.side;
          let payload = dragTabPayload;
          try {
            const raw =
              e.dataTransfer.getData('application/x-md-tab') ||
              e.dataTransfer.getData('text/plain');
            if (raw) payload = JSON.parse(raw);
          } catch {
            /* use dragTabPayload */
          }
          if (!payload?.path || !payload?.fromPaneId) return;
          moveTabToSplit(payload.path, payload.fromPaneId, side);
          dragTabPayload = null;
        });
      });
    }
    return overlay;
  }

  function showSplitOverlay() {
    const overlay = ensureSplitOverlay();
    if (overlay) overlay.classList.add('active');
  }

  function hideSplitOverlay() {
    const overlay = el.panes?.querySelector('.split-drop-overlay');
    if (overlay) {
      overlay.classList.remove('active');
      overlay.querySelectorAll('.split-zone').forEach((z) => z.classList.remove('hot'));
    }
  }

  function closePane(paneId) {
    if (state.panes.length <= 1) return;
    const idx = state.panes.findIndex((p) => p.id === paneId);
    if (idx < 0) return;
    const pane = state.panes[idx];
    // flush
    flushPane(pane);
    releasePaneOwnership(pane.id);
    destroyPaneEditor(pane);
    state.panes.splice(idx, 1);
    if (state.activePaneId === paneId) {
      state.activePaneId = state.panes[Math.max(0, idx - 1)].id;
    }
    // mountPanesDOM already rebuilds an editor for every surviving pane. The
    // extra loadIntoVditor() call that used to sit here named a function that
    // does not exist, so closing a split threw a ReferenceError and skipped
    // everything below — stale outline, status bar and file tree.
    mountPanesDOM();
    ensurePanesVisible();
    updateOutline();
    updateStatus();
    refreshTreeMarkers();
  }

  function splitRight() {
    const src = getActivePane();
    const pane = createPane();
    if (!pane) return;
    if (src && src.activePath) {
      // open same file in new pane (shared buffer)
      if (!pane.tabs.includes(src.activePath)) pane.tabs.push(src.activePath);
      pane.activePath = src.activePath;
      renderPaneTabs(pane);
      const doc = state.docs.get(src.activePath);
      initVditor(pane, doc ? doc.content : '');
    } else {
      showPaneEmpty(pane);
    }
    setActivePane(pane.id);
  }

  function setActivePane(paneId) {
    state.activePaneId = paneId;
    $$('.pane', el.panes).forEach((node) => {
      node.classList.toggle('active', node.dataset.paneId === paneId);
    });
    syncPaneToDoc(getPane(paneId));
    updateOutline();
    updateStatus();
    refreshTreeMarkers();
    // The find panel targets the active document. Re-scan when that changed
    // (not on every click into a pane — getValue() is a full serialization),
    // and never scroll: switching tabs must not yank the view to a match.
    const live = getPane(paneId);
    if (docFind.open && (docFind.paneId !== paneId || docFind.path !== (live && live.activePath))) {
      refreshFind({ index: 0 });
    }
  }

  function mountPanesDOM() {
    el.panes.innerHTML = '';
    state.panes.forEach((pane, i) => {
      if (i > 0) {
        const resizer = document.createElement('div');
        resizer.className = 'pane-resizer';
        setupPaneResizer(resizer, i);
        el.panes.appendChild(resizer);
      }
      const root = document.createElement('div');
      root.className = 'pane' + (pane.id === state.activePaneId ? ' active' : '');
      root.dataset.paneId = pane.id;
      root.addEventListener('mousedown', () => setActivePane(pane.id));

      const tabs = document.createElement('div');
      tabs.className = 'pane-tabs';
      tabs.dataset.role = 'tabs';

      const toolbar = document.createElement('div');
      toolbar.className = 'pane-toolbar';
      if (state.panes.length > 1) {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'icon-btn sm';
        closeBtn.title = '关闭此栏';
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          closePane(pane.id);
        });
        toolbar.appendChild(closeBtn);
      }

      const host = document.createElement('div');
      host.className = 'vditor-host';
      host.id = `vditor-${pane.id}`;
      // Reading position is part of the session; the host is the scroller for
      // vditor (plain files scroll inside their own textarea — see below).
      host.addEventListener('scroll', () => onPaneScroll(pane), { passive: true });

      root.appendChild(tabs);
      root.appendChild(toolbar);
      root.appendChild(host);
      el.panes.appendChild(root);

      pane.root = root;
      pane.host = host;
      pane.tabsEl = tabs;

      // restore vditor if had content
      if (pane.activePath && state.docs.has(pane.activePath)) {
        renderPaneTabs(pane);
        initVditor(pane, state.docs.get(pane.activePath).content);
      } else if (pane.tabs.length) {
        renderPaneTabs(pane);
        showPaneEmpty(pane);
      } else {
        showPaneEmpty(pane);
      }
    });
    if (el.statusPanes) el.statusPanes.textContent = `${state.panes.length} 栏`;
  }

  function setupPaneResizer(resizer, rightIndex) {
    let dragging = false;
    resizer.addEventListener('mousedown', (e) => {
      dragging = true;
      resizer.classList.add('dragging');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const panes = $$('.pane', el.panes);
      const left = panes[rightIndex - 1];
      const right = panes[rightIndex];
      if (!left || !right) return;
      const leftRect = left.getBoundingClientRect();
      const total = leftRect.width + right.getBoundingClientRect().width;
      let newLeft = e.clientX - leftRect.left;
      newLeft = Math.max(160, Math.min(total - 160, newLeft));
      const newRight = total - newLeft;
      left.style.flex = `0 0 ${newLeft}px`;
      right.style.flex = `0 0 ${newRight}px`;
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove('dragging');
      scheduleAllPaneEnhancements();
    });
  }

  function showPaneEmpty(pane) {
    destroyPaneEditor(pane);
    if (pane.host) {
      pane.host.innerHTML = '<div class="pane-empty">从资源管理器打开文件，或 Ctrl+N 新建</div>';
    }
  }

  function renderPaneTabs(pane) {
    if (!pane.tabsEl) return;
    pane.tabsEl.innerHTML = '';
    for (const path of pane.tabs) {
      const doc = state.docs.get(path);
      if (!doc) continue;
      const t = document.createElement('div');
      t.className =
        'tab' + (path === pane.activePath ? ' active' : '') + (isDirty(doc) ? ' dirty' : '');
      t.title = path + '（拖到内容区左右边缘可分栏）';
      t.draggable = true;
      t.dataset.path = path;
      t.dataset.paneId = pane.id;

      const name = document.createElement('span');
      name.className = 'tab-name';
      name.textContent = doc.name;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'tab-close';
      close.textContent = '×';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(pane, path);
      });
      t.appendChild(name);
      t.appendChild(close);
      t.addEventListener('click', () => activateTab(pane, path));
      // Middle-click closes, like every other tabbed editor. mousedown has to
      // be swallowed too or Chromium starts its autoscroll cursor instead.
      t.addEventListener('mousedown', (e) => {
        if (e.button === 1) e.preventDefault();
      });
      t.addEventListener('auxclick', (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        closeTab(pane, path);
      });

      t.addEventListener('dragstart', (e) => {
        dragTabPayload = { path, fromPaneId: pane.id };
        const payload = JSON.stringify(dragTabPayload);
        e.dataTransfer.setData('application/x-md-tab', payload);
        e.dataTransfer.setData('text/plain', payload);
        e.dataTransfer.effectAllowed = 'move';
        t.classList.add('dragging');
        requestAnimationFrame(() => showSplitOverlay());
      });
      t.addEventListener('dragend', () => {
        t.classList.remove('dragging');
        hideSplitOverlay();
        dragTabPayload = null;
      });

      pane.tabsEl.appendChild(t);
    }

    // Drop onto this pane's tab bar → move tab into this pane (once per bar)
    if (!pane.tabsEl.dataset.dropBound) {
      pane.tabsEl.dataset.dropBound = '1';
      pane.tabsEl.addEventListener('dragover', (e) => {
        if (!dragTabPayload) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      });
      pane.tabsEl.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideSplitOverlay();
        let payload = dragTabPayload;
        try {
          const raw =
            e.dataTransfer.getData('application/x-md-tab') || e.dataTransfer.getData('text/plain');
          if (raw) payload = JSON.parse(raw);
        } catch {
          /* ignore */
        }
        if (!payload?.path || !payload?.fromPaneId) return;
        if (payload.fromPaneId === pane.id) return;
        relocateTab(payload.path, payload.fromPaneId, pane.id);
        dragTabPayload = null;
      });
    }
  }

  function renderAllTabs() {
    for (const pane of state.panes) renderPaneTabs(pane);
  }

  /*
   * DOM → markdown serialization is O(document) (lute walks the whole
   * contenteditable), so it must not run per keystroke: on a tens-of-thousands-
   * character document that was the freeze. Instead every input only marks the
   * buffer stale and schedules one shared flush; a burst of typing costs a
   * single serialization at the end, and consumers that need fresh bytes
   * (draft write, autosave, save, quit) call flushDoc() first — the same
   * "defer + coalesce" pattern SiYuan's Protyle uses for its transactions.
   */
  const FLUSH_IDLE_MS = 240;
  const FLUSH_MAX_WAIT_MS = 800;

  /** Serialize one pane's editor into its doc buffer. Returns the md or null. */
  function flushPane(pane) {
    if (!pane.activePath) return null;
    const doc = state.docs.get(pane.activePath);
    if (!doc) return null;
    // Another pane holds the authoritative view of this doc — flushing this
    // one would roll its edits back (bulk flush loops iterate every pane).
    if (doc.editedInPaneId && doc.editedInPaneId !== pane.id) return doc.content;
    const md = markdownFromPane(pane);
    if (typeof md === 'string') {
      doc.content = md;
      doc.inputDirty = false;
    }
    return md;
  }

  function flushAllPanes() {
    for (const pane of state.panes) flushPane(pane);
  }

  /** Serialize a doc's owning editor now; used by anything reading the buffer */
  function flushDoc(doc) {
    if (!doc || !doc.inputDirty) return;
    const owner =
      state.panes.find((p) => p.id === doc.editedInPaneId && p.activePath === doc.path) ||
      state.panes.find((p) => p.activePath === doc.path);
    if (!owner) {
      doc.inputDirty = false;
      return;
    }
    flushPane(owner);
  }

  /**
   * The single serialization point behind typing. Runs markdownFromPane once
   * per quiet gap (or FLUSH_MAX_WAIT_MS into continuous typing), then feeds the
   * result to everything downstream — outline parsing included — so no consumer
   * ever serializes the editor a second time.
   */
  function schedulePaneFlush(pane) {
    if (!pane || !pane.activePath) return;
    clearTimeout(pane.flushTimer);
    const doc = state.docs.get(pane.activePath);
    if (!doc.deadlineAt) doc.deadlineAt = Date.now() + FLUSH_MAX_WAIT_MS;
    const wait = Math.max(0, Math.min(FLUSH_IDLE_MS, doc.deadlineAt - Date.now()));
    pane.flushTimer = setTimeout(() => {
      const d = state.docs.get(pane.activePath);
      if (!d || d !== doc) return;
      d.deadlineAt = 0;
      flushPane(pane);
      updateOutlineFromDoc(d);
      updateWordCount(d);
    }, wait);
  }

  /**
   * Load a document into the shared buffer, once per path, including the
   * crash-draft prompt. Split out of openFile so session restore goes through
   * exactly the same door: a restored tab must still offer its draft.
   */
  async function ensureDoc(relPath) {
    const existing = state.docs.get(relPath);
    if (existing) return existing;
    const mediaKind = mediaKindForPath(relPath);
    if (mediaKind) {
      const meta = await api(`/api/file/meta?path=${encodeURIComponent(relPath)}`);
      const mediaDoc = {
        path: meta.path,
        name: meta.name,
        content: '',
        savedContent: '',
        mtime: meta.mtime,
        size: meta.size,
        mediaKind,
      };
      state.docs.set(relPath, mediaDoc);
      return mediaDoc;
    }
    const file = await api(`/api/file?path=${encodeURIComponent(relPath)}`);
    const doc = {
      path: file.path,
      name: file.name,
      content: file.content,
      savedContent: file.content,
      mtime: file.mtime,
      // 'utf8' | 'gbk' — see decodeText in server/index.js
      encoding: file.encoding || 'utf8',
      bom: !!file.bom,
    };
    state.docs.set(relPath, doc);
    if (doc.encoding !== 'utf8') {
      showToast(
        `「${doc.name}」是 ${doc.encoding.toUpperCase()} 编码，已按该编码读取；` +
          '保存时会转成 UTF-8（届时会再确认一次）',
        'warn',
        7000
      );
    }
    // Crash draft: mount the document first, then offer recovery. Blocking the
    // open on the prompt left the editor blank — and with a native confirm()
    // it froze the whole renderer while the answer was pending.
    readDraft(relPath)
      .then((draft) => {
        if (!draft || typeof draft.content !== 'string') return;
        if (draft.content === doc.savedContent) {
          // Nothing left to recover — the file caught up with the draft.
          clearDraft(relPath);
          return;
        }
        if (state.docs.get(relPath) !== doc) return;
        return offerDraftRestore(doc, draft);
      })
      .catch(() => {});
    return doc;
  }

  async function openFile(relPath, { paneId, side } = {}) {
    let pane = paneId ? getPane(paneId) : getActivePane();
    if (side) {
      if (state.panes.length < 3) {
        pane = createPane() || pane;
      } else {
        pane = state.panes[state.panes.length - 1];
      }
    }
    if (!pane) {
      pane = createPane();
    }
    if (!pane) return;

    // ensureDoc also schedules the (non-blocking) crash-draft prompt
    const doc = await ensureDoc(relPath);
    // Whatever this pane was showing is about to be replaced — keep its place
    rememberScroll(pane);
    rememberCaret(pane);
    if (!pane.tabs.includes(relPath)) pane.tabs.push(relPath);
    pane.activePath = relPath;
    expandParents(relPath);
    setActivePane(pane.id);
    ensurePanesVisible();
    renderPaneTabs(pane);
    renderTree();
    initVditor(pane, doc.content);
    updateStatus();
    el.btnSave.disabled = !isDirty(doc);
  }

  function activateTab(pane, path) {
    flushPane(pane);
    // Record where this tab was before it goes off screen
    rememberScroll(pane);
    rememberCaret(pane);
    pane.activePath = path;
    setActivePane(pane.id);
    const doc = state.docs.get(path);
    renderPaneTabs(pane);
    if (doc) initVditor(pane, doc.content);
    updateStatus();
    refreshTreeMarkers();
  }

  async function closeTab(pane, path) {
    const doc = state.docs.get(path);
    if (doc && isDirty(doc)) {
      // only ask if no other pane has it open
      const others = state.panes.some((p) => p.id !== pane.id && p.tabs.includes(path));
      if (!others) {
        const ok = await askConfirm({
          title: '有未保存的更改',
          lead: `「${doc.name}」有未保存的更改，关闭标签会丢弃它们。`,
          detail: '本地崩溃草稿也会一并清除。',
          confirmLabel: '丢弃并关闭',
          cancelLabel: '继续编辑',
          danger: true,
        });
        if (!ok) return;
        // The prompt is async: the tab may be gone by now, or already saved
        if (!pane.tabs.includes(path)) return;
      }
    }
    flushPane(pane);
    pane.tabs = pane.tabs.filter((p) => p !== path);
    // if no pane references this doc, drop buffer (unless dirty and user cancelled already handled)
    const stillOpen = state.panes.some((p) => p.tabs.includes(path));
    if (!stillOpen) {
      const closed = state.docs.get(path);
      if (closed) {
        clearTimeout(closed.draftTimer);
        clearTimeout(closed.autosaveTimer);
        clearTimeout(closed.wordsTimer);
      }
      state.docs.delete(path);
      // user consciously closed (and confirmed discarding if dirty) — draft must not resurrect
      clearDraft(path);
      // Reopening is a fresh decision: don't carry over a past "仍然保存".
      state.guardAccepted.delete(path);
    }

    if (pane.activePath === path) {
      pane.activePath = pane.tabs[pane.tabs.length - 1] || null;
      if (pane.activePath) {
        const next = state.docs.get(pane.activePath);
        renderPaneTabs(pane);
        initVditor(pane, next ? next.content : '');
      } else {
        renderPaneTabs(pane);
        showPaneEmpty(pane);
      }
    } else {
      renderPaneTabs(pane);
    }

    // close empty extra panes
    if (!pane.tabs.length && state.panes.length > 1) {
      closePane(pane.id);
      return;
    }

    ensurePanesVisible();
    updateOutline();
    updateStatus();
    refreshTreeMarkers();
  }

  // ───────── Session (tabs / splits / scroll across restarts) ─────────
  const SESSION_KEY = 'md-session';
  const SESSION_MAX_TABS = 40;
  // Same ceiling createPane enforces — a hand-edited snapshot must not exceed it
  const MAX_PANES = 3;

  let sessionTimer = null;
  let lastSessionJson = '';
  // Nothing may be written before the restore attempt finishes, otherwise the
  // empty startup state would overwrite the snapshot we are about to read.
  let sessionRestoring = true;

  /** Pane shape as created by createPane — kept in one place for restore */
  function makePane(tabs, activePath) {
    return {
      id: `pane-${++paneSeq}`,
      tabs,
      activePath,
      vditor: null,
      root: null,
      host: null,
    };
  }

  /** The element that actually scrolls: the textarea for plain files, else the host */
  function paneScrollEl(pane) {
    if (!pane) return null;
    return pane.plainEl || pane.host || null;
  }

  function rememberScroll(pane) {
    if (!pane || !pane.activePath) return;
    // Tearing an editor down empties its scroller, which fires scroll(0).
    // Recording that would erase the very offset we are about to restore.
    if (pane.restoringView) return;
    const target = paneScrollEl(pane);
    if (!target) return;
    state.scroll.set(pane.activePath, Math.round(target.scrollTop));
  }

  // ── Caret memory: an editor rebuild must not send the reader back to line 1 ──
  /** Offset of (node, offset) inside a pane text map, or null when unmapped */
  function textOffsetOf(map, node, offset) {
    for (const n of map.nodes) {
      if (n.node !== node) continue;
      return n.start + Math.min(Math.max(offset, 0), n.node.nodeValue.length);
    }
    return null;
  }

  /** Collapsed Range at a text offset, tolerating the end-of-document edge */
  function caretRange(map, at) {
    if (!map.nodes.length) return null;
    if (at >= map.text.length) {
      const last = map.nodes[map.nodes.length - 1];
      const range = document.createRange();
      try {
        range.setStart(last.node, last.node.nodeValue.length);
      } catch {
        return null;
      }
      range.collapse(true);
      return range;
    }
    const range = rangeFromTextMap(map, at, at + 1);
    if (!range) return null;
    range.collapse(true);
    return range;
  }

  /**
   * Where the caret is, as an offset into the editor's rendered text. Markdown
   * offsets would be more precise but do not survive rendering; the rendered
   * offset is stable across the rebuild this is used for, which is what matters.
   */
  function captureCaret(pane) {
    if (!pane) return null;
    const focused = !!(pane.host && pane.host.contains(document.activeElement));
    if (pane.plainEl) {
      return {
        plain: true,
        focused,
        start: pane.plainEl.selectionStart,
        end: pane.plainEl.selectionEnd,
      };
    }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const map = paneTextMap(pane);
    if (!map || !map.root.contains(sel.focusNode)) return null;
    const at = textOffsetOf(map, sel.focusNode, sel.focusOffset);
    return at == null ? null : { offset: at, focused };
  }

  function rememberCaret(pane) {
    if (!pane || !pane.activePath) return;
    const snap = captureCaret(pane);
    if (snap) state.caret.set(pane.activePath, snap);
  }

  function applyPendingCaret(pane) {
    const snap = pane && pane.pendingCaret;
    if (!snap) return;
    pane.pendingCaret = null;
    if (snap.plain) {
      if (!pane.plainEl) return;
      if (snap.focused) pane.plainEl.focus();
      try {
        pane.plainEl.setSelectionRange(snap.start, snap.end);
      } catch {
        /* value shorter than the remembered offsets */
      }
      return;
    }
    const map = paneTextMap(pane);
    if (!map) return;
    const range = caretRange(map, Math.min(snap.offset, map.text.length));
    if (!range) return;
    // Focus before selecting: a selection set inside an unfocused
    // contenteditable is thrown away the moment Chromium does focus it.
    if (snap.focused) {
      const editable = map.root.matches('[contenteditable="true"]')
        ? map.root
        : map.root.querySelector('[contenteditable="true"]');
      if (editable && typeof editable.focus === 'function') editable.focus();
    }
    const sel = window.getSelection();
    if (!sel) return;
    try {
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      /* the editor may have moved on already */
    }
  }

  function onPaneScroll(pane) {
    rememberScroll(pane);
    scheduleSessionSave();
    if (pane && pane.id === state.activePaneId) scheduleOutlineSync();
  }

  function scheduleSessionSave() {
    if (sessionRestoring || !state.sessionRestore) return;
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(saveSessionNow, 1200);
  }

  /**
   * Persist the layout. Called on a debounce from updateStatus (every tab /
   * pane / activation change funnels through it) and once more on the quit
   * path. The snapshot is diffed against the last one, so typing — which also
   * calls updateStatus — never causes a write.
   */
  function saveSessionNow() {
    clearTimeout(sessionTimer);
    if (sessionRestoring || !state.sessionRestore || !state.workspace) return;
    for (const pane of state.panes) rememberScroll(pane);
    const live = state.panes.filter((p) => p.tabs.length);
    const activeIdx = live.findIndex((p) => p.id === state.activePaneId);
    const scroll = {};
    const snap = {
      v: 1,
      workspace: state.workspace,
      activePane: activeIdx < 0 ? 0 : activeIdx,
      panes: live.map((p) => {
        const tabs = p.tabs.slice(0, SESSION_MAX_TABS);
        for (const t of tabs) {
          const top = state.scroll.get(t);
          // Only offsets of tabs that survive into the snapshot — otherwise the
          // map grows with every file ever opened.
          if (top) scroll[t] = top;
        }
        return { tabs, active: tabs.includes(p.activePath) ? p.activePath : null };
      }),
      scroll,
    };
    const json = JSON.stringify(snap);
    if (json === lastSessionJson) return;
    lastSessionJson = json;
    store.setItem(SESSION_KEY, json);
  }

  function readSessionSnapshot() {
    try {
      const raw = store.getItem(SESSION_KEY);
      const snap = raw ? JSON.parse(raw) : null;
      return snap && typeof snap === 'object' && Array.isArray(snap.panes) ? snap : null;
    } catch {
      return null;
    }
  }

  /**
   * Rebuild last session's tabs and splits. Runs after openWorkspace because
   * every stored path is workspace-relative. Anything that cannot be loaded
   * (deleted, renamed, unreadable) is dropped silently — startup must never
   * stall or alert over a stale snapshot.
   */
  async function restoreSession() {
    if (!state.sessionRestore || !state.workspace) return;
    const snap = readSessionSnapshot();
    // A snapshot belongs to one workspace; opening another folder starts fresh.
    if (!snap || snap.workspace !== state.workspace) return;

    const loaded = [];
    const restored = [];
    for (const spec of snap.panes.slice(0, MAX_PANES)) {
      const wanted = Array.isArray(spec && spec.tabs) ? spec.tabs : [];
      const tabs = [];
      for (const p of wanted.slice(0, SESSION_MAX_TABS)) {
        if (typeof p !== 'string' || !p || tabs.includes(p)) continue;
        try {
          await ensureDoc(p);
        } catch {
          continue; // gone from disk — just leave it out
        }
        loaded.push(p);
        tabs.push(p);
      }
      if (!tabs.length) continue;
      const active = tabs.includes(spec.active) ? spec.active : tabs[tabs.length - 1];
      restored.push(makePane(tabs, active));
    }
    if (!restored.length) return;
    // Loading is async (and may sit on a draft prompt): if the user opened
    // something in the meantime, their action wins over the old session.
    if (state.panes.some((p) => p.tabs.length)) return;

    const referenced = new Set(restored.flatMap((p) => p.tabs));
    for (const p of loaded) {
      if (!referenced.has(p)) state.docs.delete(p);
    }

    for (const pane of state.panes) destroyPaneEditor(pane);
    state.panes = restored;
    state.activePaneId = (restored[Number(snap.activePane)] || restored[0]).id;

    const stored = snap.scroll && typeof snap.scroll === 'object' ? snap.scroll : {};
    for (const [p, top] of Object.entries(stored)) {
      const n = Number(top);
      if (referenced.has(p) && Number.isFinite(n) && n > 0) state.scroll.set(p, n);
    }
    // Applied by the editors themselves — the content is not laid out yet.
    for (const pane of restored) {
      const top = state.scroll.get(pane.activePath);
      if (top) pane.pendingScroll = top;
      expandParents(pane.activePath);
    }

    mountPanesDOM();
    ensurePanesVisible();
    renderTree();
    updateOutline();
    updateStatus();
  }

  /**
   * Put a restored pane back where it was. The offset only becomes reachable
   * once images / highlighting have settled, so re-apply for a short while —
   * and give up the moment the reader scrolls somewhere themselves.
   */
  function applyPendingScroll(pane) {
    const top = pane && pane.pendingScroll;
    if (!top) {
      if (pane) pane.restoringView = false;
      return;
    }
    pane.pendingScroll = null;
    let tries = 0;
    let lastSet = null;
    const done = () => {
      pane.restoringView = false;
    };
    const tick = () => {
      const target = paneScrollEl(pane);
      if (!target) return done();
      if (lastSet !== null && target.scrollTop !== lastSet) return done();
      target.scrollTop = top;
      lastSet = target.scrollTop;
      if (Math.abs(lastSet - top) > 2 && ++tries < 10) setTimeout(tick, 60);
      else done();
    };
    tick();
  }

  // ───────── Vditor ─────────
  function resolveDocAssetPath(docPath, src) {
    let rel = String(src || '')
      .trim()
      .replace(/^<|>$/g, '')
      .replace(/^["']|["']$/g, '');
    if (!rel || /^(https?:|data:|\/api\/|blob:)/i.test(rel)) return null;
    // Markdown link destinations are URL-encoded by convention ("a%20b.png").
    // The filesystem wants the decoded name, so undo it before resolving.
    if (rel.includes('%')) {
      try {
        rel = decodeURIComponent(rel);
      } catch {
        /* malformed escape — use as-is */
      }
    }
    if (rel.startsWith('./')) rel = rel.slice(2);
    const docDir =
      docPath && docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : '';
    const joined = docDir ? `${docDir}/${rel}` : rel;
    const parts = [];
    for (const seg of joined.replace(/\\/g, '/').split('/')) {
      if (seg === '..') parts.pop();
      else if (seg && seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  }

  function fixRenderedImages(pane) {
    if (!pane?.host || !pane.activePath) return;
    pane.host.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      const abs = resolveDocAssetPath(pane.activePath, src);
      if (abs) img.src = rawUrl(abs);
    });
  }

  function destroyPaneEditor(pane) {
    if (pane.blockObserver) {
      pane.blockObserver.disconnect();
      pane.blockObserver = null;
    }
    if (pane.widthObserver) {
      pane.widthObserver.disconnect();
      pane.widthObserver = null;
    }
    clearTimeout(pane.flushTimer);
    pane.flushTimer = null;
    clearTimeout(pane.uiTimer);
    pane.uiTimer = null;
    // The selection bar points at DOM that is about to disappear
    if (formatBar.pane === pane) hideFormatBar();
    if (pane.vditor) {
      try {
        pane.vditor.destroy();
      } catch {
        /* ignore */
      }
      pane.vditor = null;
    }
    pane.plainEl = null;
    pane.mediaEl = null;
  }

  /** Images and common audio/video formats are streamed, never decoded as text. */
  function initMediaViewer(pane, doc) {
    if (!pane?.host || !doc?.mediaKind) return;
    destroyPaneEditor(pane);
    pane.host.innerHTML = '';

    const viewer = document.createElement('div');
    viewer.className = `media-viewer media-${doc.mediaKind}`;
    const source = `${rawUrl(doc.path)}&v=${encodeURIComponent(doc.mtime || Date.now())}`;
    let media;
    if (doc.mediaKind === 'image') {
      media = document.createElement('img');
      media.alt = doc.name;
      media.addEventListener('dblclick', () => viewer.classList.toggle('actual-size'));
    } else if (doc.mediaKind === 'video') {
      media = document.createElement('video');
      media.controls = true;
      media.preload = 'metadata';
    } else {
      media = document.createElement('audio');
      media.controls = true;
      media.preload = 'metadata';
    }
    media.src = source;
    media.addEventListener('error', () => {
      const note = viewer.querySelector('.media-error');
      if (note) note.hidden = false;
    });
    viewer.appendChild(media);

    const caption = document.createElement('div');
    caption.className = 'media-caption';
    caption.textContent = `${doc.name} · ${formatBytes(doc.size)}`;
    viewer.appendChild(caption);
    const error = document.createElement('div');
    error.className = 'media-error';
    error.hidden = true;
    error.textContent =
      doc.mediaKind === 'video'
        ? '当前系统的 Chromium 解码器不支持这个视频编码；AVI 等容器是否可播放取决于系统编解码器。'
        : '无法预览这个文件，文件可能已损坏或编码不受支持。';
    viewer.appendChild(error);
    pane.host.appendChild(viewer);
    pane.mediaEl = media;
    updateOutline();
  }

  /** Non-markdown files: plain textarea. Vditor WYSIWYG would re-serialize
   *  (and thus corrupt) source files through markdown normalization. */
  function initPlainEditor(pane, content) {
    const ta = document.createElement('textarea');
    ta.className = 'plain-editor';
    ta.spellcheck = false;
    ta.value = content || '';
    ta.addEventListener('input', () => {
      if (!pane.activePath) return;
      const doc = state.docs.get(pane.activePath);
      if (!doc) return;
      // textarea .value is a plain string read — no serialization, safe per key
      doc.content = ta.value;
      doc.inputDirty = false;
      markDocChanged(pane, doc);
    });
    ta.addEventListener('scroll', () => onPaneScroll(pane), { passive: true });
    pane.host.appendChild(ta);
    pane.plainEl = ta;
    applyPendingScroll(pane);
    applyPendingCaret(pane);
    updateOutline();
  }

  /*
   * Above this many characters, WYSIWYG is not offered.
   *
   * Two reasons, and the second is the important one:
   *   - mount cost: Vditor parses the whole document into a contenteditable DOM
   *     and re-reconciles it on every input. Past a few tens of thousands of
   *     characters the initial parse alone stalls the window for seconds and the
   *     undo stack doubles memory. The flush debounce below keeps typing from
   *     adding per-keystroke serialization on top, but the DOM itself stays
   *     O(document) — only a windowed renderer (a Protyle-style block viewport)
   *     would remove that, which is a different editor architecture.
   *   - safety: this is exactly the size at which the round-trip save guard
   *     gives up (GUARD_MAX_CHARS), because the check itself is too slow to run
   *     on the UI thread. Editing in WYSIWYG *without* that guard is the one
   *     combination that can silently reshape a document, so above the guard's
   *     ceiling the editor drops to plain text, which never reformats anything.
   *
   * Counted in characters, not bytes: the cost tracks character count, and for
   * CJK text the two differ by 3x.
   */
  const RICH_EDIT_MAX_CHARS = 50000;

  function tooBigForRichEdit(doc, content) {
    if (!doc || doc.forceRich) return false;
    return String(content || '').length > RICH_EDIT_MAX_CHARS;
  }

  /** Let the user insist on the rich editor for the current document */
  function forceRichEdit() {
    const pane = getActivePane();
    const doc = pane && pane.activePath ? state.docs.get(pane.activePath) : null;
    if (!doc) {
      showToast('请先打开一个文档', 'warn');
      return;
    }
    if (!isMarkdownPath(doc.path)) {
      showToast('这不是 Markdown 文件，只能用纯文本编辑', 'warn');
      return;
    }
    if (!tooBigForRichEdit(doc, doc.content) && !doc.forceRich) {
      showToast('这个文档已经是富文本编辑模式');
      return;
    }
    doc.forceRich = true;
    showToast('正在以富文本方式打开，大文档可能会卡顿', 'warn', 5000);
    recreateVditor(pane);
  }

  function initVditor(pane, content) {
    if (!pane.host) return;
    // Reading position and caret are remembered per path, so every remount
    // (tab switch, theme change, draft restore) comes back where the reader
    // left off instead of snapping to line 1. An explicitly staged offset
    // (session restore) wins — it was measured before this pane had content.
    if (pane.pendingScroll == null) pane.pendingScroll = state.scroll.get(pane.activePath) || null;
    if (pane.pendingCaret == null) pane.pendingCaret = state.caret.get(pane.activePath) || null;
    // Suppress the scroll(0) that emptying the host emits — see rememberScroll
    if (pane.pendingScroll) pane.restoringView = true;
    destroyPaneEditor(pane);
    pane.host.innerHTML = '';
    const doc = pane.activePath ? state.docs.get(pane.activePath) : null;
    if (doc?.mediaKind) {
      initMediaViewer(pane, doc);
      return;
    }
    const big = tooBigForRichEdit(doc, content);
    if (pane.activePath && (!isMarkdownPath(pane.activePath) || big)) {
      initPlainEditor(pane, content);
      if (big && !doc.bigNotice) {
        doc.bigNotice = true;
        showToast(
          `「${doc.name}」约 ${Math.round(content.length / 10000) / 10} 万字符，` +
            `超过 ${RICH_EDIT_MAX_CHARS / 10000} 万字，已改用纯文本编辑：` +
            '富文本模式在这个体量下会卡死，而且保存前的往返检查也无法运行。' +
            '需要富文本可在命令面板里强制打开',
          'warn',
          9000
        );
      }
      return;
    }
    const hostId = `vditor-${pane.id}-${Date.now()}`;
    const mount = document.createElement('div');
    mount.id = hostId;
    mount.style.height = '100%';
    pane.host.appendChild(mount);

    const displayValue = content || '';
    const hljsStyle = state.theme === 'dark' ? 'github-dark' : 'github';

    pane.vditor = new Vditor(hostId, {
      height: '100%',
      /*
       * Pure WYSIWYG, deliberately the only mode this app has. Vditor also
       * ships ir (Typora-style inline markdown) and sv (source + preview), and
       * both used to sit in the 视图 menu — but every code path here assumes
       * wysiwyg: the formatting commands, the find highlighter, the outline and
       * the round-trip save guard all read the wysiwyg DOM. The menu items only
       * ever produced a half-broken editor, so the product decision is one
       * mode, Feishu-style, and the extra entries are gone.
       */
      mode: 'wysiwyg',
      value: displayValue,
      // Lazy-loaded engine assets (lute, hljs, …) must come from the local
      // server, never a CDN — the app has to work fully offline.
      cdn: '/vendor/vditor',
      // vditor's built-in fullscreen image preview closes itself via inline
      // onclick handlers, which the page CSP blocks — the overlay would trap
      // the user with body scrolling locked. Keep it off.
      image: { isPreview: false },
      theme: state.theme === 'dark' ? 'dark' : 'classic',
      icon: 'material',
      lang: 'zh_CN',
      cache: { enable: false },
      toolbarConfig: { hide: true, pin: false },
      outline: { enable: false },
      counter: { enable: false },
      tab: '  ',
      typewriterMode: false,
      preview: {
        theme: {
          current: state.theme === 'dark' ? 'dark' : 'light',
        },
        hljs: {
          enable: true,
          style: hljsStyle,
          lineNumber: false,
        },
        markdown: {
          toc: true,
          mark: true,
          // Raw HTML fidelity is kept (round-trip safety); script execution is
          // blocked by the page CSP (script-src 'self') instead of sanitizing.
          sanitize: false,
          // Vditor renders ```mermaid and $$…$$ into the block "preview" layer,
          // so both have to be on or nothing renders at all. Plain code blocks
          // get their preview taken away again (see syncRenderedBlocks) — that
          // shell stacked on the editable <pre> was the old duplicate-box bug.
          codeBlockPreview: true,
          mathBlockPreview: true,
        },
        // KaTeX pulls its engine in with a normal external <script>; the MathJax
        // path uses addScriptSync(), which injects the file inline and would be
        // killed by the page CSP. Never switch engines without revisiting that.
        math: { engine: 'KaTeX', inlineDigit: false, macros: {} },
        actions: [],
      },
      // Hidden by CSS, but mounted: these entries are the command handles the
      // shortcuts and the selection bar drive (see FORMAT_MENUS).
      toolbar: FORMAT_MENUS,
      upload: {
        accept: 'image/*',
        multiple: false,
        handler(files) {
          handleImageUpload(pane, files);
          return null;
        },
      },
      input() {
        onVditorInput(pane);
        // fixRenderedImages scans every <img> in the document — O(doc) per
        // keystroke on image-heavy files. Only newly rendered previews need it,
        // and those arrive with the block observer; coalesce via its debounce.
      },
      after() {
        const root = mount;
        root.addEventListener(
          'paste',
          (e) => {
            const items = e.clipboardData && e.clipboardData.items;
            if (!items) return;
            const files = [];
            for (const item of items) {
              if (item.type && item.type.startsWith('image/')) {
                const f = item.getAsFile();
                if (f) files.push(f);
              }
            }
            if (files.length) {
              e.preventDefault();
              e.stopPropagation();
              handleImageUpload(pane, files);
              return;
            }
            linkifyPaste(pane, e);
          },
          true
        );
        syncRenderedBlocks(pane);
        attachCodeCopyButtons(pane);
        fixRenderedImages(pane);
        applyPendingScroll(pane);
        applyPendingCaret(pane);
        updateOutline();
      },
    });
    watchRenderedBlocks(pane);
    watchHostWidth(pane);
  }

  /**
   * Vditor computes the writing column's inline padding only in a window
   * resize handler, so collapsing the file sidebar — which widens the editor
   * container without touching the window — left the old narrow padding in
   * place and the text sat off-centre. Observe the host width and re-run the
   * same computation ourselves (10px vertical; horizontal is whatever keeps
   * the centered column honest: max(35px, (container - 800)/2), matching
   * Vditor's own formula with its default preview.maxWidth of 800).
   */
  function watchHostWidth(pane) {
    if (!pane?.host || typeof ResizeObserver !== 'function') return;
    const surface = () => pane.host.querySelector('.vditor-wysiwyg, .vditor-ir');
    let lastWidth = 0;
    pane.widthObserver = new ResizeObserver(
      debounce(() => {
        const el = surface();
        if (!el) return;
        const w = pane.host.clientWidth;
        if (!w || w === lastWidth) return;
        lastWidth = w;
        const side = Math.max(35, Math.round((w - 800) / 2));
        el.style.padding = `10px ${side}px`;
      }, 80)
    );
    pane.widthObserver.observe(pane.host);
  }

  /** Coalesce a callback; separate from schedulePaneEnhancements' timer field */
  function debounce(fn, ms) {
    let t = null;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  /**
   * Vditor renders every fenced block twice: the editable `<pre>` holding the
   * source and a `.vditor-wysiwyg__preview` holding the highlight.js output. It
   * shows the highlighted copy while the caret is elsewhere and swaps in the
   * source when the block is being edited — the same model Typora, Obsidian and
   * SiYuan use, and the reason code has colour at all. Deleting the preview
   * (what this used to do) is what left every code block monochrome.
   *
   * Only Vditor's own copy widget is taken out: it lives inside contenteditable,
   * so it ends up in `getValue()` and in anything copied out of the editor —
   * that is the stray "复制" button that showed up when pasting into Lark.
   */
  function syncRenderedBlocks(pane) {
    if (!pane?.host) return;
    pane.host
      .querySelectorAll('.vditor-wysiwyg__preview .vditor-copy')
      .forEach((node) => node.remove());
    // Newly rendered previews can carry <img>/<code> that need their srcs and
    // copy buttons fixed up; this observer path is where those renders land, so
    // it is the one place the per-input scans must run.
    fixRenderedImages(pane);
    refreshBlockModel(pane);
    schedulePaneEnhancements(pane);
  }

  /**
   * Vditor regenerates a block's preview from many places (typing, undo, paste,
   * language switch), and its own `input` callback is debounced — cleaning up
   * only from there would leave stale shells in the DOM that `getValue()` then
   * has to serialize. Observing the editor catches every path at once.
   *
   * The observer itself is coalesced (120ms): during a large mount Vditor
   * inserts previews block-by-block, and reacting to every batch re-scans the
   * whole document through syncRenderedBlocks.
   */
  function watchRenderedBlocks(pane) {
    if (!pane?.host || typeof MutationObserver !== 'function') return;
    let observerTimer = null;
    pane.blockObserver = new MutationObserver(() => {
      clearTimeout(observerTimer);
      observerTimer = setTimeout(() => syncRenderedBlocks(pane), 120);
    });
    pane.blockObserver.observe(pane.host, { childList: true, subtree: true });
  }

  /** Hover copy button for fenced code blocks, mounted outside contenteditable. */
  function attachCodeCopyButtons(pane) {
    if (!pane?.host) return;
    // Controls written into the document by older builds would be serialised
    // into the markdown; clear them before anything can copy or save them.
    pane.host
      .querySelectorAll('pre.vditor-reset .md-code-copy, .vditor-wysiwyg .md-code-copy')
      .forEach((node) => node.remove());
    setupPaneEnhancementEvents(pane);
    schedulePaneEnhancements(pane);
  }

  function recreateVditor(pane) {
    flushPane(pane);
    rememberScroll(pane);
    rememberCaret(pane);
    const doc = pane.activePath ? state.docs.get(pane.activePath) : null;
    initVditor(pane, doc ? doc.content : '');
  }

  function onVditorInput(pane) {
    if (!pane.vditor || !pane.activePath) return;
    const doc = state.docs.get(pane.activePath);
    if (!doc) return;
    // No getValue() here: serializing the whole document per keystroke was the
    // large-document freeze. Mark the buffer stale; schedulePaneFlush writes
    // the bytes back once per burst, before anything needs them.
    doc.inputDirty = true;
    markDocChanged(pane, doc);
  }

  /** Shared dirty pipeline: cheap per keystroke, deferred work coalesced */
  function markDocChanged(pane, doc) {
    // The pane that produced this edit owns the buffer; other panes showing the
    // same doc hold a stale view and must not flush over it.
    doc.editedInPaneId = pane.id;
    el.btnSave.disabled = !isDirty(doc);
    // Tab dirty-dots and tree markers are pure DOM rebuilds; on a big workspace
    // they cost real time per keystroke. They only ever flip clean↔dirty, so a
    // short debounce loses nothing — scheduleDocUiRefresh flips them for real.
    if (!pane.uiTimer) {
      pane.uiTimer = setTimeout(() => {
        pane.uiTimer = null;
        renderPaneTabs(pane);
        refreshTreeMarkers();
      }, 150);
    }

    // Serialization + word count + outline all hang off one flush (see
    // schedulePaneFlush); these timers must observe flushed bytes, so each one
    // re-schedules the flush to land first. The draft ceiling is what keeps a
    // continuous burst from pushing its crash guarantee past DRAFT_MAX_WAIT_MS.
    clearTimeout(doc.draftTimer);
    if (isDirty(doc)) {
      schedulePaneFlush(pane);
      if (!doc.draftDeadline) doc.draftDeadline = Date.now() + DRAFT_MAX_WAIT_MS;
      const wait = Math.max(0, Math.min(DRAFT_IDLE_MS, doc.draftDeadline - Date.now()));
      doc.draftTimer = setTimeout(() => {
        flushDoc(doc);
        writeDraft(doc);
      }, wait);
    } else {
      // undo back to the saved state — a stale draft would trigger a bogus
      // "unsaved draft found" prompt on next open
      clearDraft(doc.path);
      doc.draftDeadline = 0;
      doc.autosavePaused = false;
      doc.autosaveRisk = null;
    }

    if (state.autosave && !doc.autosavePaused) {
      clearTimeout(doc.autosaveTimer);
      doc.autosaveTimer = setTimeout(() => {
        const d = state.docs.get(doc.path);
        if (d === doc && isDirty(d)) saveDoc(d, { silent: true });
      }, state.autosaveDelay);
    }
  }

  /**
   * Word count without allocating a stripped copy of the whole document — the
   * old `text.replace(/\s+/g, '').length` copied every byte of a large file on
   * every call. Counted in code points, matching Array/String length semantics
   * closely enough for a status bar while skipping whitespace in one pass.
   */
  function countChars(text) {
    let n = 0;
    for (const ch of String(text || '')) {
      if (!/\s/.test(ch)) n++;
    }
    return n;
  }

  /** Status-bar word count, refreshed from the buffer at most once a second */
  function updateWordCount(doc) {
    if (!doc) return;
    if (!doc.wordsTimer) {
      doc.wordsTimer = setTimeout(() => {
        doc.wordsTimer = null;
        if (state.docs.get(doc.path) === doc && getActiveDoc() === doc) {
          el.statusWords.textContent = doc.mediaKind
            ? formatBytes(doc.size)
            : `${countChars(doc.content)} 字`;
        }
      }, 1000);
    }
  }

  /** Load content into whichever editor kind the pane is running */
  function setPaneContent(pane, content) {
    if (pane.mediaEl) return false;
    if (pane.plainEl) pane.plainEl.value = content;
    else if (pane.vditor) pane.vditor.setValue(content);
    else return false;
    return true;
  }

  /**
   * When one doc is open in several panes each pane has its own editor with no
   * cross-sync. Before a pane becomes authoritative again, refresh it from the
   * shared buffer so it cannot flush stale text over newer edits.
   */
  function syncPaneToDoc(pane) {
    if (!pane || !pane.activePath) return;
    const doc = state.docs.get(pane.activePath);
    if (!doc || !doc.editedInPaneId || doc.editedInPaneId === pane.id) return;
    // No editor mounted yet (mid-remount): taking ownership here would let a
    // later flush of this empty pane wipe the buffer.
    if (!pane.vditor && !pane.plainEl) return;
    const shared = state.panes.filter((p) => p.activePath === pane.activePath).length > 1;
    if (shared && !doc.inputDirty) {
      // Buffer is current (the owning pane flushes on a debounce); compare
      // against it instead of serializing this pane on every activation.
      const cur = markdownFromPane(pane);
      if (typeof cur === 'string' && cur !== doc.content) setPaneContent(pane, doc.content);
    }
    doc.editedInPaneId = pane.id;
  }

  /** Drop ownership held by a pane that is going away */
  function releasePaneOwnership(paneId) {
    for (const doc of state.docs.values()) {
      if (doc.editedInPaneId === paneId) doc.editedInPaneId = null;
    }
  }

  async function handleImageUpload(pane, files) {
    if (!pane.activePath) {
      showToast('请先打开或保存一个文档，再粘贴图片', 'warn');
      return;
    }
    const list = Array.from(files || []);
    for (const file of list) {
      try {
        const dataUrl = await readFileAsDataURL(file);
        const res = await api('/api/upload', {
          method: 'POST',
          body: JSON.stringify({
            docPath: pane.activePath,
            name: file.name,
            data: dataUrl,
            mime: file.type,
            dir: state.imageDir,
          }),
        });
        const md = `\n![${file.name || 'image'}](${res.mdPath})\n`;
        if (pane.vditor) {
          pane.vditor.insertValue(md);
          onVditorInput(pane);
        }
      } catch (e) {
        showToast(`图片上传失败：${e.message}`, 'error', 5000);
      }
    }
  }

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  /**
   * Save one doc. Sends baseMtime so the server can 409 when the file changed
   * on disk since we loaded it (external edit) instead of silently clobbering.
   */
  async function saveDoc(doc, { silent = false, force = false, quitting = false } = {}) {
    if (!doc || !isDirty(doc)) return true;
    // The buffer may trail the editor mid-burst; the guard and the PUT below
    // must see exactly what is on screen.
    flushDoc(doc);
    if (!isDirty(doc)) return true;

    // Manual saves still explain a risky parser round-trip. Unsafe automatic
    // writes pause silently and keep the crash draft; quitting stays conservative.
    const risk = inspectSaveSafety(doc);
    if (risk) {
      if (silent && !quitting) {
        doc.autosavePaused = true;
        doc.autosaveRisk = risk;
        writeDraft(doc);
        updateStatus();
        return false;
      } else if (quitting) {
        showToast(`「${doc.name}」第 ${risk.line} 行保存后会丢内容，退出已取消`, 'error', 8000);
        return false;
      } else {
        const lead =
          `「${doc.name}」现在保存后，重新打开时内容会发生变化` +
          (risk.lost > 0 ? `，大约 ${risk.lost} 个字符会消失。` : '。');
        if ((await askRoundTripRisk(risk, { lead, confirmLabel: '仍然保存' })) !== 'ok')
          return false;
        // Remember the exact text they accepted, so the next Ctrl+S on unchanged
        // content goes straight through instead of asking again.
        state.guardAccepted.set(doc.path, doc.content);
      }
    }

    /*
     * A non-UTF-8 file can only be written back as UTF-8 (Node has no GBK
     * encoder), which changes the file on disk in a way the user did not ask
     * for — so ask once, before the first write. Autosave and the quit path
     * refuse instead of prompting, exactly like the round-trip guard.
     */
    if (doc.encoding && doc.encoding !== 'utf8') {
      if (silent || quitting) {
        if (!doc.encodingNotice) {
          doc.encodingNotice = true;
          showToast(
            `「${doc.name}」是 ${doc.encoding.toUpperCase()} 编码，需要手动按 Ctrl+S 确认转码后才能保存`,
            'warn',
            6000
          );
        }
        return false;
      }
      const ok = await askConfirm({
        title: '保存会改变文件编码',
        lead: `「${doc.name}」原本是 ${doc.encoding.toUpperCase()} 编码。`,
        detail: '保存只能写成 UTF-8。文件内容不会变，但用只认 GBK 的旧程序打开它可能会显示乱码。',
        confirmLabel: '转成 UTF-8 并保存',
        cancelLabel: '暂不保存',
      });
      if (!ok) return false;
      doc.encoding = 'utf8';
      updateStatus();
    }

    state.suppressFs = true;
    // Snapshot what we actually send: edits made while the request is in
    // flight must stay dirty rather than being marked saved.
    const sent = doc.content;
    try {
      const res = await api('/api/file', {
        method: 'PUT',
        body: JSON.stringify({
          path: doc.path,
          content: sent,
          baseMtime: force ? null : doc.mtime,
          bom: !!doc.bom,
        }),
      });
      // Archive what this write replaced, not what it wrote: the new text is now
      // the file, so the version worth keeping is the one that just disappeared.
      const replaced = doc.savedContent;
      doc.savedContent = sent;
      doc.inputDirty = false;
      doc.mtime = res.mtime;
      doc.externalNotice = false;
      doc.autosavePaused = false;
      doc.autosaveRisk = null;
      if (replaced && replaced !== sent) writeHistory(doc, replaced);
      if (!isDirty(doc)) clearDraft(doc.path);
      else writeDraft(doc);
      const active = getActiveDoc();
      el.btnSave.disabled = !active || !isDirty(active);
      renderAllTabs();
      refreshTreeMarkers();
      updateStatus();
      return true;
    } catch (e) {
      if (e && e.status === 409) {
        if (silent) {
          // Actually pause: otherwise every keystroke reschedules a PUT that
          // is guaranteed to 409 and stacks another toast.
          if (!doc.autosavePaused) {
            doc.autosavePaused = true;
            showToast(
              `「${doc.name}」磁盘版本已变化，已暂停自动保存，请手动保存以处理冲突`,
              'warn',
              5000
            );
          }
          return false;
        }
        if (quitting) return false;
        const overwrite = await askConfirm({
          title: '磁盘上的版本已改变',
          lead: `「${doc.name}」在磁盘上已被其他程序修改。`,
          detail:
            '覆盖 = 用编辑器里的内容写掉磁盘版本；' +
            '暂不保存 = 什么都不写，编辑内容留在编辑器和本地草稿里。',
          confirmLabel: '覆盖磁盘版本',
          cancelLabel: '暂不保存',
          danger: true,
        });
        if (overwrite) return saveDoc(doc, { force: true });
        return false;
      }
      if (silent) showToast(`自动保存失败：${e.message}`, 'error');
      else showToast(`保存失败：${e.message}`, 'error', 6000);
      return false;
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
    }
  }

  async function saveActive() {
    const pane = getActivePane();
    if (!pane || !pane.activePath) return;
    flushPane(pane);
    const doc = state.docs.get(pane.activePath);
    if (doc) await saveDoc(doc);
  }

  // ───────── Formatting (shortcuts + selection bar) ─────────
  /**
   * Vditor's toolbar stays invisible (app.css hides it), but these entries are
   * still mounted because they *are* the commands: dispatching a click on one
   * runs vditor's own WYSIWYG implementation, so caret position, undo stack and
   * markdown round-trip behave exactly like upstream. Wrapping the markdown
   * buffer by hand and calling setPaneContent would lose all three.
   *
   * Every hotkey is cleared: vditor's defaults claim keys this app already owns
   * (⌘O = 打开文件夹) and can't express Ctrl+Shift+8 (matchHotKey compares
   * event.key, which Shift turns into "*"). handleFormatKey binds them instead.
   */
  const FORMAT_MENUS = [
    'headings',
    'bold',
    'italic',
    'link',
    'list',
    'ordered-list',
    'quote',
    'inline-code',
  ].map((name) => ({ name, hotkey: '' }));

  /** The pane whose WYSIWYG surface contains this node/event target, else null */
  function paneFromNode(node) {
    const start = node && node.nodeType === 1 ? node : node && node.parentElement;
    const surface = start && start.closest ? start.closest('pre.vditor-reset') : null;
    if (!surface) return null;
    const pane = state.panes.find((p) => p.host && p.host.contains(surface));
    if (!pane || !pane.vditor) return null;
    // sv / ir surfaces reuse .vditor-reset but the commands below are wysiwyg-only
    try {
      if (pane.vditor.getCurrentMode() !== 'wysiwyg') return null;
    } catch {
      return null;
    }
    return pane;
  }

  /** The clickable element of a hidden toolbar entry, or null */
  function formatMenuButton(pane, name) {
    const item = pane && pane.vditor && pane.vditor.vditor.toolbar.elements[name];
    return item ? item.children[0] : null;
  }

  function isFormatDisabled(btn) {
    return !btn || btn.classList.contains('vditor-menu--disabled');
  }

  /**
   * CustomEvent — not MouseEvent — on purpose: toolbarEvent only honours the
   * IME composing lock for CustomEvent, so a shortcut fired mid-composition is
   * dropped instead of corrupting the pending CJK text.
   */
  function clickMenu(btn) {
    btn.dispatchEvent(new CustomEvent('click'));
    return true;
  }

  function execFormat(pane, name) {
    const btn = formatMenuButton(pane, name);
    if (isFormatDisabled(btn)) return false;
    return clickMenu(btn);
  }

  /** Headings are a submenu: children[0] toggles, the panel holds h1…h6 */
  function execHeading(pane, level) {
    const item = pane && pane.vditor && pane.vditor.vditor.toolbar.elements.headings;
    if (!item || isFormatDisabled(item.children[0])) return false;
    const panel = item.querySelector('.vditor-hint');
    const btn = panel && panel.children[level - 1];
    return btn ? clickMenu(btn) : false;
  }

  /** Back to a paragraph. The headings button only un-headings while current. */
  function execParagraph(pane) {
    const btn = formatMenuButton(pane, 'headings');
    if (isFormatDisabled(btn) || !btn.classList.contains('vditor-menu--current')) return false;
    return clickMenu(btn);
  }

  function selectionInCodeBlock(sel) {
    const node = sel.anchorNode;
    const start = node && node.nodeType === 1 ? node : node && node.parentElement;
    return !!(start && start.closest && start.closest('pre code'));
  }

  /**
   * Vditor has no "clear format" command. execCommand edits the live
   * contenteditable and fires a native input event — the same path bold/italic
   * take — so vditor's DOM→markdown re-render and undo record still run.
   */
  function execClearFormat(pane) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    if (selectionInCodeBlock(sel)) return false;
    document.execCommand('removeFormat');
    document.execCommand('unlink');
    // execCommand bypasses the options.input callback in some paths; re-read
    // the buffer so the dirty flag never lags behind the visible document.
    onVditorInput(pane);
    return true;
  }

  function runFormatAction(pane, action) {
    if (/^h[1-6]$/.test(action)) return execHeading(pane, Number(action[1]));
    if (action === 'paragraph') return execParagraph(pane);
    if (action === 'clear') return execClearFormat(pane);
    return execFormat(pane, action);
  }

  /**
   * Map a keystroke to a formatting action, '' when it is not one.
   * Digits are read from event.code: Shift rewrites event.key ("8" → "*") and
   * non-US layouts rewrite it outright, but the physical key stays Digit8.
   */
  function formatActionForKey(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return '';
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
    if (e.shiftKey) {
      if (key === 'k') return 'inline-code';
      if (!digit) return '';
      if (digit[1] === '7') return 'ordered-list';
      if (digit[1] === '8') return 'list';
      if (digit[1] === '9') return 'quote';
      return '';
    }
    if (key === 'b') return 'bold';
    if (key === 'i') return 'italic';
    if (key === 'k') return 'link';
    if (digit && digit[1] <= '6') return 'h' + digit[1];
    return '';
  }

  // ── Floating bar shown while text is selected ──
  const formatBar = {
    el: null,
    headingsRow: null,
    pane: null,
    pointerDown: false,
    composing: false,
    timer: null,
  };

  const FORMAT_BAR_ITEMS = [
    { action: 'bold', label: 'B', title: '加粗 (Ctrl+B)' },
    { action: 'italic', label: 'I', title: '斜体 (Ctrl+I)' },
    { action: 'inline-code', label: '<>', title: '行内代码 (Ctrl+Shift+K)' },
    { action: 'link', label: '🔗', title: '链接 (Ctrl+K)' },
    { action: 'headings', label: 'H', title: '标题' },
    { action: 'quote', label: '❝', title: '引用 (Ctrl+Shift+9)' },
    { action: 'clear', label: '✕', title: '清除格式' },
  ];

  function formatBarButton(action, label, title) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fb-btn fb-' + action;
    b.dataset.action = action;
    b.title = title;
    b.textContent = label;
    return b;
  }

  function ensureFormatBar() {
    if (formatBar.el) return formatBar.el;
    const bar = document.createElement('div');
    bar.className = 'format-bar';
    bar.hidden = true;

    const row = document.createElement('div');
    row.className = 'format-bar-row';
    for (const item of FORMAT_BAR_ITEMS) {
      row.appendChild(formatBarButton(item.action, item.label, item.title));
    }

    const headingsRow = document.createElement('div');
    headingsRow.className = 'format-bar-row fb-headings';
    headingsRow.hidden = true;
    for (let i = 1; i <= 6; i++) {
      headingsRow.appendChild(formatBarButton('h' + i, 'H' + i, `${i} 级标题 (Ctrl+${i})`));
    }
    headingsRow.appendChild(formatBarButton('paragraph', '正文', '取消标题'));

    bar.appendChild(row);
    bar.appendChild(headingsRow);

    // A plain click would move focus out of the editor and drop the selection
    // before the command runs — swallow the mousedown instead.
    bar.addEventListener('mousedown', (e) => e.preventDefault());
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;
      if (action === 'headings') {
        headingsRow.hidden = !headingsRow.hidden;
        btn.classList.toggle('open', !headingsRow.hidden);
        positionFormatBar();
        return;
      }
      const pane = formatBar.pane;
      if (!pane) return;
      runFormatAction(pane, action);
      // vditor re-renders asynchronously; let the selection settle first
      setTimeout(updateFormatBar, 0);
    });

    document.body.appendChild(bar);
    formatBar.el = bar;
    formatBar.headingsRow = headingsRow;
    return bar;
  }

  function hideFormatBar() {
    const bar = formatBar.el;
    formatBar.pane = null;
    if (!bar || bar.hidden) return;
    bar.hidden = true;
    formatBar.headingsRow.hidden = true;
    const toggle = bar.querySelector('.fb-btn[data-action="headings"]');
    if (toggle) toggle.classList.remove('open');
  }

  /** Mirror vditor's own current/disabled state onto the bar */
  function syncFormatBarState(pane) {
    const bar = formatBar.el;
    if (!bar) return;
    for (const btn of bar.querySelectorAll('.fb-btn')) {
      const action = btn.dataset.action;
      if (action === 'clear') continue;
      const name = /^h[1-6]$/.test(action) || action === 'paragraph' ? 'headings' : action;
      const menuBtn = formatMenuButton(pane, name);
      btn.disabled = isFormatDisabled(menuBtn);
      btn.classList.toggle(
        'active',
        !!menuBtn && menuBtn.classList.contains('vditor-menu--current')
      );
    }
  }

  function positionFormatBar() {
    const bar = formatBar.el;
    if (!bar || bar.hidden) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const gap = 8;
    const w = bar.offsetWidth;
    const h = bar.offsetHeight;
    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.max(gap, Math.min(window.innerWidth - w - gap, left));
    let top = rect.top - h - gap;
    if (top < gap) top = Math.min(window.innerHeight - h - gap, rect.bottom + gap);
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
  }

  function updateFormatBar() {
    if (formatBar.composing || formatBar.pointerDown) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !sel.toString().trim()) {
      hideFormatBar();
      return;
    }
    const pane = paneFromNode(sel.anchorNode);
    // Both ends inside the same editor, or the range isn't ours to format
    if (!pane || pane !== paneFromNode(sel.focusNode)) {
      hideFormatBar();
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect.width && !rect.height) {
      hideFormatBar();
      return;
    }
    formatBar.pane = pane;
    const bar = ensureFormatBar();
    bar.hidden = false;
    syncFormatBarState(pane);
    positionFormatBar();
  }

  function setupFormatting() {
    // Capture phase so formatting wins over the global shortcuts bound in
    // bindEvents — Ctrl+B is "资源管理器" everywhere except inside the editor.
    document.addEventListener(
      'keydown',
      (e) => {
        // Never touch keys between compositionstart/compositionend: swallowing
        // them drops or duplicates IME input.
        if (e.isComposing || e.keyCode === 229) return;
        const action = formatActionForKey(e);
        if (!action) return;
        const pane = paneFromNode(e.target);
        if (!pane) return;
        // Owned by the editor even when the command is unavailable (code block),
        // otherwise Ctrl+B would fall through and toggle the explorer mid-typing.
        e.preventDefault();
        e.stopPropagation();
        runFormatAction(pane, action);
        setTimeout(updateFormatBar, 0);
      },
      true
    );

    document.addEventListener('selectionchange', () => {
      clearTimeout(formatBar.timer);
      formatBar.timer = setTimeout(updateFormatBar, 60);
    });
    document.addEventListener(
      'mousedown',
      (e) => {
        if (e.target.closest && e.target.closest('.format-bar')) return;
        formatBar.pointerDown = true;
        hideFormatBar();
      },
      true
    );
    document.addEventListener('mouseup', () => {
      formatBar.pointerDown = false;
      setTimeout(updateFormatBar, 0);
    });
    // Observation only — no preventDefault, so the IME keeps full control
    document.addEventListener('compositionstart', () => {
      formatBar.composing = true;
      hideFormatBar();
    });
    document.addEventListener('compositionend', () => {
      formatBar.composing = false;
    });
    // Editor scroll containers don't bubble scroll — listen in capture
    document.addEventListener('scroll', () => positionFormatBar(), true);
    window.addEventListener('resize', hideFormatBar);
    window.addEventListener('blur', hideFormatBar);
  }

  // ───────── Links ─────────
  /**
   * Ctrl/Cmd+click follows a link the way Typora and VS Code do. A plain click
   * must keep placing the caret: in a WYSIWYG editor the link text is also the
   * text being edited, so hijacking the bare click would make links unwritable.
   */
  function setupLinks() {
    document.addEventListener(
      'click',
      (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
        const anchor = e.target.closest ? e.target.closest('a[href]') : null;
        if (!anchor) return;
        const pane = state.panes.find((p) => p.host && p.host.contains(anchor));
        if (!pane) return;
        e.preventDefault();
        e.stopPropagation();
        followLink(pane, anchor.getAttribute('href') || '');
      },
      true
    );
  }

  /** GitHub-style heading slug, enough to resolve in-document `#anchor` links */
  function slugifyHeading(s) {
    return String(s)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^\w\u4e00-\u9fff-]/g, '');
  }

  function scrollToAnchor(pane, anchor) {
    if (!anchor) return;
    const want = slugifyHeading(anchor);
    const headings = renderedHeadings(pane);
    const at = headings.findIndex(
      (h) => (h.id && h.id === anchor) || slugifyHeading(h.textContent || '') === want
    );
    if (at < 0) {
      showToast(`没有找到标题锚点 #${anchor}`, 'warn');
      return;
    }
    scrollToHeading(pane, at);
  }

  function followLink(pane, href) {
    const target = String(href || '').trim();
    if (!target) return;
    if (target.startsWith('#')) {
      scrollToAnchor(pane, decodeURIComponent(target.slice(1)));
      return;
    }
    if (/^(https?|mailto):/i.test(target)) {
      // Electron routes window.open through setWindowOpenHandler, which hands
      // http(s) to the system browser and denies the in-app window.
      window.open(target, '_blank', 'noopener,noreferrer');
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
      showToast(`不支持的链接协议：${target.slice(0, 48)}`, 'warn');
      return;
    }
    const hashAt = target.indexOf('#');
    const filePart = hashAt >= 0 ? target.slice(0, hashAt) : target;
    const hash = hashAt >= 0 ? decodeURIComponent(target.slice(hashAt + 1)) : '';
    if (!filePart) {
      scrollToAnchor(pane, hash);
      return;
    }
    const rel = resolveDocAssetPath(pane.activePath, filePart);
    if (!rel) return;
    if (!isMarkdownPath(rel) && !mediaKindForPath(rel)) {
      showToast(`这个相对链接不是可编辑文本或可预览媒体：${rel}`, 'warn');
      return;
    }
    openFile(rel, { paneId: pane.id })
      .then(() => {
        if (!hash) return;
        const live = getPane(pane.id) || getActivePane();
        if (live) whenPaneRendered(live, () => scrollToAnchor(live, hash));
      })
      .catch((err) => showToast(`打不开 ${rel}：${err.message}`, 'error'));
  }

  const PASTE_URL_RE = /^(?:https?:\/\/|www\.)[^\s<>"'`]+$/i;

  /**
   * Pasting a URL while text is selected should link that text, not replace it.
   * execCommand('createLink') edits the live contenteditable and fires the same
   * native input event bold/italic go through, so vditor's DOM→markdown pass
   * and its undo record both still run — building the markdown by hand and
   * calling setValue would lose the caret and the undo stack.
   */
  function linkifyPaste(pane, e) {
    const data = e.clipboardData;
    if (!data) return false;
    const text = (data.getData('text/plain') || '').trim();
    if (!text || !PASTE_URL_RE.test(text)) return false;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
    const selected = sel.toString();
    if (!selected.trim() || selected.includes('\n')) return false;
    if (paneFromNode(sel.anchorNode) !== pane) return false;
    if (selectionInCodeBlock(sel)) return false;
    const host = sel.anchorNode
      ? sel.anchorNode.nodeType === 1
        ? sel.anchorNode
        : sel.anchorNode.parentElement
      : null;
    // Already inside a link: the plain paste (replace the URL) is what's meant
    if (host && host.closest('a')) return false;
    e.preventDefault();
    e.stopPropagation();
    document.execCommand('createLink', false, /^www\./i.test(text) ? `https://${text}` : text);
    onVditorInput(pane);
    return true;
  }

  // ───────── Outline (left panel) ─────────
  /**
   * Rebuild the outline from a markdown string. Cheap to call: the heading
   * signature check means an edit that does not touch heading structure leaves
   * the DOM alone entirely (SiYuan's operationsMayChangeOutline idea) — only
   * real structure changes re-create the item list.
   */
  let lastOutlineKey = '';

  function updateOutlineFromDoc(doc) {
    if (!el.outlineList || !doc) return;
    // The outline is invisible while unpinned — parsing thousands of lines for
    // nobody is pure waste; it refreshes on open instead.
    if (!isOutlineOpen()) return;
    const md = doc.content || '';
    const items = parseHeadings(md);
    const key = `${doc.path}:${items.map((i) => `${i.level}${i.text}`).join('\u0001')}`;
    if (key === lastOutlineKey) {
      syncOutlineActive();
      return;
    }
    lastOutlineKey = key;
    el.outlineList.innerHTML = '';
    if (!items.length) {
      el.outlineList.innerHTML = '<div class="outline-empty">—</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `outline-item l${Math.min(item.level, 6)}`;
      btn.textContent = item.text;
      btn.title = item.text;
      btn.addEventListener('click', () => {
        $$('.outline-item', el.outlineList).forEach((n) => n.classList.remove('active'));
        btn.classList.add('active');
        // by position, not by text — documents repeat headings
        scrollToHeading(getActivePane(), idx);
      });
      frag.appendChild(btn);
    });
    el.outlineList.appendChild(frag);
    syncOutlineActive();
  }

  function updateOutline() {
    if (!el.outlineList) return;
    const doc = getActiveDoc();
    el.outlineList.innerHTML = '';
    lastOutlineKey = '';
    if (!doc || !isMarkdownPath(doc.path)) {
      el.outlineList.innerHTML = '<div class="outline-empty">—</div>';
      return;
    }
    // Buffer bytes may trail the editor mid-typing; serialize once, here, so
    // opening/switching shows current headings without waiting for the flush.
    const pane = getActivePane();
    if (pane && pane.vditor && doc.inputDirty) {
      const md = markdownFromPane(pane);
      if (typeof md === 'string') doc.content = md;
      doc.inputDirty = false;
    }
    updateOutlineFromDoc(doc);
  }

  /**
   * Headings in document order, skipping anything inside a fenced code block
   * (a shell script full of `# comments` was filling the outline with noise)
   * and any YAML front matter.
   */
  function parseHeadings(md) {
    const lines = String(md || '').split(/\r?\n/);
    const items = [];
    let fence = null;
    let start = 0;
    let lazyContainer = false;
    if (/^---\s*$/.test(lines[0] || '')) {
      const close = lines.slice(1).findIndex((line) => /^(---|\.\.\.)\s*$/.test(line));
      if (close >= 0) start = close + 2;
    }
    for (let index = start; index < lines.length; index++) {
      const line = lines[index];
      const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!fence) fence = { marker, length: fenceMatch[1].length };
        else if (marker === fence.marker && fenceMatch[1].length >= fence.length) fence = null;
        continue;
      }
      if (fence) continue;
      const blank = !line.trim();
      const startsContainer = /^\s{0,3}(?:[-+*]\s|>\s?|\d+[.)]\s)/.test(line);
      if (blank) lazyContainer = false;
      else if (startsContainer) lazyContainer = true;
      else if (/^\s{0,3}#{1,6}\s/.test(line)) lazyContainer = false;
      const atx = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      const setextEligible =
        !atx &&
        !lazyContainer &&
        line.trim() &&
        !/^\s{4}/.test(line) &&
        !/^\s{0,3}(?:[-+*]\s|>\s?|<|`|~|\d+[.)]\s)/.test(line);
      const setext =
        setextEligible && index + 1 < lines.length
          ? /^\s{0,3}(=+|-+)\s*$/.exec(lines[index + 1])
          : null;
      const level = atx ? atx[1].length : setext ? (setext[1][0] === '=' ? 1 : 2) : 0;
      const source = atx ? atx[2] : setext ? line.trim() : '';
      if (!level) continue;
      const text = source
        .replace(/`([^`]*)`/g, '$1')
        .replace(/\*\*([^*]*)\*\*/g, '$1')
        .replace(/\*([^*]*)\*/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .trim();
      if (text) items.push({ level, text, line: index + 1 });
      if (setext) index += 1;
    }
    return items;
  }

  /**
   * Rendered headings in the same order parseHeadings lists them — the outline
   * addresses them by index, so the two sequences must agree. Headings inside a
   * preview layer are excluded: a raw-HTML block may contain an <h2> that is
   * not a markdown heading and would shift every index after it.
   */
  function renderedHeadings(pane) {
    if (!pane || !pane.host) return [];
    return [...pane.host.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(
      (h) => !h.closest('.vditor-wysiwyg__preview')
    );
  }

  /** Scroll to the Nth rendered heading — matching by text jumps to the wrong
   *  one whenever a document repeats a heading (e.g. several "示例"). */
  function scrollToHeading(pane, index) {
    const target = renderedHeadings(pane)[index];
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ── Scroll-follow: the outline should say where the reader currently is ──
  let outlineSyncPending = false;

  function scheduleOutlineSync() {
    if (outlineSyncPending) return;
    outlineSyncPending = true;
    requestAnimationFrame(() => {
      outlineSyncPending = false;
      syncOutlineActive();
    });
  }

  /**
   * Index of the last heading at or above the reading line (a little below the
   * top edge, so a heading becomes "current" as it reaches the top). Content
   * before the first heading belongs to it as far as the reader is concerned.
   */
  function currentHeadingIndex(pane) {
    const host = pane && pane.host;
    if (!host) return -1;
    const headings = renderedHeadings(pane);
    if (!headings.length) return -1;
    const line = host.getBoundingClientRect().top + 80;
    let at = -1;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top > line) break;
      at = i;
    }
    return at < 0 ? 0 : at;
  }

  function syncOutlineActive() {
    if (!el.outlineList) return;
    const items = $$('.outline-item', el.outlineList);
    if (!items.length) return;
    const at = currentHeadingIndex(getActivePane());
    items.forEach((node, i) => node.classList.toggle('active', i === at));
    // Only chase the highlight while the panel is actually on screen
    if (isOutlineOpen() && items[at]) items[at].scrollIntoView({ block: 'nearest' });
  }

  function toggleOutlinePanel() {
    // Keyboard: toggle pin (open fixed / hide)
    pinOutline();
  }

  // ───────── Global search (overlay) ─────────
  function openSearchOverlay() {
    if (!el.searchOverlay) return;
    el.searchOverlay.hidden = false;
    el.searchInput?.focus();
    el.searchInput?.select();
  }

  function closeSearchOverlay() {
    if (el.searchOverlay) el.searchOverlay.hidden = true;
  }

  function searchOptions() {
    return {
      caseSensitive: !!(el.searchCase && el.searchCase.checked),
      word: !!(el.searchWord && el.searchWord.checked),
      regex: !!(el.searchRegex && el.searchRegex.checked),
    };
  }

  // Typing fires one request per 280ms; a slow early answer must never
  // overwrite the results of a later, narrower query.
  let searchSeq = 0;

  async function runSearch() {
    const q = el.searchInput.value.trim();
    el.searchMeta.classList.remove('error');
    el.searchInput.classList.remove('invalid');
    if (!q) {
      searchSeq++;
      el.searchResults.innerHTML = '';
      el.searchMeta.textContent = '';
      return;
    }
    if (!state.workspace) {
      el.searchMeta.textContent = '请先打开文件夹';
      return;
    }
    const seq = ++searchSeq;
    el.searchMeta.textContent = '搜索中…';
    const opts = searchOptions();
    const params = new URLSearchParams({
      q,
      case: opts.caseSensitive ? '1' : '0',
      word: opts.word ? '1' : '0',
      regex: opts.regex ? '1' : '0',
    });
    try {
      const data = await api(`/api/search?${params.toString()}`);
      if (seq !== searchSeq) return;
      // Locating a hit in the rendered view depends on how it was matched;
      // carry the flag on the hit rather than re-reading a checkbox that may
      // have moved on by the time the row is clicked.
      for (const hit of data.results) hit.caseSensitive = opts.caseSensitive;
      el.searchMeta.textContent = describeSearchMeta(data);
      renderSearchResults(data.results);
    } catch (e) {
      if (seq !== searchSeq) return;
      // A bad regex is the user's typing, not a failure — mark the input
      el.searchInput.classList.toggle('invalid', opts.regex && e.status === 400);
      el.searchMeta.classList.add('error');
      el.searchMeta.textContent = e.message;
      el.searchResults.innerHTML = '';
    }
  }

  function describeSearchMeta(data) {
    const parts = [`共 ${data.count} 处匹配${data.truncated ? '（已截断）' : ''}`];
    if (data.files != null) parts.push(`扫描 ${data.scanned}/${data.files} 个文件`);
    if (data.timedOut) parts.push(`${data.timedOut} 个文件因正则超时被跳过`);
    if (data.elapsed != null) parts.push(`${data.elapsed}ms`);
    return parts.join(' · ');
  }

  /**
   * Preview line with the matches marked, built from the offsets the server
   * computed. The client cannot re-derive them itself in regex mode, and doing
   * it with innerHTML would put file content into markup.
   */
  function searchPreviewNode(hit) {
    const frag = document.createDocumentFragment();
    const text = String(hit.preview || '');
    let at = 0;
    for (const span of Array.isArray(hit.ranges) ? hit.ranges : []) {
      const start = Number(span[0]);
      const len = Number(span[1]);
      if (!Number.isFinite(start) || !Number.isFinite(len) || len <= 0 || start < at) continue;
      frag.appendChild(document.createTextNode(text.slice(at, start)));
      const mark = document.createElement('mark');
      mark.textContent = text.slice(start, start + len);
      frag.appendChild(mark);
      at = start + len;
    }
    frag.appendChild(document.createTextNode(text.slice(at)));
    return frag;
  }

  function renderSearchResults(results) {
    el.searchResults.innerHTML = '';
    if (!results.length) {
      el.searchResults.innerHTML =
        '<div style="padding:12px;color:var(--fg-muted);font-size:12px;">无结果</div>';
      return;
    }
    const byFile = new Map();
    for (const r of results) {
      if (!byFile.has(r.path)) byFile.set(r.path, []);
      byFile.get(r.path).push(r);
    }
    for (const [path, hits] of byFile) {
      const head = document.createElement('div');
      head.className = 'search-file';
      head.textContent = path;
      el.searchResults.appendChild(head);
      for (const hit of hits) {
        const row = document.createElement('div');
        row.className = 'search-hit';
        const ln = document.createElement('span');
        ln.className = 'ln';
        ln.textContent = hit.line;
        row.appendChild(ln);
        row.appendChild(searchPreviewNode(hit));
        row.title = `${hit.path}:${hit.line}:${hit.column}`;
        row.addEventListener('click', () => openSearchHit(hit));
        el.searchResults.appendChild(row);
      }
    }
  }

  /** 0-based offset of a 1-based line/column pair, or -1 when out of range */
  function offsetOfLineColumn(text, line, column) {
    const lines = String(text).split('\n');
    if (!(line >= 1) || line > lines.length) return -1;
    let at = 0;
    for (let i = 0; i < line - 1; i++) at += lines[i].length + 1;
    return at + Math.max(0, (Number(column) || 1) - 1);
  }

  /**
   * The editor mounts asynchronously (vditor calls `after` once the document is
   * laid out), so anything that needs the rendered DOM has to wait for it.
   */
  function whenPaneRendered(pane, fn, tries = 40) {
    if (!pane) return;
    if (pane.plainEl || (pane.vditor && pane.host && pane.host.querySelector('pre.vditor-reset'))) {
      fn();
      return;
    }
    if (tries <= 0) return;
    setTimeout(() => whenPaneRendered(pane, fn, tries - 1), 50);
  }

  /**
   * Nth occurrence of `needle` in the rendered text as a Range.
   * Markdown offsets do not survive rendering (syntax markers and link targets
   * never reach the DOM), which is why the server counts occurrences of the
   * matched text: that count is the only thing both views agree on. When even
   * that fails — the text is inside a URL, say — fall back to the first hit
   * rather than leaving the reader with no idea where the match was.
   */
  function rangeOfOccurrence(map, needle, occ, caseSensitive) {
    const term = caseSensitive ? String(needle || '') : String(needle || '').toLowerCase();
    if (!term) return null;
    const text = caseSensitive ? map.text : map.text.toLowerCase();
    let at = -1;
    let found = -1;
    for (let i = 0, want = Math.max(0, Number(occ) || 0); i <= want; i++) {
      found = text.indexOf(term, at + 1);
      if (found === -1) break;
      at = found;
    }
    if (found === -1) found = text.indexOf(term);
    if (found === -1) return null;
    return rangeFromTextMap(map, found, found + term.length);
  }

  const SEARCH_HL = 'md-search-hit';
  let searchFlashTimer = null;

  /**
   * Mark the jumped-to match briefly. The Custom Highlight API decorates a
   * Range without inserting a node, so the document the editor serializes is
   * untouched; the fallback box lives on .pane, outside the contenteditable,
   * for the same reason.
   */
  function flashRange(pane, range) {
    if (supportsHighlights()) {
      CSS.highlights.set(SEARCH_HL, new Highlight(range));
      clearTimeout(searchFlashTimer);
      searchFlashTimer = setTimeout(() => CSS.highlights.delete(SEARCH_HL), 2400);
      return;
    }
    const root = pane.root;
    if (!root) return;
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const rootRect = root.getBoundingClientRect();
    const box = document.createElement('div');
    box.className = 'reveal-flash';
    box.style.left = `${Math.round(rect.left - rootRect.left)}px`;
    box.style.top = `${Math.round(rect.top - rootRect.top)}px`;
    box.style.width = `${Math.round(rect.width)}px`;
    box.style.height = `${Math.round(rect.height)}px`;
    root.appendChild(box);
    setTimeout(() => box.remove(), 1700);
  }

  function revealSearchHit(pane, hit) {
    if (pane.plainEl) {
      const value = pane.plainEl.value;
      const start = offsetOfLineColumn(value, hit.line, hit.column);
      if (start < 0) return;
      const end = Math.min(value.length, start + String(hit.match || '').length);
      selectInTextarea(pane.plainEl, start, end);
      return;
    }
    const map = paneTextMap(pane);
    if (!map) return;
    const range = rangeOfOccurrence(map, hit.match, hit.occ, hit.caseSensitive);
    if (!range) {
      showToast(`已打开「${hit.path}」，但没能在页面中定位第 ${hit.line} 行的匹配`, 'warn');
      return;
    }
    scrollRangeIntoView(pane, range);
    if (supportsHighlights()) flashRange(pane, range);
    // The box has to be placed after the smooth scroll settles, or it lands
    // where the match used to be.
    else setTimeout(() => flashRange(pane, range), 380);
  }

  async function openSearchHit(hit) {
    closeSearchOverlay();
    try {
      await openFile(hit.path, { paneId: state.activePaneId });
    } catch (e) {
      showToast(`无法打开 ${hit.path}：${e.message}`, 'error');
      return;
    }
    const pane = getActivePane();
    if (!pane || pane.activePath !== hit.path) return;
    whenPaneRendered(pane, () => revealSearchHit(pane, hit));
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // ───────── Create / rename / delete ─────────
  function promptName(title, initial = '') {
    return new Promise((resolve) => {
      el.promptTitle.textContent = title;
      el.promptInput.value = initial;
      el.promptModal.hidden = false;
      el.promptInput.focus();
      el.promptInput.select();
      const cleanup = (val) => {
        el.promptModal.hidden = true;
        $('#prompt-ok').removeEventListener('click', onOk);
        $('#prompt-cancel').removeEventListener('click', onCancel);
        el.promptInput.removeEventListener('keydown', onKey);
        resolve(val);
      };
      const onOk = () => cleanup(el.promptInput.value.trim());
      const onCancel = () => cleanup(null);
      const onKey = (e) => {
        if (e.key === 'Enter') onOk();
        if (e.key === 'Escape') onCancel();
      };
      $('#prompt-ok').addEventListener('click', onOk);
      $('#prompt-cancel').addEventListener('click', onCancel);
      el.promptInput.addEventListener('keydown', onKey);
    });
  }

  async function createFile(baseDir = '') {
    if (!state.workspace) return;
    const name = await promptName('新建文件', 'untitled.md');
    if (!name) return;
    const rel = baseDir ? `${baseDir}/${name}` : name;
    state.suppressFs = true;
    try {
      const title = name.replace(/\.md$/i, '');
      await api('/api/file', {
        method: 'POST',
        body: JSON.stringify({
          path: rel,
          content: `# ${title}\n\n`,
          type: 'file',
        }),
      });
      if (baseDir) state.expanded.add(baseDir);
      await refreshTree();
      await openFile(rel);
    } catch (e) {
      showToast(`新建文件失败：${e.message}`, 'error', 5000);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
    }
  }

  async function createFolder(baseDir = '') {
    if (!state.workspace) return;
    const name = await promptName('新建文件夹', 'new-folder');
    if (!name) return;
    const rel = baseDir ? `${baseDir}/${name}` : name;
    state.suppressFs = true;
    try {
      await api('/api/file', {
        method: 'POST',
        body: JSON.stringify({ path: rel, type: 'dir' }),
      });
      if (baseDir) state.expanded.add(baseDir);
      state.expanded.add(rel);
      await refreshTree();
    } catch (e) {
      showToast(`新建文件夹失败：${e.message}`, 'error', 5000);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
    }
  }

  /**
   * Rewrite every piece of state keyed by path after a rename or a move,
   * including the children of a renamed / moved directory — that omission was
   * P0-7, where a later save recreated the old directory tree.
   *
   * Crash drafts are keyed by path too, and the ones that matter most belong to
   * files that are NOT open (that is the whole point of a crash draft), so they
   * are migrated by key prefix rather than through state.docs.
   */
  async function remapPaths(oldPath, newPath) {
    const moved = (p) =>
      p === oldPath
        ? newPath
        : p.startsWith(oldPath + '/')
          ? newPath + p.slice(oldPath.length)
          : null;

    for (const key of [...state.docs.keys()]) {
      const np = moved(key);
      if (!np) continue;
      const doc = state.docs.get(key);
      state.docs.delete(key);
      doc.path = np;
      doc.name = np.includes('/') ? np.slice(np.lastIndexOf('/') + 1) : np;
      state.docs.set(np, doc);
    }
    for (const pane of state.panes) {
      pane.tabs = pane.tabs.map((t) => moved(t) || t);
      if (pane.activePath) pane.activePath = moved(pane.activePath) || pane.activePath;
    }
    for (const map of [state.scroll, state.caret]) {
      for (const key of [...map.keys()]) {
        const np = moved(key);
        if (!np) continue;
        map.set(np, map.get(key));
        map.delete(key);
      }
    }
    for (const key of [...state.expanded]) {
      const np = moved(key);
      if (np) {
        state.expanded.delete(key);
        state.expanded.add(np);
      }
    }

    const prefix = `md-draft:${state.workspace || ''}:`;
    for (const rec of await listDrafts()) {
      if (!rec.key || !rec.key.startsWith(prefix)) continue;
      const np = moved(rec.key.slice(prefix.length));
      if (!np) continue;
      const { key, ...record } = rec;
      clearDraftRaw(key);
      writeDraftRaw(prefix + np, record);
    }
  }

  async function renameNode(node) {
    const newName = await promptName('重命名', node.name);
    if (!newName || newName === node.name) return;
    state.suppressFs = true;
    try {
      // Flush BEFORE the rename: rendered <img> srcs are absolute /api/raw URLs
      // and denormalizeAssetUrls relativises them against the doc's directory.
      // Once activePath points at the new directory those URLs would be
      // rewritten as ../oldDir/img.png — dead links. Flushing first captures
      // them correctly, and the editors are rebuilt afterwards.
      flushAllPanes();

      const res = await api('/api/rename', {
        method: 'POST',
        body: JSON.stringify({ path: node.path, newName }),
      });
      const affected = state.panes.filter(
        (p) =>
          p.activePath && (p.activePath === node.path || p.activePath.startsWith(node.path + '/'))
      );
      await remapPaths(node.path, res.path);

      // Rebuild editors for moved docs so image srcs resolve against the new dir
      for (const pane of affected) {
        const doc = state.docs.get(pane.activePath);
        if (doc) initVditor(pane, doc.content);
      }
      await refreshTree();
      renderAllTabs();
      updateStatus();
    } catch (e) {
      showToast(`重命名失败：${e.message}`, 'error', 5000);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
    }
  }

  async function deleteNode(node) {
    const canTrash =
      isDesktopApp() && typeof window.desktop.trashItem === 'function' && !!state.workspace;
    const ok = await askConfirm({
      title: node.type === 'dir' ? '删除文件夹' : '删除文件',
      lead: `删除「${node.name}」？`,
      detail: canTrash ? '会移动到系统回收站，可以从那里找回。' : '将直接从磁盘删除，无法撤销。',
      confirmLabel: canTrash ? '移到回收站' : '永久删除',
      danger: true,
    });
    if (!ok) return;
    state.suppressFs = true;
    try {
      let trashed = false;
      if (canTrash) {
        try {
          const root = state.workspace.replace(/[\\/]+$/, '');
          await window.desktop.trashItem(`${root}/${node.path}`);
          trashed = true;
        } catch {
          /* trash unavailable → fall back to hard delete below */
        }
      }
      if (!trashed) {
        await api('/api/file', {
          method: 'DELETE',
          body: JSON.stringify({ path: node.path }),
        });
      }
      for (const pane of state.panes) {
        const victims = pane.tabs.filter((t) => t === node.path || t.startsWith(node.path + '/'));
        for (const p of victims) {
          pane.tabs = pane.tabs.filter((t) => t !== p);
          const gone = state.docs.get(p);
          if (gone) {
            clearTimeout(gone.draftTimer);
            clearTimeout(gone.autosaveTimer);
          }
          state.docs.delete(p);
          clearDraft(p);
        }
        if (
          pane.activePath === node.path ||
          (pane.activePath && pane.activePath.startsWith(node.path + '/'))
        ) {
          pane.activePath = pane.tabs[0] || null;
          if (pane.activePath) {
            initVditor(pane, state.docs.get(pane.activePath)?.content || '');
          } else {
            showPaneEmpty(pane);
          }
        }
        renderPaneTabs(pane);
      }
      ensurePanesVisible();
      await refreshTree();
      updateStatus();
    } catch (e) {
      showToast(`删除失败：${e.message}`, 'error', 5000);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
    }
  }

  /** Workspace-relative path → OS path, using the separator of the host */
  function absPathOf(relPath) {
    if (!state.workspace) return relPath;
    const root = state.workspace.replace(/[\\/]+$/, '');
    const sep = root.includes('\\') ? '\\' : '/';
    const tail = String(relPath || '')
      .split('/')
      .filter(Boolean)
      .join(sep);
    return tail ? `${root}${sep}${tail}` : root;
  }

  async function copyText(text, label) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(`已复制${label}：${text}`);
    } catch (e) {
      showToast(`复制失败：${e.message}`, 'error');
    }
  }

  function copyPath(node, kind) {
    if (kind === 'relative') return copyText(node.path, '相对路径');
    return copyText(absPathOf(node.path), '路径');
  }

  async function revealNode(node) {
    if (!isDesktopApp() || typeof window.desktop.showItemInFolder !== 'function') {
      showToast('该功能需要在桌面版中使用', 'warn');
      return;
    }
    try {
      await window.desktop.showItemInFolder(absPathOf(node.path));
    } catch (e) {
      showToast(`打不开所在位置：${e.message}`, 'error');
    }
  }

  // ── Recent workspaces ──
  const RECENT_KEY = 'md-recent-workspaces';
  const RECENT_MAX = 8;

  /** Last path segment of a workspace root, for a short label */
  function workspaceLabelOf(root) {
    return (
      String(root || '')
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop() || String(root || '')
    );
  }

  function readRecentWorkspaces() {
    try {
      const raw = store.getItem(RECENT_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((p) => typeof p === 'string' && p) : [];
    } catch {
      return [];
    }
  }

  /** Most recent first, no duplicates, capped */
  function rememberWorkspace(root) {
    if (!root) return;
    const list = [root, ...readRecentWorkspaces().filter((p) => p !== root)].slice(0, RECENT_MAX);
    store.setItem(RECENT_KEY, JSON.stringify(list));
    renderRecentWorkspaces();
  }

  function forgetWorkspace(root) {
    store.setItem(RECENT_KEY, JSON.stringify(readRecentWorkspaces().filter((p) => p !== root)));
    renderRecentWorkspaces();
  }

  function renderRecentWorkspaces() {
    const host = $('#recent-list');
    if (!host) return;
    const list = readRecentWorkspaces();
    host.innerHTML = '';
    const wrap = $('#recent-wrap');
    if (wrap) wrap.hidden = !list.length;
    for (const root of list) {
      const row = document.createElement('div');
      row.className = 'recent-item';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'recent-open';
      const name = workspaceLabelOf(root);
      const strong = document.createElement('span');
      strong.className = 'recent-name';
      strong.textContent = name;
      const dim = document.createElement('span');
      dim.className = 'recent-path';
      dim.textContent = root;
      open.appendChild(strong);
      open.appendChild(dim);
      open.title = root;
      open.addEventListener('click', () => confirmOpenFolder(root));
      const drop = document.createElement('button');
      drop.type = 'button';
      drop.className = 'recent-forget';
      drop.title = '从列表中移除';
      drop.textContent = '×';
      drop.addEventListener('click', (e) => {
        e.stopPropagation();
        forgetWorkspace(root);
      });
      row.appendChild(open);
      row.appendChild(drop);
      host.appendChild(row);
    }
  }

  // ───────── Context / folder modal ─────────
  function showContextMenu(x, y, node) {
    state.contextTarget = node;
    const menu = el.contextMenu;
    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const rect = menu.getBoundingClientRect();
    menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
    menu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + 'px';
  }

  function hideContextMenu() {
    el.contextMenu.hidden = true;
    state.contextTarget = null;
  }

  let browsePath = '';

  function isDesktopApp() {
    return typeof window.desktop !== 'undefined' && window.desktop?.isElectron;
  }

  async function openFolderModal() {
    // Electron: native folder picker (faster / more familiar)
    if (isDesktopApp() && typeof window.desktop.pickFolder === 'function') {
      try {
        const folder = await window.desktop.pickFolder();
        if (folder) await confirmOpenFolder(folder);
      } catch (e) {
        console.error(e);
        showToast(`打开文件夹失败：${e.message || e}`, 'error', 5000);
      }
      return;
    }

    el.folderModal.hidden = false;
    el.folderPathInput.value = state.workspace || store.getItem('md-last-workspace') || '';
    try {
      const { drives } = await api('/api/drives');
      el.driveList.innerHTML = '';
      for (const d of drives) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'drive-chip';
        chip.textContent = d;
        chip.addEventListener('click', () => loadBrowse(d));
        el.driveList.appendChild(chip);
      }
      const start = el.folderPathInput.value || (drives && drives[0]) || 'C:\\';
      await loadBrowse(start);
    } catch (e) {
      console.error(e);
    }
    el.folderPathInput.focus();
  }

  async function openSingleFile() {
    if (!isDesktopApp() || typeof window.desktop.pickFile !== 'function') {
      showToast('打开单个文件需要在桌面版中使用；浏览器版请打开文件夹', 'warn');
      return;
    }
    try {
      const file = await window.desktop.pickFile();
      if (file) await openExternalFile(file);
    } catch (e) {
      showToast(`打开文件失败：${e.message || e}`, 'error', 5000);
    }
  }

  /**
   * The one 打开 entry point: a combined dialog picks either a folder or a
   * file and this routes by kind. Browser builds fall back to the folder modal.
   */
  async function openAnything() {
    if (!isDesktopApp() || typeof window.desktop.pickPath !== 'function') {
      openFolderModal();
      return;
    }
    try {
      const picked = await window.desktop.pickPath();
      if (!picked) return;
      if (picked.kind === 'dir') await confirmOpenFolder(picked.path);
      else await openExternalFile(picked.path);
    } catch (e) {
      showToast(`打开失败：${e.message || e}`, 'error', 5000);
    }
  }

  function closeFolderModal() {
    el.folderModal.hidden = true;
  }

  async function loadBrowse(dirPath) {
    try {
      const data = await api(`/api/browse?path=${encodeURIComponent(dirPath)}`);
      browsePath = data.path;
      el.browsePath.textContent = data.path;
      el.folderPathInput.value = data.path;
      el.browseList.innerHTML = '';
      for (const d of data.dirs) {
        const item = document.createElement('div');
        item.className = 'browse-item';
        item.innerHTML = `<span class="folder-icon">📁</span><span>${escapeHtml(d.name)}</span>`;
        item.addEventListener('click', () => loadBrowse(d.path));
        item.addEventListener('dblclick', () => confirmOpenFolder(d.path));
        el.browseList.appendChild(item);
      }
      if (!data.dirs.length) {
        el.browseList.innerHTML =
          '<div style="padding:12px;color:var(--fg-muted);font-size:12px;">无子文件夹</div>';
      }
    } catch (e) {
      showToast(`无法列出目录：${e.message}`, 'error', 5000);
    }
  }

  async function confirmOpenFolder(path) {
    try {
      await openWorkspace(path);
      closeFolderModal();
    } catch (e) {
      showToast(`无法打开文件夹：${e.message}`, 'error', 5000);
    }
  }

  // ───────── Status / UI chrome ─────────
  function updateStatus() {
    const doc = getActiveDoc();
    // Every tab / pane / activation change ends up here, so it is the one hook
    // the session snapshot needs. The write itself is debounced and skipped
    // when the layout did not actually change (typing lands here too).
    scheduleSessionSave();
    if (el.statusPanes) el.statusPanes.textContent = `${state.panes.length}`;
    if (!doc) {
      el.statusPath.textContent = state.workspace || '';
      el.statusDirty.textContent = '';
      el.statusWords.textContent = '';
      if (el.windowTitle) el.windowTitle.textContent = '';
      if (el.dirtyDot) el.dirtyDot.hidden = true;
      el.statusBar?.classList.remove('has-dirty');
      if (el.btnSave) el.btnSave.disabled = true;
      document.title = 'Markdown';
      return;
    }
    el.statusPath.textContent = doc.path;
    if (el.statusEncoding) {
      // Say something only when it is worth saying
      const notes = [];
      if (doc.encoding && doc.encoding !== 'utf8') notes.push(doc.encoding.toUpperCase());
      if (doc.mediaKind)
        notes.push(
          `${doc.mediaKind === 'image' ? '图片' : doc.mediaKind === 'video' ? '视频' : '音频'} · ${formatBytes(doc.size)}`
        );
      if (isMarkdownPath(doc.path) && tooBigForRichEdit(doc, doc.content)) notes.push('纯文本模式');
      if (doc.autosavePaused && doc.autosaveRisk) notes.push('自动保存待确认');
      el.statusEncoding.textContent = notes.join(' · ');
      el.statusEncoding.hidden = !notes.length;
    }
    const dirty = isDirty(doc);
    el.statusDirty.textContent = dirty ? '未保存' : '';
    // Word count is refreshed by updateWordCount on the flush cycle — doing it
    // here would rescan the whole document on every keystroke.
    if (doc.mediaKind) el.statusWords.textContent = formatBytes(doc.size);
    else if (!el.statusWords.textContent) el.statusWords.textContent = `${countChars(doc.content)} 字`;
    if (el.windowTitle) el.windowTitle.textContent = doc.name;
    if (el.dirtyDot) el.dirtyDot.hidden = !dirty;
    el.statusBar?.classList.toggle('has-dirty', dirty);
    if (el.btnSave) el.btnSave.disabled = !dirty;
    document.title = `${dirty ? '• ' : ''}${doc.name}`;
  }

  function toggleSidebar() {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    store.setItem('md-sidebar', state.sidebarCollapsed ? '1' : '0');
    applyChromeVisibility();
  }

  function setupColumnResizer(resizerSel, panelSel, cssVar, storageKey, minW, maxW) {
    const resizer = $(resizerSel);
    const panel = $(panelSel);
    if (!resizer || !panel) return;
    let dragging = false;
    resizer.addEventListener('mousedown', (e) => {
      dragging = true;
      resizer.classList.add('dragging');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const left = panel.getBoundingClientRect().left;
      const w = Math.min(maxW, Math.max(minW, e.clientX - left));
      document.documentElement.style.setProperty(cssVar, w + 'px');
      store.setItem(storageKey, String(w));
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove('dragging');
    });
    const saved = store.getItem(storageKey);
    if (saved) document.documentElement.style.setProperty(cssVar, saved + 'px');
  }

  function setupSidebarResizer() {
    setupColumnResizer('#sidebar-resizer', '#sidebar', '--sidebar-width', 'md-sidebar-w', 160, 420);
  }

  function setupWindowControls() {
    if (!isDesktopApp()) return;
    document.body.classList.add('is-electron');
    if (el.winControls) el.winControls.hidden = false;

    const maxBtn = $('#win-max');
    const setMaxIcon = (maximized) => {
      if (!maxBtn) return;
      maxBtn.innerHTML = maximized
        ? '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M3 1.5h5.5v5.5H3z" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M1.5 3.5h5.5v5.5H1.5z" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>'
        : '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
      maxBtn.title = maximized ? '还原' : '最大化';
    };

    const bindWin = (id, fn) => {
      const node = $(id);
      if (!node) return;
      // mousedown: more reliable under frameless -webkit-app-region
      const run = (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          fn();
        } catch (err) {
          console.error(err);
        }
      };
      node.addEventListener('mousedown', run);
      node.addEventListener('click', run);
    };

    bindWin('#win-min', () => window.desktop.minimize());
    bindWin('#win-max', async () => {
      try {
        const maximized = await window.desktop.maximize();
        setMaxIcon(maximized);
      } catch (err) {
        console.error(err);
      }
    });
    bindWin('#win-close', () => {
      window.desktop.close();
    });

    window.desktop
      .isMaximized?.()
      .then(setMaxIcon)
      .catch(() => {});
    window.desktop.onMaximizeChanged?.(setMaxIcon);
  }

  function runCommand(cmd) {
    switch (cmd) {
      case 'open-folder':
        openFolderModal();
        break;
      case 'new-file':
        if (state.workspace) createFile('');
        break;
      case 'save':
        saveActive();
        break;
      case 'split':
        splitRight();
        break;
      case 'toggle-sidebar':
        toggleSidebar();
        break;
      case 'toggle-outline':
        toggleOutlinePanel();
        break;
      case 'toggle-search':
        openSearchOverlay();
        break;
      case 'find':
        openFindPanel(false);
        break;
      case 'replace':
        openFindPanel(true);
        break;
      case 'toggle-theme':
        transitionTheme(state.theme === 'dark' ? 'light' : 'dark');
        break;
      case 'export-pdf':
        exportAs('pdf');
        break;
      case 'export-docx':
        exportAs('docx');
        break;
      case 'export-html':
        exportAs('html');
        break;
      case 'export-md':
        exportAs('md');
        break;
      case 'copy-rich':
        copyRendered('rich');
        break;
      case 'copy-wechat':
        copyRendered('wechat');
        break;
      case 'settings':
        openSettings();
        break;
      case 'history':
        openHistory();
        break;
      case 'palette':
        openPalette();
        break;
      case 'zoom-in':
        stepZoom(1);
        break;
      case 'zoom-out':
        stepZoom(-1);
        break;
      case 'zoom-reset':
        stepZoom(0);
        break;
      default:
        break;
    }
  }

  // ───────── Quick open (Ctrl+P) ─────────
  const quick = { items: [], index: 0, open: false };

  function flattenFiles(nodes, acc = []) {
    for (const n of nodes) {
      if (n.type === 'dir') flattenFiles(n.children || [], acc);
      else acc.push(n);
    }
    return acc;
  }

  /**
   * Subsequence match, the way editors' file switchers behave: "apjs" finds
   * "app.js". Score prefers matches in the file name and tight runs.
   */
  function fuzzyScore(text, query) {
    if (!query) return 0;
    const hay = text.toLowerCase();
    const needle = query.toLowerCase();
    let score = 0;
    let from = 0;
    let last = -2;
    const nameStart = hay.lastIndexOf('/') + 1;
    for (const ch of needle) {
      const at = hay.indexOf(ch, from);
      if (at === -1) return -1;
      if (at === last + 1) score += 6; // consecutive
      if (at >= nameStart) score += 4; // in the file name, not the folders
      if (at === nameStart || hay[at - 1] === '/' || hay[at - 1] === '-' || hay[at - 1] === '_') {
        score += 3; // word boundary
      }
      last = at;
      from = at + 1;
    }
    return score - text.length * 0.05;
  }

  function renderQuickOpen() {
    const list = $('#quickopen-list');
    if (!list) return;
    list.innerHTML = '';
    if (!quick.items.length) {
      list.innerHTML = '<div class="quickopen-empty">无匹配文件</div>';
      return;
    }
    quick.items.forEach((item, i) => {
      const row = document.createElement('div');
      row.className = 'quickopen-item' + (i === quick.index ? ' active' : '');
      const dir = item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : '';
      row.innerHTML =
        `<span class="qo-name">${escapeHtml(item.name)}</span>` +
        (dir ? `<span class="qo-dir">${escapeHtml(dir)}</span>` : '');
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        chooseQuickOpen(i);
      });
      list.appendChild(row);
    });
    list.querySelector('.quickopen-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  function updateQuickOpen() {
    const input = $('#quickopen-input');
    const q = (input?.value || '').trim();
    const all = flattenFiles(state.tree);
    quick.items = (
      q
        ? all
            .map((n) => ({ n, s: fuzzyScore(n.path, q) }))
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s)
            .map((x) => x.n)
        : all
    ).slice(0, 40);
    quick.index = 0;
    renderQuickOpen();
  }

  function openQuickOpen() {
    if (!state.workspace) {
      showToast('请先打开文件夹', 'warn');
      return;
    }
    const overlay = $('#quickopen-overlay');
    const input = $('#quickopen-input');
    if (!overlay || !input) return;
    quick.open = true;
    overlay.hidden = false;
    input.value = '';
    updateQuickOpen();
    input.focus();
  }

  function closeQuickOpen() {
    quick.open = false;
    const overlay = $('#quickopen-overlay');
    if (overlay) overlay.hidden = true;
  }

  function chooseQuickOpen(i) {
    const item = quick.items[i != null ? i : quick.index];
    closeQuickOpen();
    if (item) openFile(item.path).catch((e) => showToast(e.message, 'error'));
  }

  // ───────── Find / replace inside the document (Ctrl+F, Ctrl+H) ─────────
  /**
   * Matching and replacing run on the markdown buffer, never on the WYSIWYG
   * DOM: Vditor owns that tree and splicing text nodes into it is exactly how
   * a document gets silently corrupted. Highlighting the rendered text is a
   * separate, read-only pass (paintFindMatches) that may be imprecise.
   */
  const docFind = {
    open: false,
    replaceOpen: false,
    paneId: null,
    path: null,
    source: '', // text the cached offsets were computed against
    matches: [],
    index: -1,
    error: '',
  };

  const FIND_HL = 'md-find';
  const FIND_HL_CURRENT = 'md-find-current';
  const FIND_MAX_MATCHES = 20000;
  /**
   * `\b` only treats [A-Za-z0-9_] as word characters, so "全词匹配" would never
   * match Chinese text. Approximate a word character across the BMP instead.
   */
  const FIND_WORD_CH =
    '[0-9A-Za-z_\\u00aa\\u00b5\\u00ba\\u00c0-\\u02af\\u0370-\\u1fff' +
    '\\u2c00-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\ufffd]';

  function findQuery() {
    return el.findInput ? el.findInput.value : '';
  }

  /** Live editor text; serializes only when the buffer trails the editor */
  function findSourceText(pane) {
    if (!pane || !pane.activePath) return null;
    const doc = state.docs.get(pane.activePath);
    if (doc && !doc.inputDirty) return doc.content;
    const md = markdownFromPane(pane);
    if (typeof md === 'string') {
      if (doc) {
        doc.content = md;
        doc.inputDirty = false;
      }
      return md;
    }
    return doc ? doc.content : null;
  }

  /** Throws SyntaxError for an invalid user regex — callers surface it in the UI */
  function buildFindRegex() {
    const query = findQuery();
    if (!query) return null;
    let body = el.findRegex && el.findRegex.checked ? query : escapeRegExp(query);
    if (el.findWord && el.findWord.checked) {
      body = `(?<!${FIND_WORD_CH})(?:${body})(?!${FIND_WORD_CH})`;
    }
    return new RegExp(body, el.findCase && el.findCase.checked ? 'g' : 'gi');
  }

  function collectMatches(text, re) {
    const out = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      out.push({ start: m.index, end: m.index + m[0].length, groups: m.slice() });
      // A zero-width pattern (`\b`, `a*`) never advances lastIndex by itself
      if (m[0].length === 0) re.lastIndex += 1;
      if (out.length >= FIND_MAX_MATCHES) break;
    }
    return out;
  }

  function refreshFind({ index = 0, reveal = false } = {}) {
    const pane = getActivePane();
    docFind.paneId = pane ? pane.id : null;
    docFind.path = pane ? pane.activePath : null;
    const text = findSourceText(pane);
    docFind.source = typeof text === 'string' ? text : '';
    docFind.error = '';
    let re = null;
    try {
      re = buildFindRegex();
    } catch {
      docFind.error = '正则表达式无效';
    }
    docFind.matches = re && typeof text === 'string' ? collectMatches(text, re) : [];
    docFind.index = docFind.matches.length
      ? Math.min(Math.max(index, 0), docFind.matches.length - 1)
      : -1;
    renderFindStatus();
    if (reveal) revealFindMatch();
    else paintFindMatches(false);
  }

  /** Recompute when the pane or its text moved out from under the cached hits */
  function syncFindSource() {
    const pane = getActivePane();
    const text = findSourceText(pane);
    if (
      !pane ||
      pane.id !== docFind.paneId ||
      pane.activePath !== docFind.path ||
      text !== docFind.source
    ) {
      refreshFind({ index: Math.max(docFind.index, 0) });
      return true;
    }
    return false;
  }

  function renderFindStatus() {
    if (el.findInput) el.findInput.classList.toggle('invalid', !!docFind.error);
    const none = !docFind.matches.length;
    ['#find-prev', '#find-next', '#find-replace-one', '#find-replace-all'].forEach((sel) => {
      const btn = $(sel);
      if (btn) btn.disabled = none;
    });
    if (!el.findCount) return;
    if (docFind.error) {
      el.findCount.textContent = docFind.error;
    } else if (!findQuery()) {
      el.findCount.textContent = '';
    } else if (none) {
      el.findCount.textContent = '无结果';
    } else {
      const capped = docFind.matches.length >= FIND_MAX_MATCHES ? '+' : '';
      el.findCount.textContent = `第 ${docFind.index + 1} / 共 ${docFind.matches.length}${capped} 个`;
    }
  }

  function stepFind(delta) {
    if (!docFind.open) return;
    syncFindSource();
    if (!docFind.matches.length) return;
    docFind.index = (docFind.index + delta + docFind.matches.length) % docFind.matches.length;
    renderFindStatus();
    revealFindMatch();
  }

  function revealFindMatch() {
    const pane = getPane(docFind.paneId) || getActivePane();
    const match = docFind.matches[docFind.index];
    if (!pane || !match) {
      paintFindMatches(false);
      return;
    }
    // Plain text files map 1:1 onto the textarea — real selection, exact scroll
    if (pane.plainEl) {
      selectInTextarea(pane.plainEl, match.start, match.end);
      return;
    }
    paintFindMatches(true);
  }

  function selectInTextarea(ta, start, end) {
    // A textarea only scrolls to its selection while focused; bounce focus
    // through it and hand it straight back so Enter keeps stepping matches.
    const previous = document.activeElement;
    ta.focus();
    ta.setSelectionRange(start, end);
    // .plain-editor is `white-space: pre`, so one source line is one visual row
    const cs = getComputedStyle(ta);
    const lineHeight = parseFloat(cs.lineHeight) || 20;
    const padTop = parseFloat(cs.paddingTop) || 0;
    const line = ta.value.slice(0, start).split('\n').length - 1;
    ta.scrollTop = Math.max(0, padTop + line * lineHeight - ta.clientHeight / 2);
    if (previous && previous !== ta && typeof previous.focus === 'function') previous.focus();
  }

  // Chrome the editor injects: counting its text would shift every offset
  const FIND_SKIP_SEL =
    '.vditor-wysiwyg__preview, .vditor-panel, .vditor-hint, .vditor-tip,' +
    ' .vditor-toolbar, .vditor-outline, .md-code-copy, script, style';

  /** Rendered text of a pane's editable area plus a text-node offset map */
  function paneTextMap(pane) {
    const root = pane.host && pane.host.querySelector('.vditor-wysiwyg, .vditor-ir, .vditor-sv');
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (parent && parent.closest(FIND_SKIP_SEL)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    const parts = [];
    let len = 0;
    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue;
      nodes.push({ node, start: len, end: len + text.length });
      parts.push(text);
      len += text.length;
    }
    return { root, text: parts.join(''), nodes };
  }

  function rangeFromTextMap(map, start, end) {
    let from = null;
    let to = null;
    for (const n of map.nodes) {
      if (!from && start >= n.start && start < n.end) {
        from = { node: n.node, offset: start - n.start };
      }
      if (!to && end > n.start && end <= n.end) to = { node: n.node, offset: end - n.start };
      if (from && to) break;
    }
    if (!from || !to) return null;
    const range = document.createRange();
    try {
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
    } catch {
      return null;
    }
    return range;
  }

  function supportsHighlights() {
    return typeof Highlight === 'function' && typeof CSS !== 'undefined' && !!CSS.highlights;
  }

  function clearFindHighlights() {
    if (!supportsHighlights()) return;
    CSS.highlights.delete(FIND_HL);
    CSS.highlights.delete(FIND_HL_CURRENT);
  }

  /**
   * Best-effort highlight for the WYSIWYG editor. Markdown offsets do not map
   * onto rendered text (syntax markers and link targets never reach the DOM),
   * so the same pattern is re-run over the rendered text and painted with the
   * CSS Custom Highlight API. That API decorates ranges without touching the
   * DOM, so a mismatch can only ever look wrong — it can never damage content.
   */
  function paintFindMatches(reveal) {
    clearFindHighlights();
    const pane = getPane(docFind.paneId) || getActivePane();
    if (!docFind.open || !pane || pane.plainEl || !docFind.matches.length) return;
    const map = paneTextMap(pane);
    if (!map) return;
    let re;
    try {
      re = buildFindRegex();
    } catch {
      return;
    }
    if (!re) return;
    const hits = collectMatches(map.text, re);
    if (!hits.length) return;
    // Index alignment only holds when both views agree on the match count
    const current =
      hits.length === docFind.matches.length
        ? docFind.index
        : Math.min(Math.max(docFind.index, 0), hits.length - 1);
    let currentRange = null;
    if (supportsHighlights()) {
      const others = new Highlight();
      hits.forEach((hit, i) => {
        const range = rangeFromTextMap(map, hit.start, hit.end);
        if (!range) return;
        if (i === current) currentRange = range;
        else others.add(range);
      });
      if (others.size) CSS.highlights.set(FIND_HL, others);
      if (currentRange) CSS.highlights.set(FIND_HL_CURRENT, new Highlight(currentRange));
    } else if (reveal) {
      currentRange = rangeFromTextMap(map, hits[current].start, hits[current].end);
    }
    if (reveal && currentRange) scrollRangeIntoView(pane, currentRange);
  }

  function scrollRangeIntoView(pane, range) {
    const host = pane.host;
    const rect = range.getBoundingClientRect();
    if (!host || (!rect.height && !rect.width)) {
      const node = range.startContainer;
      const box = node.nodeType === 1 ? node : node.parentElement;
      if (box) box.scrollIntoView({ block: 'center' });
      return;
    }
    const hostRect = host.getBoundingClientRect();
    const top = host.scrollTop + (rect.top - hostRect.top) - host.clientHeight / 2;
    host.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  /** $$ / $& / $1…$99 like String.replace — regex mode only */
  function expandReplacement(template, groups) {
    return String(template).replace(/\$(\$|&|\d{1,2})/g, (all, token) => {
      if (token === '$') return '$';
      if (token === '&') return groups[0] || '';
      const n = Number(token);
      if (n > 0 && n < groups.length) return groups[n] == null ? '' : groups[n];
      // "$12" with only 3 groups means group 1 followed by a literal "2"
      const first = Number(token[0]);
      if (token.length === 2 && first > 0 && first < groups.length) {
        return (groups[first] == null ? '' : groups[first]) + token[1];
      }
      return all;
    });
  }

  function replacementFor(match) {
    const raw = el.findReplaceInput ? el.findReplaceInput.value : '';
    return el.findRegex && el.findRegex.checked ? expandReplacement(raw, match.groups) : raw;
  }

  /** Write a new buffer through the normal dirty pipeline (draft + autosave) */
  function applyFindEdit(pane, next) {
    const doc = pane.activePath ? state.docs.get(pane.activePath) : null;
    if (!doc) return false;
    doc.content = next;
    // The buffer was just written directly — there is nothing pending to flush
    doc.inputDirty = false;
    if (!setPaneContent(pane, next)) return false;
    markDocChanged(pane, doc);
    // setValue() re-renders the document: image srcs and the copy buttons must
    // be re-applied, exactly like the editor's own input/after hooks do.
    if (pane.vditor) {
      fixRenderedImages(pane);
      attachCodeCopyButtons(pane);
    }
    return true;
  }

  function afterFindEdit(pane, index) {
    // Vditor re-serializes whatever setValue() was handed, so read the buffer
    // back before recomputing offsets instead of trusting our own string.
    requestAnimationFrame(() => {
      if (pane.vditor && pane.activePath) {
        const doc = state.docs.get(pane.activePath);
        const md = markdownFromPane(pane);
        if (doc && typeof md === 'string') {
          doc.content = md;
          doc.inputDirty = false;
        }
      }
      refreshFind({ index, reveal: true });
      if (el.findInput) el.findInput.focus();
    });
  }

  /** Refuse to splice by stale offsets: re-scan and make the user press again */
  function findOffsetsStillValid(pane) {
    if (findSourceText(pane) === docFind.source) return true;
    refreshFind({ index: Math.max(docFind.index, 0) });
    showToast('文档已变化，已重新定位匹配项', 'warn');
    return false;
  }

  function findTargetPane() {
    const pane = getActivePane();
    if (!pane || !pane.activePath) return null;
    if (pane.id !== docFind.paneId || pane.activePath !== docFind.path) {
      refreshFind({ reveal: true });
      return null;
    }
    return pane;
  }

  /*
   * Replace splices raw text into the markdown source and hands the result to
   * setValue(), which parses it — so unlike typing or pasting (where the editor
   * normalizes `|` inside a table before it ever becomes markdown) a
   * replacement can build markdown that means something else. Replacing "AAA"
   * with "a|b" in `| AAA | 2 |` yields `| a|b | 2 |`, which parses as three
   * cells in a two-column table: the "2" is dropped on the spot, silently.
   *
   * So the round-trip check has to happen here, before the string is applied —
   * at save time the damage is already baked in and looks perfectly stable.
   */
  async function confirmFindEdit(pane, next) {
    const doc = pane.activePath ? state.docs.get(pane.activePath) : null;
    if (!doc || !isMarkdownPath(doc.path)) return true;
    const report = roundTripReport(next);
    if (!report) return true;
    const lead =
      '这次替换会改变文档结构' + (report.lost > 0 ? `，大约 ${report.lost} 个字符会消失。` : '。');
    return (
      (await askRoundTripRisk(report, {
        lead,
        title: '替换会改变文档内容',
        confirmLabel: '仍然替换',
      })) === 'ok'
    );
  }

  async function replaceCurrentMatch() {
    const pane = findTargetPane();
    if (!pane || !findOffsetsStillValid(pane)) return;
    const match = docFind.matches[docFind.index];
    if (!match) return;
    const next =
      docFind.source.slice(0, match.start) +
      replacementFor(match) +
      docFind.source.slice(match.end);
    // Replacing text with itself: skip the full re-render, just move on
    if (next === docFind.source) {
      stepFind(1);
      return;
    }
    if (!(await confirmFindEdit(pane, next))) return;
    // The prompt is async: the document may have moved on while it was up.
    if (!findOffsetsStillValid(pane)) return;
    const at = docFind.index;
    if (!applyFindEdit(pane, next)) return;
    // land on whatever took this match's place, like other editors do
    afterFindEdit(pane, at);
  }

  async function replaceAllMatches() {
    const pane = findTargetPane();
    if (!pane || !findOffsetsStillValid(pane)) return;
    if (!docFind.matches.length) return;
    let out = '';
    let at = 0;
    for (const match of docFind.matches) {
      out += docFind.source.slice(at, match.start) + replacementFor(match);
      at = match.end;
    }
    out += docFind.source.slice(at);
    if (out === docFind.source) {
      showToast('替换结果与原文相同，未做修改');
      return;
    }
    if (!(await confirmFindEdit(pane, out))) return;
    if (!findOffsetsStillValid(pane)) return;
    if (!applyFindEdit(pane, out)) return;
    afterFindEdit(pane, 0);
  }
  /** Seed the query from a short single-line selection, like every editor does */
  function findSelectionSeed(pane) {
    if (!pane) return '';
    let text = '';
    if (pane.plainEl) {
      text = pane.plainEl.value.slice(pane.plainEl.selectionStart, pane.plainEl.selectionEnd);
    } else if (pane.host) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed && pane.host.contains(sel.anchorNode)) {
        text = sel.toString();
      }
    }
    return text && text.length <= 200 && !text.includes('\n') ? text : '';
  }

  function setFindReplaceVisible(on) {
    docFind.replaceOpen = !!on;
    if (el.findReplaceRow) el.findReplaceRow.hidden = !docFind.replaceOpen;
  }

  function openFindPanel(withReplace) {
    if (!el.findPanel || !el.findInput) return;
    const pane = getActivePane();
    if (!pane || !pane.activePath) {
      showToast('请先打开一个文档', 'warn');
      return;
    }
    if (withReplace) setFindReplaceVisible(true);
    const seed = findSelectionSeed(pane);
    if (seed) el.findInput.value = seed;
    docFind.open = true;
    el.findPanel.hidden = false;
    refreshFind({ reveal: !!el.findInput.value });
    el.findInput.focus();
    el.findInput.select();
  }

  function closeFindPanel() {
    if (!docFind.open) return;
    docFind.open = false;
    if (el.findPanel) el.findPanel.hidden = true;
    clearFindHighlights();
    // Hand the caret back to the editor so typing continues where the user was
    const pane = getPane(docFind.paneId) || getActivePane();
    if (pane && pane.plainEl) {
      pane.plainEl.focus();
    } else if (pane && pane.vditor) {
      try {
        pane.vditor.focus();
      } catch {
        /* editor may be mid-remount */
      }
    }
  }

  function bindFindEvents() {
    if (!el.findPanel) return;
    let typeTimer = null;
    el.findInput?.addEventListener('input', () => {
      clearTimeout(typeTimer);
      typeTimer = setTimeout(() => refreshFind({ reveal: true }), 140);
    });
    [el.findCase, el.findWord, el.findRegex].forEach((box) => {
      box?.addEventListener('change', () => refreshFind({ reveal: true }));
    });
    el.findInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        stepFind(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFindPanel();
      }
    });
    el.findReplaceInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) replaceAllMatches();
        else replaceCurrentMatch();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFindPanel();
      }
    });
    // Keep the caret in the text box so Enter keeps stepping after a click
    $$('.find-btn', el.findPanel).forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());
    });
    $('#find-prev')?.addEventListener('click', () => stepFind(-1));
    $('#find-next')?.addEventListener('click', () => stepFind(1));
    $('#find-close')?.addEventListener('click', closeFindPanel);
    $('#find-toggle-replace')?.addEventListener('click', () => {
      setFindReplaceVisible(!docFind.replaceOpen);
      const next = docFind.replaceOpen ? el.findReplaceInput : el.findInput;
      next?.focus();
    });
    $('#find-replace-one')?.addEventListener('click', replaceCurrentMatch);
    $('#find-replace-all')?.addEventListener('click', replaceAllMatches);
  }

  // ───────── Export ─────────
  async function fetchText(url) {
    const res = await fetch(url, { headers: { 'X-Api-Token': API_TOKEN } });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return res.text();
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  /** Embed workspace images as data URIs; leave remote ones as links */
  async function inlineExportImages(doc, stage) {
    await Promise.all(
      [...stage.querySelectorAll('img')].map(async (img) => {
        const rel = resolveDocAssetPath(doc.path, img.getAttribute('src') || '');
        if (rel) {
          try {
            const res = await fetch(rawUrl(rel), { headers: { 'X-Api-Token': API_TOKEN } });
            if (res.ok) img.setAttribute('src', await blobToDataUrl(await res.blob()));
          } catch {
            /* keep original src */
          }
        }
        // The docx path needs naturalWidth/Height to size the picture, and that
        // is only known once the (possibly just-swapped) source has decoded.
        await img.decode?.().catch(() => {});
      })
    );
  }

  /**
   * Shared first half of every rich export: markdown through the same engine
   * the editor uses, rendered into a live (but invisible) container so the DOM
   * passes can run, with local images inlined. The caller owns the returned
   * node and must remove() it.
   *
   * `opts.highlight` / `opts.diagrams` exist because the Word exporter wants
   * neither: highlighting injects a copy-button widget whose text would leak
   * into the code listing, and KaTeX/Mermaid produce SVG that Word cannot use —
   * keeping their markdown source instead loses nothing a reader can act on.
   */
  async function renderExportStage(doc, opts = {}) {
    if (typeof Vditor === 'undefined' || !Vditor.md2html) {
      throw new Error('渲染引擎未就绪');
    }
    const CDN = '/vendor/vditor';
    const hljsOptions = { enable: true, style: 'github', lineNumber: false };
    // Taken before md2html: that call renders through the same global machinery
    // and can move the link too (see restoreHljsTheme).
    const hljsBefore = snapshotHljsTheme();
    const rendererControls = [];
    let stage = null;
    try {
      const body = await Vditor.md2html(doc.content || '', {
        cdn: CDN,
        anchor: 0,
        markdown: { toc: true, mark: true, footnotes: true, sanitize: false },
        hljs: hljsOptions,
      });

      stage = document.createElement('div');
      stage.setAttribute('aria-hidden', 'true');
      stage.style.cssText = 'position:absolute;left:-99999px;top:0;width:800px;visibility:hidden';
      stage.innerHTML = body;
      document.body.appendChild(stage);

      if (opts.highlight !== false) {
        const beforeHighlight = new Set(stage.querySelectorAll('*'));
        try {
          Vditor.highlightRender?.(hljsOptions, stage, CDN);
        } catch {
          /* highlighting is cosmetic — never fail the export over it */
        }
        stage.querySelectorAll('.vditor-copy').forEach((node) => {
          if (!beforeHighlight.has(node)) rendererControls.push(node);
        });
      }
      if (opts.diagrams !== false) {
        try {
          Vditor.mathRender?.(stage, { cdn: CDN });
          Vditor.mermaidRender?.(stage, CDN, state.theme);
        } catch {
          /* optional renderers */
        }
        // give async renderers a moment to settle
        await new Promise((r) => setTimeout(r, 250));
      }
      // Remove the exact nodes created by this highlight pass. User-authored
      // HTML with similar classes or attributes remains untouched.
      rendererControls.forEach((node) => node.isConnected && node.remove());
      await inlineExportImages(doc, stage);
      return stage;
    } catch (e) {
      if (stage) stage.remove();
      throw e;
    } finally {
      restoreHljsTheme(hljsBefore);
    }
  }

  /**
   * highlightRender swaps the page-wide `#vditorHljsStyle` link to whatever
   * style it was asked for — and exports always ask for the light one, so a
   * single export used to leave the running editor's code blocks stuck on the
   * light theme in dark mode, with no way back short of restarting. The
   * exported file carries its own inlined stylesheet, so the live link is pure
   * collateral: snapshot it and put it back.
   */
  function snapshotHljsTheme() {
    const link = document.getElementById('vditorHljsStyle');
    return link ? link.getAttribute('href') : null;
  }

  function restoreHljsTheme(href) {
    const link = document.getElementById('vditorHljsStyle');
    if (!link) return;
    if (href === null) link.remove();
    else if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  }

  /**
   * Render a document to standalone HTML: local images embedded as data URIs,
   * stylesheet inlined — so the result is a single file that works with no
   * server and no network.
   */
  async function buildExportHtml(doc) {
    const stage = await renderExportStage(doc);
    try {
      const [docCss, codeCss] = await Promise.all([
        fetchText('/css/export.css').catch(() => ''),
        fetchText('/vendor/vditor/dist/js/highlight.js/styles/github.min.css').catch(() => ''),
      ]);

      const title = (doc.name || 'document').replace(/\.(md|markdown|mdx)$/i, '');
      return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${docCss}</style>
<style>${codeCss}</style>
</head>
<body><article class="md-export">${stage.innerHTML}</article></body>
</html>`;
    } finally {
      stage.remove();
    }
  }

  // ───────── Copy as rich text / WeChat ─────────
  /*
   * Both targets need the same thing: styles carried on the elements themselves.
   * Word and Outlook drop <style> blocks, and the WeChat MP editor strips both
   * <style> and class attributes — so a stylesheet survives neither, inlined in
   * the head or not. These rules are therefore written as per-element
   * declarations and applied to a rendered copy, never to the live editor.
   */
  const RICH_STYLES = [
    ['h1', 'font-size:26px;font-weight:700;line-height:1.35;margin:26px 0 14px'],
    ['h2', 'font-size:22px;font-weight:700;line-height:1.4;margin:24px 0 12px'],
    ['h3', 'font-size:18px;font-weight:700;line-height:1.45;margin:20px 0 10px'],
    ['h4,h5,h6', 'font-size:16px;font-weight:700;margin:18px 0 8px'],
    ['p', 'margin:0 0 14px;line-height:1.75'],
    ['ul,ol', 'margin:0 0 14px;padding-left:24px'],
    ['li', 'margin:4px 0;line-height:1.75'],
    ['blockquote', 'margin:16px 0;padding:6px 14px;border-left:3px solid #d0d7de;color:#57606a'],
    [
      'pre',
      'margin:16px 0;padding:14px 16px;background:#f6f8fa;border:1px solid #d0d7de;' +
        'border-radius:6px;overflow-x:auto;font-family:Consolas,Monaco,monospace;' +
        'font-size:13px;line-height:1.55;white-space:pre-wrap',
    ],
    ['pre code', 'background:none;border:none;padding:0;font-size:inherit;font-family:inherit'],
    [
      ':not(pre) > code',
      'padding:2px 5px;background:rgba(175,184,193,0.25);border-radius:4px;' +
        'font-family:Consolas,Monaco,monospace;font-size:0.92em',
    ],
    ['table', 'border-collapse:collapse;margin:16px 0;width:100%;font-size:14px'],
    ['th', 'border:1px solid #d0d7de;padding:7px 12px;background:#f6f8fa;font-weight:600'],
    ['td', 'border:1px solid #d0d7de;padding:7px 12px'],
    ['img', 'max-width:100%;height:auto'],
    ['a', 'color:#0969da;text-decoration:none'],
    ['hr', 'border:none;border-top:1px solid #d0d7de;margin:24px 0'],
    ['mark', 'background:#fff8c5'],
  ];

  /**
   * WeChat variant. The differences are not decoration: its editor renders on
   * phones (larger body text, more line height), sets Chinese text badly without
   * explicit letter-spacing, and expects block images centred.
   */
  const WECHAT_STYLES = [
    ...RICH_STYLES,
    ['p', 'margin:0 0 18px;line-height:1.8;letter-spacing:0.5px;font-size:16px;color:#3f3f3f'],
    ['li', 'margin:6px 0;line-height:1.8;letter-spacing:0.5px;font-size:16px;color:#3f3f3f'],
    ['h1', 'font-size:22px;font-weight:700;line-height:1.4;margin:28px 0 16px;color:#1a1a1a'],
    ['h2', 'font-size:19px;font-weight:700;line-height:1.4;margin:26px 0 14px;color:#1a1a1a'],
    ['h3', 'font-size:17px;font-weight:700;line-height:1.5;margin:22px 0 12px;color:#1a1a1a'],
    [
      'blockquote',
      'margin:18px 0;padding:12px 16px;background:#f7f7f7;border-left:4px solid #d8d8d8;' +
        'color:#666;font-size:15px;line-height:1.8',
    ],
    ['img', 'max-width:100%;height:auto;display:block;margin:16px auto'],
    ['a', 'color:#576b95;text-decoration:none'],
  ];

  const RICH_WRAP_STYLE =
    'font-family:-apple-system,"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;' +
    'font-size:15px;line-height:1.75;color:#24292f;word-break:break-word';
  const WECHAT_WRAP_STYLE =
    'font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
    'font-size:16px;line-height:1.8;color:#3f3f3f;letter-spacing:0.5px;word-break:break-word';

  /**
   * Apply the rules in order, keeping whatever style the renderer already put on
   * the element: KaTeX positions every glyph with inline styles, and overwriting
   * them turns a formula into a heap of characters. Ours go first so theirs win.
   */
  function inlineStyles(root, rules) {
    for (const [selector, css] of rules) {
      root.querySelectorAll(selector).forEach((node) => {
        // Never reach inside a rendered formula or diagram
        if (node.closest('.katex, svg, .language-mermaid')) return;
        const own = node.getAttribute('style');
        node.setAttribute('style', own ? `${css};${own}` : css);
      });
    }
  }

  async function writeClipboard(html, text) {
    if (navigator.clipboard && typeof window.ClipboardItem === 'function') {
      try {
        await navigator.clipboard.write([
          new window.ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' }),
          }),
        ]);
        return true;
      } catch {
        /* fall through to the selection route */
      }
    }
    // Fallback: let the browser serialize a real selection. The caret is saved
    // and restored — when this runs it is usually sitting in the editor.
    const holder = document.createElement('div');
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:fixed;left:-99999px;top:0;user-select:text';
    holder.innerHTML = html;
    document.body.appendChild(holder);
    const sel = window.getSelection();
    const saved = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    let ok = false;
    try {
      const range = document.createRange();
      range.selectNodeContents(holder);
      sel.removeAllRanges();
      sel.addRange(range);
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    } finally {
      if (sel) {
        sel.removeAllRanges();
        if (saved) sel.addRange(saved);
      }
      holder.remove();
    }
    return ok;
  }

  async function copyRendered(flavour) {
    const doc = currentExportDoc();
    if (!doc) return;
    const wechat = flavour === 'wechat';
    try {
      showToast(wechat ? '正在生成公众号格式…' : '正在生成富文本…');
      const stage = await renderExportStage(doc);
      try {
        inlineStyles(stage, wechat ? WECHAT_STYLES : RICH_STYLES);
        const wrap = document.createElement('div');
        wrap.setAttribute('style', wechat ? WECHAT_WRAP_STYLE : RICH_WRAP_STYLE);
        while (stage.firstChild) wrap.appendChild(stage.firstChild);
        const html = wrap.outerHTML;
        if (!(await writeClipboard(html, wrap.innerText || ''))) {
          showToast('复制失败：系统剪贴板拒绝了写入', 'error', 5000);
          return;
        }
        // Local images travel as data: URIs. Word and 飞书 accept them; the
        // WeChat editor usually will not, so say so rather than let the author
        // discover it after publishing.
        const hasLocalImage = /<img[^>]+src="data:/i.test(html);
        showToast(
          wechat
            ? '已复制公众号格式，粘贴到公众号编辑器即可' +
                (hasLocalImage ? '（本地图片可能需要在编辑器里重新上传）' : '')
            : '已复制富文本，粘贴到 Word / 邮件 / 飞书文档即可',
          'success',
          wechat && hasLocalImage ? 7000 : 4000
        );
      } finally {
        stage.remove();
      }
    } catch (e) {
      showToast(`复制失败：${e.message}`, 'error', 5000);
    }
  }

  // ───────── Word (.docx) model ─────────
  // The main process has no DOM, so the renderer — which already has the
  // rendered document in front of it — walks it into plain JSON blocks and
  // ships that over IPC. electron/docx-export.js turns the model into OOXML.

  const DOCX_CONTAINER_TAGS = new Set([
    'div',
    'section',
    'article',
    'details',
    'summary',
    'figure',
    'figcaption',
    'main',
    'header',
    'footer',
    'aside',
    'nav',
    'dl',
    'dt',
    'dd',
  ]);
  const DOCX_BLOCK_TAGS = new Set([
    'p',
    'ul',
    'ol',
    'li',
    'blockquote',
    'pre',
    'table',
    'hr',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
  ]);

  // Numbering instances are per list, which is what makes a second ordered
  // list start again at 1 instead of continuing the previous one.
  let docxListSeq = 0;

  function docxImageRun(img) {
    const src = img.getAttribute('src') || '';
    const alt = img.getAttribute('alt') || '';
    const m = /^data:([^;,]+);base64,(.*)$/i.exec(src);
    if (!m) return { img: { mime: '', data: '', alt: alt || src } };
    return {
      img: {
        mime: m[1].toLowerCase(),
        data: m[2],
        w: img.naturalWidth || 0,
        h: img.naturalHeight || 0,
        alt,
      },
    };
  }

  function docxIsSourceOnly(node) {
    // Lute leaves math and diagrams as their source in these wrappers; we never
    // run the SVG renderers for docx, so the source is what is still there.
    return (
      node.classList &&
      (node.classList.contains('language-math') || node.classList.contains('language-mermaid'))
    );
  }

  function docxCollectNode(node, fmt, out) {
    if (node.nodeType === 3) {
      if (node.nodeValue) out.push({ ...fmt, text: node.nodeValue });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') {
      out.push({ br: true });
      return;
    }
    if (tag === 'img') {
      out.push(docxImageRun(node));
      return;
    }
    if (tag === 'input') return; // task-list checkbox, handled by the list item
    if (tag === 'svg' || tag === 'math') return;
    if (docxIsSourceOnly(node)) {
      out.push({ ...fmt, code: 1, text: node.textContent || '' });
      return;
    }
    if (tag === 'a') {
      docxCollectRuns(node, { ...fmt, link: node.getAttribute('href') || '' }, out);
      return;
    }
    if (tag === 'strong' || tag === 'b') return docxCollectRuns(node, { ...fmt, b: 1 }, out);
    if (tag === 'em' || tag === 'i') return docxCollectRuns(node, { ...fmt, i: 1 }, out);
    if (tag === 'code' || tag === 'kbd' || tag === 'samp') {
      return docxCollectRuns(node, { ...fmt, code: 1 }, out);
    }
    if (tag === 'del' || tag === 's' || tag === 'strike') {
      return docxCollectRuns(node, { ...fmt, del: 1 }, out);
    }
    if (tag === 'mark') return docxCollectRuns(node, { ...fmt, mark: 1 }, out);
    if (tag === 'sup') return docxCollectRuns(node, { ...fmt, sup: 1 }, out);
    if (tag === 'sub') return docxCollectRuns(node, { ...fmt, sub: 1 }, out);
    return docxCollectRuns(node, fmt, out);
  }

  function docxCollectRuns(parent, fmt, out) {
    for (const child of parent.childNodes) docxCollectNode(child, fmt, out);
  }

  function docxRunsOf(node) {
    const runs = [];
    docxCollectRuns(node, {}, runs);
    return runs;
  }

  function docxCellAlign(cell) {
    return (cell.getAttribute('align') || cell.style?.textAlign || '').toLowerCase();
  }

  function docxTable(tableEl, ctx) {
    const align = [];
    const head = [];
    const rows = [];
    for (const tr of tableEl.querySelectorAll('tr')) {
      const cells = [...tr.children].filter((c) => /^(td|th)$/i.test(c.tagName));
      if (!cells.length) continue;
      cells.forEach((cell, i) => {
        if (!align[i]) align[i] = docxCellAlign(cell);
      });
      const runs = cells.map((cell) => docxRunsOf(cell));
      if (!head.length && cells.every((c) => c.tagName.toLowerCase() === 'th')) head.push(...runs);
      else rows.push(runs);
    }
    return { t: 'table', quote: ctx.quote, head, rows, align };
  }

  function docxCodeBlock(node, ctx) {
    const code = node.querySelector('code') || node;
    const lang = /(?:^|\s)language-([\w+#-]+)/.exec(code.className || '');
    return {
      t: 'code',
      quote: ctx.quote,
      indent: ctx.indent,
      lang: lang ? lang[1] : '',
      text: code.textContent || '',
    };
  }

  function docxPushListItem(li, ordered, listId, ctx, out) {
    let task = null;
    const runs = [];
    const trailing = [];
    let paraTaken = false;

    for (const child of li.childNodes) {
      const tag = child.nodeType === 1 ? child.tagName.toLowerCase() : '';
      if (tag === 'input' && (child.getAttribute('type') || '').toLowerCase() === 'checkbox') {
        task = child.hasAttribute('checked') || child.checked === true;
        continue;
      }
      // A loose list item wraps its text in <p>; a tight one does not. Either
      // way the first paragraph is the item's own line and the rest nests.
      if (tag === 'p' && !paraTaken && !trailing.length) {
        docxCollectRuns(child, {}, runs);
        paraTaken = true;
        continue;
      }
      if (tag && (DOCX_BLOCK_TAGS.has(tag) || DOCX_CONTAINER_TAGS.has(tag))) {
        trailing.push(child);
        continue;
      }
      if (trailing.length) trailing.push(child);
      else docxCollectNode(child, {}, runs);
    }

    out.push({
      t: 'li',
      ordered,
      level: ctx.indent,
      quote: ctx.quote,
      listId,
      task,
      runs,
    });
    if (trailing.length) {
      docxPushBlocks(trailing, { quote: ctx.quote, indent: ctx.indent + 1 }, out);
    }
  }

  function docxPushList(listEl, ordered, ctx, out) {
    const listId = ++docxListSeq;
    for (const li of listEl.children) {
      if (li.tagName.toLowerCase() === 'li') docxPushListItem(li, ordered, listId, ctx, out);
    }
  }

  function docxPushBlocks(nodes, ctx, out) {
    let pending = null;
    const flush = () => {
      if (pending && pending.length) {
        out.push({ t: 'p', quote: ctx.quote, indent: ctx.indent, runs: pending });
      }
      pending = null;
    };

    for (const node of nodes) {
      if (node.nodeType === 3) {
        if (node.nodeValue.trim()) (pending || (pending = [])).push({ text: node.nodeValue });
        continue;
      }
      if (node.nodeType !== 1) continue;
      const tag = node.tagName.toLowerCase();

      if (/^h[1-6]$/.test(tag)) {
        flush();
        out.push({
          t: 'h',
          level: Number(tag[1]),
          quote: ctx.quote,
          indent: ctx.indent,
          runs: docxRunsOf(node),
        });
      } else if (tag === 'p') {
        flush();
        out.push({ t: 'p', quote: ctx.quote, indent: ctx.indent, runs: docxRunsOf(node) });
      } else if (tag === 'ul' || tag === 'ol') {
        flush();
        docxPushList(node, tag === 'ol', ctx, out);
      } else if (tag === 'li') {
        flush();
        docxPushListItem(node, false, ++docxListSeq, ctx, out);
      } else if (tag === 'blockquote') {
        flush();
        docxPushBlocks([...node.childNodes], { quote: ctx.quote + 1, indent: ctx.indent }, out);
      } else if (tag === 'pre') {
        flush();
        out.push(docxCodeBlock(node, ctx));
      } else if (tag === 'table') {
        flush();
        out.push(docxTable(node, ctx));
      } else if (tag === 'hr') {
        flush();
        out.push({ t: 'hr' });
      } else if (docxIsSourceOnly(node)) {
        flush();
        out.push(docxCodeBlock(node, ctx));
      } else if (DOCX_CONTAINER_TAGS.has(tag)) {
        flush();
        docxPushBlocks([...node.childNodes], ctx, out);
      } else {
        // inline element sitting straight in a block container
        docxCollectNode(node, {}, pending || (pending = []));
      }
    }
    flush();
  }

  async function buildDocxModel(doc) {
    const stage = await renderExportStage(doc, { highlight: false, diagrams: false });
    try {
      docxListSeq = 0;
      const blocks = [];
      docxPushBlocks([...stage.childNodes], { quote: 0, indent: 0 }, blocks);
      return { title: exportBaseName(doc), blocks };
    } finally {
      stage.remove();
    }
  }

  function exportBaseName(doc) {
    return (doc.name || 'document').replace(/\.(md|markdown|mdx)$/i, '');
  }

  /** Snapshot the active document with the editor's latest content */
  function currentExportDoc() {
    const pane = getActivePane();
    if (!pane || !pane.activePath) {
      showToast('请先打开一个文档', 'warn');
      return null;
    }
    flushPane(pane);
    const doc = state.docs.get(pane.activePath);
    if (!doc) {
      showToast('请先打开一个文档', 'warn');
      return null;
    }
    return doc;
  }

  async function exportAs(kind) {
    const doc = currentExportDoc();
    if (!doc) return;
    if (!isDesktopApp()) {
      showToast('导出功能需要在桌面版中使用', 'warn');
      return;
    }
    try {
      showToast('正在导出…');
      if (kind === 'md') {
        const saved = await window.desktop.saveAs({
          defaultName: `${exportBaseName(doc)}.md`,
          filters: [{ name: 'Markdown', extensions: ['md'] }],
          content: doc.content || '',
        });
        if (saved) showToast(`已导出到 ${saved}`);
        return;
      }
      if (kind === 'docx') {
        const saved = await window.desktop.exportDocx({
          model: await buildDocxModel(doc),
          defaultName: `${exportBaseName(doc)}.docx`,
        });
        if (saved) showToast(`已导出到 ${saved}`);
        return;
      }
      const html = await buildExportHtml(doc);
      if (kind === 'html') {
        const saved = await window.desktop.saveAs({
          defaultName: `${exportBaseName(doc)}.html`,
          filters: [{ name: 'HTML', extensions: ['html'] }],
          content: html,
        });
        if (saved) showToast(`已导出到 ${saved}`);
      } else if (kind === 'pdf') {
        const saved = await window.desktop.exportPdf({
          html,
          defaultName: `${exportBaseName(doc)}.pdf`,
        });
        if (saved) showToast(`已导出到 ${saved}`);
      }
    } catch (e) {
      showToast(`导出失败：${e.message}`, 'error', 5000);
    }
  }

  // ───────── Settings dialog ─────────
  function selectSettingsSection(name = 'general') {
    $$('.settings-nav-item').forEach((button) => {
      button.classList.toggle('active', button.dataset.settingsSection === name);
    });
    $$('.settings-section').forEach((panel) => {
      const active = panel.dataset.settingsPanel === name;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
  }

  function openSettings(section = 'general') {
    if (!el.settingsModal) return;
    syncSettingsControls();
    selectSettingsSection(typeof section === 'string' ? section : 'general');
    el.settingsModal.hidden = false;
    $(
      `.settings-nav-item[data-settings-section="${typeof section === 'string' ? section : 'general'}"]`
    )?.focus();
  }

  function closeSettings() {
    if (el.settingsModal) el.settingsModal.hidden = true;
  }

  /** Push current state into the controls — the dialog is opened, not rebuilt */
  function syncSettingsControls() {
    const set = (sel, value) => {
      const node = $(sel);
      if (node) node.value = String(value);
    };
    set('#set-theme', state.theme);
    set('#set-font', state.editorFont);
    set('#set-font-size', state.fontSize);
    set('#set-line-height', state.lineHeight);
    set('#set-autosave-delay', state.autosaveDelay);
    set('#set-image-dir', state.imageDir);
    const check = (sel, on) => {
      const node = $(sel);
      if (node) node.checked = !!on;
    };
    check('#settings-autosave', state.autosave);
    check('#settings-session', state.sessionRestore);
    check('#settings-save-guard', state.saveGuard);
    $$('.settings-width-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.width) === state.contentWidth);
    });
    renderImageDirHint();
  }

  /**
   * Spell out where the next pasted image will land. "assets/" means nothing
   * until you know *which* assets/, and the answer moves with the document — so
   * show it against the document that is actually open.
   */
  function renderImageDirHint() {
    const hint = $('#set-image-dir-hint');
    if (!hint) return;
    const doc = getActiveDoc();
    const docPath = doc ? doc.path : '笔记/示例.md';
    const dir = docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : '';
    const base = docPath.slice(docPath.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
    const target =
      state.imageDir === 'root'
        ? 'assets/'
        : state.imageDir === 'perDoc'
          ? `${dir ? dir + '/' : ''}assets/${base}/`
          : `${dir ? dir + '/' : ''}assets/`;
    hint.textContent = `编辑「${docPath}」时粘贴的图片会写到：${target}（Markdown 里始终用相对路径引用）`;
  }

  function bindSettingsDialog() {
    $('#btn-settings')?.addEventListener('click', openSettings);
    $('#settings-close')?.addEventListener('click', closeSettings);
    el.settingsModal?.addEventListener('mousedown', (e) => {
      if (e.target === el.settingsModal) closeSettings();
    });
    $$('.settings-nav-item').forEach((button) => {
      button.addEventListener('click', () => selectSettingsSection(button.dataset.settingsSection));
    });

    $('#set-theme')?.addEventListener('change', (e) => transitionTheme(e.target.value));
    $('#set-font')?.addEventListener('change', (e) => applyEditorFont(e.target.value));
    $('#set-font-size')?.addEventListener('change', (e) => applyFontSize(e.target.value));
    $('#set-line-height')?.addEventListener('change', (e) => applyLineHeight(e.target.value));
    $$('.settings-width-btn').forEach((btn) => {
      btn.addEventListener('click', () => applyContentWidth(btn.dataset.width));
    });

    $('#settings-autosave')?.addEventListener('change', (e) => {
      state.autosave = e.target.checked;
      store.setItem('md-autosave', state.autosave ? '1' : '0');
      showToast(state.autosave ? '已开启自动保存' : '已关闭自动保存');
    });
    $('#set-autosave-delay')?.addEventListener('change', (e) => {
      const ms = Number(e.target.value);
      state.autosaveDelay = AUTOSAVE_DELAYS.includes(ms) ? ms : 1500;
      store.setItem('md-autosave-delay', String(state.autosaveDelay));
    });
    $('#settings-save-guard')?.addEventListener('change', (e) => {
      state.saveGuard = e.target.checked;
      store.setItem('md-save-guard', state.saveGuard ? '1' : '0');
      showToast(
        state.saveGuard ? '已开启保存保护' : '已关闭保存保护：保存将不再检查内容是否会被改动',
        state.saveGuard ? 'info' : 'warn'
      );
    });
    $('#settings-session')?.addEventListener('change', (e) => {
      state.sessionRestore = e.target.checked;
      store.setItem('md-session-restore', state.sessionRestore ? '1' : '0');
      if (state.sessionRestore) {
        scheduleSessionSave();
      } else {
        // Turning it off must also forget what was already recorded.
        lastSessionJson = '';
        store.removeItem(SESSION_KEY);
      }
      showToast(state.sessionRestore ? '已开启会话恢复' : '已关闭会话恢复');
    });
    $('#set-image-dir')?.addEventListener('change', (e) => {
      state.imageDir = IMAGE_DIRS.includes(e.target.value) ? e.target.value : 'sibling';
      store.setItem('md-image-dir', state.imageDir);
      renderImageDirHint();
    });
  }

  // ───────── GitHub Releases updater ─────────
  let updateInfo = {
    status: 'idle',
    currentVersion: '',
    availableVersion: null,
    percent: 0,
    message: '可以检查更新',
    userInitiated: false,
  };
  let updateCardDismissed = false;

  function updateActionFor(status) {
    if (status === 'available') return { label: '下载更新', action: 'download' };
    if (status === 'ready') return { label: '重启并安装', action: 'install' };
    if (status === 'checking' || status === 'downloading')
      return { label: '处理中…', action: null };
    return { label: '检查更新', action: 'check' };
  }

  function renderUpdateInfo(next = updateInfo) {
    updateInfo = { ...updateInfo, ...(next || {}) };
    const current = updateInfo.currentVersion ? `v${updateInfo.currentVersion}` : '未知版本';
    const version = $('#settings-version');
    if (version) version.textContent = `当前版本 ${current}`;
    const status = $('#settings-update-status');
    if (status) status.textContent = updateInfo.message || '可以检查更新';

    const action = updateActionFor(updateInfo.status);
    const settingsButton = $('#settings-update-button');
    if (settingsButton) {
      settingsButton.textContent = action.label;
      settingsButton.disabled = !action.action;
      settingsButton.dataset.updateAction = action.action || '';
    }

    const card = $('#update-card');
    if (!card) return;
    const active =
      ['available', 'downloading', 'ready'].includes(updateInfo.status) ||
      (updateInfo.status === 'error' && updateInfo.userInitiated);
    const requested =
      updateInfo.userInitiated && ['checking', 'current'].includes(updateInfo.status);
    if (active) updateCardDismissed = false;
    card.hidden = updateCardDismissed || (!active && !requested);
    $('#update-card-title').textContent =
      updateInfo.status === 'ready'
        ? '更新已就绪'
        : updateInfo.status === 'available'
          ? '发现新版本'
          : '应用更新';
    $('#update-card-text').textContent = updateInfo.message || '';
    const percent = Math.max(0, Math.min(100, Number(updateInfo.percent) || 0));
    $('#update-card-percent').textContent =
      updateInfo.status === 'downloading' ? `${Math.round(percent)}%` : '';
    $('#update-progress-bar').style.width = `${percent}%`;
    $('#update-progress').hidden = !['checking', 'downloading', 'ready'].includes(
      updateInfo.status
    );
    const cardAction = $('#update-card-action');
    cardAction.textContent = action.label;
    cardAction.dataset.updateAction = action.action || '';
    cardAction.hidden =
      !action.action || (action.action === 'check' && updateInfo.status === 'current');
  }

  async function prepareUpdateInstall() {
    flushAllPanes();
    for (const doc of [...state.docs.values()]) {
      if (isDirty(doc)) await saveDoc(doc, { silent: true, quitting: true });
    }
    flushAllPanes();
    if ([...state.docs.values()].some(isDirty)) {
      showToast('仍有文件未能保存，已取消安装；请处理保存提示后重试', 'warn', 6000);
      return;
    }
    const ok = await askConfirm({
      title: '重启并安装更新',
      lead: `${updateInfo.availableVersion ? `v${updateInfo.availableVersion}` : '新版本'} 已下载完成。`,
      detail: '应用将立即重启，当前标签和阅读位置会在下次启动时恢复。',
      confirmLabel: '重启并安装',
      cancelLabel: '稍后',
    });
    if (ok) await window.desktop.installUpdate();
  }

  async function runUpdateAction(action) {
    if (!isDesktopApp()) {
      showToast('在线更新仅在桌面安装包中可用', 'warn');
      return;
    }
    updateCardDismissed = false;
    try {
      if (action === 'download') await window.desktop.downloadUpdate();
      else if (action === 'install') await prepareUpdateInstall();
      else await window.desktop.checkForUpdates();
    } catch (e) {
      renderUpdateInfo({
        status: 'error',
        message: `更新失败：${e.message || e}`,
        userInitiated: true,
      });
    }
  }

  async function initUpdateUI() {
    const settingsButton = $('#settings-update-button');
    const cardAction = $('#update-card-action');
    settingsButton?.addEventListener('click', () =>
      runUpdateAction(settingsButton.dataset.updateAction)
    );
    cardAction?.addEventListener('click', () => runUpdateAction(cardAction.dataset.updateAction));
    $('#update-card-dismiss')?.addEventListener('click', () => {
      updateCardDismissed = true;
      $('#update-card').hidden = true;
    });
    if (!isDesktopApp()) {
      renderUpdateInfo({ status: 'disabled', message: '浏览器模式不支持在线更新' });
      return;
    }
    window.desktop.onUpdateStatus?.((status) => renderUpdateInfo(status));
    try {
      const [appInfo, updater] = await Promise.all([
        window.desktop.getAppInfo?.(),
        window.desktop.getUpdateState?.(),
      ]);
      renderUpdateInfo({ currentVersion: appInfo?.version || '', ...(updater || {}) });
    } catch (e) {
      renderUpdateInfo({ status: 'error', message: `无法读取更新状态：${e.message || e}` });
    }
  }

  // ───────── Command palette (Ctrl+Shift+P) ─────────
  /**
   * Every command reachable from a menu or a shortcut, in one searchable list.
   * The list is the single source of truth for what the app can do — `run` calls
   * the same function the menu item does, so there is no second implementation
   * to drift.
   */
  const COMMANDS = [
    { id: 'settings', title: '设置', hint: 'Ctrl+,', run: openSettings },
    { id: 'quick-open', title: '快速打开文件', hint: 'Ctrl+P', run: () => openQuickOpen() },
    { id: 'search', title: '在工作区中搜索', hint: 'Ctrl+Shift+F', run: openSearchOverlay },
    { id: 'find', title: '查找', hint: 'Ctrl+F', run: () => openFindPanel(false) },
    { id: 'replace', title: '替换', hint: 'Ctrl+H', run: () => openFindPanel(true) },
    { id: 'save', title: '保存当前文档', hint: 'Ctrl+S', run: () => saveActive() },
    { id: 'new-file', title: '新建文件', hint: 'Ctrl+N', run: () => createFile('') },
    { id: 'new-folder', title: '新建文件夹', run: () => createFolder('') },
    { id: 'open-file', title: '打开单个文件', hint: 'Ctrl+Shift+N', run: openSingleFile },
    { id: 'open-folder', title: '打开文件夹', hint: 'Ctrl+O', run: openFolderModal },
    { id: 'refresh', title: '刷新文件树', run: () => refreshTree().catch(() => {}) },
    { id: 'sidebar', title: '显示 / 隐藏资源管理器', hint: 'Ctrl+B', run: toggleSidebar },
    { id: 'outline', title: '固定 / 隐藏大纲', hint: 'Ctrl+Shift+O', run: toggleOutlinePanel },
    { id: 'split', title: '向右分栏', hint: 'Ctrl+Shift+\\', run: splitRight },
    {
      id: 'theme',
      title: '切换深色 / 浅色主题',
      hint: 'Ctrl+\\',
      run: () => transitionTheme(state.theme === 'dark' ? 'light' : 'dark'),
    },
    { id: 'history', title: '本地历史（查看被保存覆盖掉的旧版本）', run: openHistory },
    {
      id: 'logs',
      title: '打开日志文件夹（报告问题时附上）',
      run: () => {
        if (!isDesktopApp() || typeof window.desktop.openLogs !== 'function') {
          showToast('日志只在桌面版中记录', 'warn');
          return;
        }
        window.desktop.openLogs().catch((e) => showToast(`打不开日志目录：${e.message}`, 'error'));
      },
    },
    { id: 'force-rich', title: '强制以富文本方式打开当前文件（大文件）', run: forceRichEdit },
    { id: 'zoom-in', title: '放大正文', hint: 'Ctrl+=', run: () => stepZoom(1) },
    { id: 'zoom-out', title: '缩小正文', hint: 'Ctrl+-', run: () => stepZoom(-1) },
    { id: 'zoom-reset', title: '恢复默认字号', hint: 'Ctrl+0', run: () => stepZoom(0) },
    {
      id: 'copy-rich',
      title: '复制为富文本',
      hint: 'Ctrl+Shift+C',
      run: () => copyRendered('rich'),
    },
    { id: 'copy-wechat', title: '复制为公众号格式', run: () => copyRendered('wechat') },
    { id: 'export-pdf', title: '导出 PDF', run: () => exportAs('pdf') },
    { id: 'export-docx', title: '导出 Word (.docx)', run: () => exportAs('docx') },
    { id: 'export-html', title: '导出单文件 HTML', run: () => exportAs('html') },
    { id: 'export-md', title: '导出 Markdown 副本', run: () => exportAs('md') },
    {
      id: 'close-tab',
      title: '关闭当前标签',
      hint: 'Ctrl+W',
      run: () => {
        const pane = getActivePane();
        if (pane && pane.activePath) closeTab(pane, pane.activePath);
      },
    },
  ];

  /**
   * The static list plus one entry per recently opened folder. Built at open
   * time rather than baked in, so the recent list is reachable from anywhere and
   * not just from the welcome screen.
   */
  function paletteCommands() {
    const recent = readRecentWorkspaces()
      .filter((root) => root !== state.workspace)
      .map((root) => ({
        id: `recent ${root}`,
        title: `打开最近的文件夹：${workspaceLabelOf(root)}`,
        hint: root,
        run: () => confirmOpenFolder(root),
      }));
    return [...COMMANDS, ...recent];
  }

  const palette = { items: [], index: 0, open: false };

  function renderPalette() {
    const list = el.paletteList;
    if (!list) return;
    list.innerHTML = '';
    if (!palette.items.length) {
      list.innerHTML = '<div class="quickopen-empty">没有匹配的命令</div>';
      return;
    }
    palette.items.forEach((cmd, i) => {
      const row = document.createElement('div');
      row.className = 'quickopen-item' + (i === palette.index ? ' active' : '');
      const name = document.createElement('span');
      name.className = 'qo-name';
      name.textContent = cmd.title;
      row.appendChild(name);
      if (cmd.hint) {
        const hint = document.createElement('span');
        hint.className = 'qo-dir';
        hint.textContent = cmd.hint;
        row.appendChild(hint);
      }
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        runPalette(i);
      });
      list.appendChild(row);
    });
    list.querySelector('.quickopen-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  function updatePalette() {
    const q = (el.paletteInput?.value || '').trim();
    const all = paletteCommands();
    palette.items = q
      ? all
          .map((cmd) => ({ cmd, s: fuzzyScore(cmd.title + ' ' + cmd.id, q) }))
          .filter((x) => x.s >= 0)
          .sort((a, b) => b.s - a.s)
          .map((x) => x.cmd)
      : all;
    palette.index = 0;
    renderPalette();
  }

  function openPalette() {
    if (!el.paletteOverlay || !el.paletteInput) return;
    palette.open = true;
    el.paletteOverlay.hidden = false;
    el.paletteInput.value = '';
    updatePalette();
    el.paletteInput.focus();
  }

  function closePalette() {
    palette.open = false;
    if (el.paletteOverlay) el.paletteOverlay.hidden = true;
  }

  function runPalette(i) {
    const cmd = palette.items[i != null ? i : palette.index];
    closePalette();
    if (!cmd) return;
    try {
      cmd.run();
    } catch (e) {
      showToast(`命令执行失败：${e.message}`, 'error');
    }
  }

  function bindPalette() {
    el.paletteInput?.addEventListener('input', updatePalette);
    el.paletteInput?.addEventListener('keydown', (e) => {
      // Keep these away from the global shortcut handler, which would otherwise
      // reopen the palette on Ctrl+Shift+P and reset the query
      e.stopPropagation();
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        palette.index = Math.min(palette.index + 1, palette.items.length - 1);
        renderPalette();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        palette.index = Math.max(palette.index - 1, 0);
        renderPalette();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        runPalette();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePalette();
      }
    });
    el.paletteOverlay?.addEventListener('click', (e) => {
      if (e.target === el.paletteOverlay) closePalette();
    });
  }

  // ───────── Events ─────────
  function bindEvents() {
    $('#btn-theme')?.addEventListener('click', () =>
      transitionTheme(state.theme === 'dark' ? 'light' : 'dark')
    );
    bindSettingsDialog();
    bindHistoryDialog();
    bindPalette();
    $('#btn-toggle-sidebar')?.addEventListener('click', toggleSidebar);
    $('#btn-save')?.addEventListener('click', () => saveActive());
    $('#btn-open-anything')?.addEventListener('click', openAnything);
    // Welcome screen keeps the explicit pair: first-run users benefit from
    // seeing both options before a workspace exists.
    $('#btn-welcome-file')?.addEventListener('click', openSingleFile);
    $('#btn-welcome-folder')?.addEventListener('click', openFolderModal);
    $('#btn-welcome-open')?.addEventListener('click', openFolderModal);
    $('#btn-refresh')?.addEventListener('click', () =>
      refreshTree().catch((e) => showToast(`刷新失败：${e.message}`, 'error'))
    );
    $('#btn-new-file')?.addEventListener('click', () => createFile(''));
    $('#btn-new-folder')?.addEventListener('click', () => createFolder(''));
    $('#modal-close')?.addEventListener('click', closeFolderModal);
    $('#btn-open-path')?.addEventListener('click', async () => {
      const p = el.folderPathInput.value.trim();
      if (p) await confirmOpenFolder(p);
    });
    el.folderPathInput?.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        const p = el.folderPathInput.value.trim();
        if (p) await confirmOpenFolder(p);
      }
    });
    $('#btn-browse-up')?.addEventListener('click', async () => {
      if (!browsePath) return;
      const up = browsePath.replace(/[\\/]+$/, '');
      const idx = Math.max(up.lastIndexOf('\\'), up.lastIndexOf('/'));
      if (idx <= 0) {
        if (/^[a-zA-Z]:/.test(up)) await loadBrowse(up.slice(0, 2) + '\\');
        return;
      }
      let parentPath = up.slice(0, idx);
      if (/^[a-zA-Z]:$/.test(parentPath)) parentPath += '\\';
      await loadBrowse(parentPath);
    });
    el.folderModal?.addEventListener('click', (e) => {
      if (e.target === el.folderModal) closeFolderModal();
    });
    el.searchOverlay?.addEventListener('click', (e) => {
      if (e.target === el.searchOverlay) closeSearchOverlay();
    });

    el.searchInput?.addEventListener('input', () => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(runSearch, 280);
    });
    el.searchInput?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      clearTimeout(state.searchTimer);
      runSearch();
    });
    [el.searchCase, el.searchWord, el.searchRegex].forEach((box) => {
      box?.addEventListener('change', () => {
        clearTimeout(state.searchTimer);
        runSearch();
      });
    });

    el.contextMenu?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const node = state.contextTarget;
      hideContextMenu();
      if (!node) return;
      const base = node.type === 'dir' ? node.path : parentDir(node.path, false);
      if (action === 'open' && node.type === 'file') await openFile(node.path);
      if (action === 'open-side' && node.type === 'file') await openFile(node.path, { side: true });
      if (action === 'new-file') await createFile(base);
      if (action === 'new-folder') await createFolder(base);
      if (action === 'copy-path') await copyPath(node, 'absolute');
      if (action === 'copy-rel-path') await copyPath(node, 'relative');
      if (action === 'reveal') await revealNode(node);
      if (action === 'rename') await renameNode(node);
      if (action === 'delete') await deleteNode(node);
    });

    document.addEventListener('click', (e) => {
      if (el.contextMenu && !el.contextMenu.hidden && !el.contextMenu.contains(e.target)) {
        hideContextMenu();
      }
    });

    $('#tree-scroll')?.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.tree-item')) return;
      if (!state.workspace) return;
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, {
        path: '',
        name: state.workspaceName,
        type: 'dir',
      });
    });

    const qoInput = $('#quickopen-input');
    qoInput?.addEventListener('input', updateQuickOpen);
    qoInput?.addEventListener('keydown', (e) => {
      // keep these from reaching the global shortcut handler below —
      // Ctrl+P in particular would otherwise re-open and reset the palette
      e.stopPropagation();
      if (e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n')) {
        e.preventDefault();
        quick.index = Math.min(quick.index + 1, quick.items.length - 1);
        renderQuickOpen();
      } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p')) {
        e.preventDefault();
        quick.index = Math.max(quick.index - 1, 0);
        renderQuickOpen();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        chooseQuickOpen();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeQuickOpen();
      }
    });
    $('#quickopen-overlay')?.addEventListener('click', (e) => {
      if (e.target.id === 'quickopen-overlay') closeQuickOpen();
    });

    bindFindEvents();

    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        openPalette();
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        openQuickOpen();
        return;
      }
      // Content zoom. Read from event.code: Shift and non-US layouts rewrite
      // event.key for these keys, but the physical key does not move.
      if (mod && !e.altKey && ['Equal', 'NumpadAdd'].includes(e.code)) {
        e.preventDefault();
        stepZoom(1);
        return;
      }
      if (mod && !e.altKey && ['Minus', 'NumpadSubtract'].includes(e.code)) {
        e.preventDefault();
        stepZoom(-1);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && ['Digit0', 'Numpad0'].includes(e.code)) {
        e.preventDefault();
        stepZoom(0);
        return;
      }
      if (mod && !e.shiftKey && e.key === ',') {
        e.preventDefault();
        openSettings();
        return;
      }
      // Ctrl+F is in-document find; workspace search stays on Ctrl+Shift+F
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openFindPanel(false);
        return;
      }
      if (mod && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        openFindPanel(true);
        return;
      }
      // Chromium closes the whole window on Ctrl+W — take it over for tabs
      if (mod && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        const pane = getActivePane();
        if (pane && pane.activePath) closeTab(pane, pane.activePath);
        return;
      }
      if (mod && e.key === 'Tab') {
        e.preventDefault();
        const pane = getActivePane();
        if (pane && pane.tabs.length > 1) {
          const at = pane.tabs.indexOf(pane.activePath);
          const step = e.shiftKey ? -1 : 1;
          const next = (at + step + pane.tabs.length) % pane.tabs.length;
          activateTab(pane, pane.tabs[next]);
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveActive();
      }
      if (mod && e.key.toLowerCase() === 'n' && !e.shiftKey) {
        e.preventDefault();
        if (state.workspace) createFile('');
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openSingleFile();
      }
      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openFolderModal();
      }
      if (mod && e.key.toLowerCase() === 'b' && !e.shiftKey) {
        e.preventDefault();
        toggleSidebar();
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        toggleOutlinePanel();
      }
      if (mod && e.key === '\\') {
        e.preventDefault();
        transitionTheme(state.theme === 'dark' ? 'light' : 'dark');
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openSearchOverlay();
      }
      // Ctrl+Shift+\ → split right (no permanent button)
      if (mod && e.shiftKey && (e.key === '|' || e.code === 'Backslash')) {
        e.preventDefault();
        splitRight();
      }
      if (e.key === 'Escape') {
        hideContextMenu();
        hideFormatBar();
        closeQuickOpen();
        closePalette();
        closeSearchOverlay();
        closeFindPanel();
        closeSettings();
        closeHistory();
        if (el.folderModal && !el.folderModal.hidden) closeFolderModal();
        if (el.promptModal && !el.promptModal.hidden) el.promptModal.hidden = true;
      }
    });

    window.addEventListener('beforeunload', (e) => {
      flushAllPanes();
      saveSessionNow();
      store.flushNow();
      let hasDirty = false;
      for (const doc of state.docs.values()) {
        if (isDirty(doc)) {
          hasDirty = true;
          clearTimeout(doc.draftTimer);
          writeDraft(doc);
        }
      }
      // Desktop quits are guarded by the main process dialog (destroy() skips
      // beforeunload anyway); only browser mode relies on this prompt.
      if (hasDirty && !isDesktopApp()) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  /** Pull persisted settings into state. Must run after store.init(). */
  function loadSettings() {
    state.theme = store.getItem('md-theme') === 'light' ? 'light' : 'dark';
    const w = parseInt(store.getItem('md-content-width') || '60', 10);
    state.contentWidth = [60, 65, 70].includes(w) ? w : 60;
    state.sidebarCollapsed = store.getItem('md-sidebar') === '1';
    state.outlinePinned = store.getItem('md-outline-pin') === '1';
    // Auto-save is the safe default. Only an explicit user opt-out disables it.
    state.autosave = store.getItem('md-autosave') !== '0';
    // Default on — only an explicit '0' disables it
    state.sessionRestore = store.getItem('md-session-restore') !== '0';
    state.saveGuard = store.getItem('md-save-guard') !== '0';
    state.editorFont = store.getItem('md-editor-font') || 'default';
    const size = parseInt(store.getItem('md-font-size') || '17', 10);
    state.fontSize = FONT_SIZES.includes(size) ? size : 17;
    const lh = store.getItem('md-line-height') || '1.8';
    state.lineHeight = LINE_HEIGHTS.includes(lh) ? lh : '1.8';
    const zoom = parseFloat(store.getItem('md-zoom') || '1');
    state.zoom = ZOOM_STEPS.includes(zoom) ? zoom : 1;
    const delay = parseInt(store.getItem('md-autosave-delay') || '1500', 10);
    state.autosaveDelay = AUTOSAVE_DELAYS.includes(delay) ? delay : 1500;
    const imgDir = store.getItem('md-image-dir') || 'sibling';
    state.imageDir = IMAGE_DIRS.includes(imgDir) ? imgDir : 'sibling';
  }

  /**
   * Send errors the page would otherwise only whisper into a devtools console
   * nobody has open — a packaged build has no visible console at all.
   * Installed first, before anything else in init() can fail.
   */
  function setupErrorReporting() {
    if (!isDesktopApp() || typeof window.desktop.log !== 'function') return;
    const report = (level, message) => {
      try {
        window.desktop.log(level, message).catch(() => {});
      } catch {
        /* logging must never be the thing that breaks */
      }
    };
    window.addEventListener('error', (e) => {
      const where = e.filename ? ` (${e.filename}:${e.lineno}:${e.colno})` : '';
      report('error', `${(e.error && e.error.stack) || e.message}${where}`);
    });
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      report('error', `unhandled rejection: ${(r && (r.stack || r.message)) || String(r)}`);
    });
  }

  // ───────── Block editing enhancements ─────────
  /*
   * Markdown remains the durable document format. The block model below is a
   * transient adapter over Vditor's top-level WYSIWYG nodes: it gives every
   * visible block a stable in-session identity without writing IDs, handles or
   * application controls into the document. That keeps exported/copied content
   * clean and provides the foundation for future block drag/split operations.
   */
  let blockSeq = 0;

  function richSurface(pane) {
    if (!pane?.host) return null;
    return (
      pane.host.querySelector('.vditor-wysiwyg pre.vditor-reset[contenteditable="true"]') ||
      pane.host.querySelector('.vditor-wysiwyg pre.vditor-reset')
    );
  }

  function blockKind(node) {
    const dataType = node?.getAttribute?.('data-type') || '';
    if (dataType === 'code-block') return 'code';
    if (dataType === 'math-block') return 'math';
    const tag = node?.tagName?.toLowerCase() || '';
    if (/^h[1-6]$/.test(tag)) return tag;
    if (tag === 'ul')
      return node.querySelector('input[type="checkbox"]') ? 'task-list' : 'bullet-list';
    if (tag === 'ol') return 'ordered-list';
    if (tag === 'blockquote') return 'quote';
    if (tag === 'pre') return 'code';
    if (tag === 'table') return 'table';
    if (tag === 'details') return 'details';
    if (tag === 'hr') return 'divider';
    return tag || dataType || 'paragraph';
  }

  function refreshBlockModel(pane) {
    const surface = richSurface(pane);
    if (!surface) {
      pane.blocks = [];
      return pane.blocks;
    }
    if (!pane.blockIds) pane.blockIds = new WeakMap();
    const nodes = [...surface.children].filter(
      (node) => !node.matches('.vditor-panel, .vditor-hint, .md-code-copy, .md-block-handle')
    );
    pane.blocks = nodes.map((node, index) => {
      let id = pane.blockIds.get(node);
      if (!id) {
        id = `block-${++blockSeq}`;
        pane.blockIds.set(node, id);
      }
      return { id, index, type: blockKind(node), node };
    });
    return pane.blocks;
  }

  function blockAtSelection(pane) {
    const selection = window.getSelection();
    const surface = richSurface(pane);
    if (!selection?.rangeCount || !surface?.contains(selection.anchorNode)) return null;
    const start =
      selection.anchorNode.nodeType === 1
        ? selection.anchorNode
        : selection.anchorNode.parentElement;
    const node = start?.closest?.(':scope > *') || start;
    return (
      refreshBlockModel(pane).find((block) => block.node === node || block.node.contains(node)) ||
      null
    );
  }

  const SLASH_COMMANDS = [
    {
      group: '基础',
      id: 'paragraph',
      icon: 'T',
      title: '文本',
      hint: '普通段落',
      keywords: 'text paragraph 正文',
    },
    {
      group: '基础',
      id: 'h1',
      icon: 'H1',
      title: '一级标题',
      hint: '#',
      keywords: 'heading title 标题',
    },
    {
      group: '基础',
      id: 'h2',
      icon: 'H2',
      title: '二级标题',
      hint: '##',
      keywords: 'heading title 标题',
    },
    {
      group: '基础',
      id: 'h3',
      icon: 'H3',
      title: '三级标题',
      hint: '###',
      keywords: 'heading title 标题',
    },
    {
      group: '基础',
      id: 'h4',
      icon: 'H4',
      title: '四级标题',
      hint: '####',
      keywords: 'heading title 标题',
    },
    {
      group: '基础',
      id: 'h5',
      icon: 'H5',
      title: '五级标题',
      hint: '#####',
      keywords: 'heading title 标题',
    },
    {
      group: '基础',
      id: 'h6',
      icon: 'H6',
      title: '六级标题',
      hint: '######',
      keywords: 'heading title 标题',
    },
    {
      group: '基础',
      id: 'ordered-list',
      icon: '1.',
      title: '有序列表',
      hint: '1. 项目',
      keywords: 'list number 列表',
    },
    {
      group: '基础',
      id: 'list',
      icon: '•',
      title: '无序列表',
      hint: '- 项目',
      keywords: 'list bullet 列表',
    },
    {
      group: '基础',
      id: 'inline-code',
      icon: '<>',
      title: '行内代码',
      hint: '`code`',
      keywords: 'code 代码框',
    },
    {
      group: '基础',
      id: 'code-block',
      icon: '{}',
      title: '代码块',
      hint: '```',
      keywords: 'code fence 代码',
    },
    {
      group: '基础',
      id: 'quote',
      icon: '“',
      title: '引用',
      hint: '> 引用',
      keywords: 'blockquote quote 引用',
    },
    {
      group: '基础',
      id: 'divider',
      icon: '—',
      title: '分隔线',
      hint: '---',
      keywords: 'line separator 分隔',
    },
    {
      group: '基础',
      id: 'link',
      icon: '↗',
      title: '链接',
      hint: 'Ctrl+K',
      keywords: 'url link 链接',
    },
    {
      group: '常用',
      id: 'task',
      icon: '☑',
      title: '任务列表',
      hint: '- [ ]',
      keywords: 'todo check task 任务',
    },
    {
      group: '常用',
      id: 'details',
      icon: '▸',
      title: '折叠块',
      hint: 'details',
      keywords: 'collapse fold 折叠列表',
    },
    {
      group: '常用',
      id: 'image',
      icon: '▧',
      title: '图片',
      hint: '上传本地图片',
      keywords: 'image photo 图片',
    },
    {
      group: '常用',
      id: 'table',
      icon: '▦',
      title: '表格',
      hint: '3 × 3',
      keywords: 'table grid 表格',
    },
    {
      group: '常用',
      id: 'math',
      icon: '∑',
      title: '公式块',
      hint: '$$',
      keywords: 'math katex latex 公式',
    },
    {
      group: '常用',
      id: 'mermaid',
      icon: '◇',
      title: '流程图',
      hint: 'Mermaid',
      keywords: 'diagram graph mermaid 流程图',
    },
  ];

  const slash = {
    el: null,
    input: null,
    list: null,
    pane: null,
    range: null,
    items: [],
    index: 0,
    query: '',
    blockId: null,
  };

  function ensureSlashMenu() {
    if (slash.el) return slash.el;
    const menu = document.createElement('div');
    menu.className = 'slash-menu';
    menu.hidden = true;
    // Feishu-style: the list opens directly on "/" — no filter box. Typing
    // after the slash filters in place (see openSlashMenu's keydown bridge).
    menu.innerHTML = '<div class="slash-list" role="listbox"></div>';
    document.body.appendChild(menu);
    slash.el = menu;
    slash.input = null;
    slash.list = menu.querySelector('.slash-list');

    slash.list.addEventListener('mousedown', (event) => event.preventDefault());
    slash.list.addEventListener('click', (event) => {
      const row = event.target.closest('[data-command]');
      if (!row) return;
      runSlashCommand(slash.items.find((item) => item.id === row.dataset.command));
    });
    return menu;
  }

  function renderSlashMenu() {
    const query = (slash.query || '').trim().toLowerCase();
    slash.items = SLASH_COMMANDS.filter((item) =>
      `${item.title} ${item.keywords || ''}`.toLowerCase().includes(query)
    );
    slash.index = Math.max(0, Math.min(slash.index, slash.items.length - 1));
    slash.list.innerHTML = '';
    if (!slash.items.length) {
      slash.list.innerHTML = '<div class="slash-empty">没有匹配的格式</div>';
      return;
    }
    let group = '';
    slash.items.forEach((item, index) => {
      if (item.group !== group) {
        group = item.group;
        const heading = document.createElement('div');
        heading.className = 'slash-group';
        heading.textContent = group;
        slash.list.appendChild(heading);
      }
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'slash-item' + (index === slash.index ? ' active' : '');
      row.dataset.command = item.id;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', index === slash.index ? 'true' : 'false');
      const icon = document.createElement('span');
      icon.className = 'slash-icon';
      icon.textContent = item.icon;
      const text = document.createElement('span');
      text.className = 'slash-title';
      text.textContent = item.title;
      row.append(icon, text);
      row.addEventListener('mouseenter', () => {
        slash.index = index;
        slash.list.querySelectorAll('.slash-item').forEach((node, at) => {
          node.classList.toggle('active', at === index);
        });
      });
      slash.list.appendChild(row);
    });
    slash.list.querySelector('.slash-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  function positionSlashMenu(range, pane) {
    const menu = slash.el;
    if (!menu) return;
    let rect = range?.getBoundingClientRect?.();
    if (!rect || (!rect.width && !rect.height)) rect = pane.host.getBoundingClientRect();
    const gap = 8;
    const width = menu.offsetWidth || 330;
    const height = Math.min(menu.offsetHeight || 430, window.innerHeight - gap * 2);
    let left = rect.left;
    let top = rect.bottom + gap;
    if (left + width > window.innerWidth - gap) left = window.innerWidth - width - gap;
    if (top + height > window.innerHeight - gap) top = Math.max(gap, rect.top - height - gap);
    menu.style.left = `${Math.max(gap, Math.round(left))}px`;
    menu.style.top = `${Math.max(gap, Math.round(top))}px`;
  }

  function openSlashMenu(pane) {
    const selection = window.getSelection();
    if (!pane?.vditor || !selection?.rangeCount || !selection.isCollapsed) return false;
    if (selectionInCodeBlock(selection)) return false;
    const range = selection.getRangeAt(0).cloneRange();
    slash.pane = pane;
    slash.range = range;
    slash.blockId = blockAtSelection(pane)?.id || null;
    const menu = ensureSlashMenu();
    slash.query = '';
    slash.index = 0;
    renderSlashMenu();
    menu.hidden = false;
    positionSlashMenu(range, pane);
    // Focus stays in the editor: the caret is the anchor the inserted block
    // lands on. Keys typed after "/" filter the list (bridge below), arrows /
    // Enter pick, Esc restores the literal slash.
    richSurface(pane)?.focus();
    restoreSlashSelection();
    return true;
  }

  /**
   * Keyboard bridge while the menu is open: printable keys extend the filter
   * query (Feishu behaviour — no separate search box to steal focus), arrows
   * move the highlight, Enter inserts, Esc/Backspace-to-empty close it.
   */
  function setupSlashKeyBridge() {
    document.addEventListener(
      'keydown',
      (event) => {
        if (slash.el?.hidden || !slash.pane) return;
        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
          if (event.key !== 'Escape') return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          event.stopPropagation();
          slash.index = Math.min(slash.index + 1, Math.max(0, slash.items.length - 1));
          renderSlashMenu();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          event.stopPropagation();
          slash.index = Math.max(0, slash.index - 1);
          renderSlashMenu();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          runSlashCommand(slash.items[slash.index]);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeSlashMenu({ restore: true, literal: true });
        } else if (event.key === 'Backspace') {
          if (!slash.query) {
            closeSlashMenu({ restore: true, literal: true });
            return;
          }
          slash.query = slash.query.slice(0, -1);
          slash.index = 0;
          renderSlashMenu();
          event.preventDefault();
          event.stopPropagation();
        } else if (event.key.length === 1 && !event.ctrlKey) {
          slash.query += event.key.toLowerCase();
          slash.index = 0;
          renderSlashMenu();
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true
    );
  }

  function closeSlashMenu({ restore = false, literal = false } = {}) {
    const pane = slash.pane;
    if (slash.el) slash.el.hidden = true;
    if (restore) restoreSlashSelection();
    slash.pane = null;
    slash.range = null;
    slash.blockId = null;
    if (literal && pane?.vditor) {
      pane.vditor.insertValue('/');
      onVditorInput(pane);
    }
  }

  function restoreSlashSelection() {
    const pane = slash.pane;
    const range = slash.range;
    if (!pane || !range || !range.startContainer?.isConnected) return false;
    const editable = richSurface(pane);
    editable?.focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  }

  function insertSlashMarkdown(pane, markdown) {
    pane.vditor.insertValue(markdown);
    onVditorInput(pane);
    schedulePaneEnhancements(pane);
  }

  function chooseSlashImage(pane) {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'image/*';
    picker.multiple = true;
    picker.addEventListener('change', () => {
      if (picker.files?.length) handleImageUpload(pane, picker.files);
    });
    picker.click();
  }

  function runSlashCommand(command) {
    if (!command || !slash.pane) return;
    const pane = slash.pane;
    restoreSlashSelection();
    closeSlashMenu();
    if (
      /^h[1-6]$/.test(command.id) ||
      ['paragraph', 'ordered-list', 'list', 'inline-code', 'quote', 'link'].includes(command.id)
    ) {
      runFormatAction(pane, command.id);
    } else if (command.id === 'code-block') {
      insertSlashMarkdown(pane, '\n```text\n在这里输入代码\n```\n');
    } else if (command.id === 'divider') {
      insertSlashMarkdown(pane, '\n---\n');
    } else if (command.id === 'task') {
      insertSlashMarkdown(pane, '\n- [ ] 待办事项\n');
    } else if (command.id === 'details') {
      // No blank lines inside: a blank line ends the raw HTML block, which would
      // leave the body outside the fold instead of inside it.
      insertSlashMarkdown(pane, '\n<details>\n<summary>折叠标题</summary>\n折叠内容\n</details>\n');
    } else if (command.id === 'image') {
      chooseSlashImage(pane);
    } else if (command.id === 'table') {
      insertSlashMarkdown(
        pane,
        '\n| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n'
      );
    } else if (command.id === 'math') {
      insertSlashMarkdown(pane, '\n$$\nE = mc^2\n$$\n');
    } else if (command.id === 'mermaid') {
      insertSlashMarkdown(pane, '\n```mermaid\ngraph TD\n  A[开始] --> B[结束]\n```\n');
    }
    setTimeout(() => {
      refreshBlockModel(pane);
      richSurface(pane)?.focus();
    }, 0);
  }

  function hideCodeCopyButton(pane) {
    const button = pane?.codeCopyButton;
    if (!button) return;
    button.classList.remove('visible');
    button._block = null;
  }

  function ensureExternalCodeCopyButton(pane) {
    if (pane.codeCopyButton?.isConnected) return pane.codeCopyButton;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'md-code-copy';
    button.dataset.editorUi = 'true';
    button.textContent = '复制';
    button.title = '复制代码';
    button.addEventListener('pointerleave', () => hideCodeCopyButton(pane));
    button.addEventListener('blur', () => hideCodeCopyButton(pane));
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const block = button._block;
      const code = block?.querySelector('pre code, code');
      const text = (code?.innerText || code?.textContent || '').replace(/\n$/, '');
      if (!block || !text) return;
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = '已复制';
        button.classList.add('copied');
        setTimeout(() => {
          button.textContent = '复制';
          button.classList.remove('copied');
        }, 1400);
      } catch {
        button.textContent = '复制失败';
        setTimeout(() => {
          button.textContent = '复制';
        }, 1400);
      }
    });
    pane.host.appendChild(button);
    pane.codeCopyButton = button;
    return button;
  }

  function showCodeCopyButton(pane, block) {
    const button = ensureExternalCodeCopyButton(pane);
    const hostRect = pane.host.getBoundingClientRect();
    const blockRect = block.getBoundingClientRect();
    button._block = block;
    button.style.left = `${blockRect.right - hostRect.left + pane.host.scrollLeft - 68}px`;
    button.style.top = `${blockRect.top - hostRect.top + pane.host.scrollTop + 8}px`;
    button.classList.add('visible');
  }

  // ── Block handles: hover a block to move it, Lark-style ──
  /*
   * The handle lives in the pane host, outside contenteditable, and reorders by
   * moving the block element itself. Vditor then re-serialises the DOM through
   * Lute, so a move is expressed in the markdown exactly as a manual cut/paste
   * would be — no block ids or wrappers are written to the file.
   */
  function hideBlockHandle(pane) {
    const handle = pane?.blockHandle;
    if (!handle) return;
    handle.classList.remove('visible');
    handle._block = null;
  }

  function moveBlock(pane, node, direction) {
    if (!node?.parentElement) return false;
    const sibling = direction < 0 ? node.previousElementSibling : node.nextElementSibling;
    if (!sibling || sibling.classList?.contains('vditor-panel')) return false;
    if (direction < 0) sibling.before(node);
    else sibling.after(node);
    onVditorInput(pane);
    schedulePaneEnhancements(pane);
    // No toast: the block visibly moved. Silence is the success signal.
    return true;
  }

  function ensureBlockHandle(pane) {
    if (pane.blockHandle?.isConnected) return pane.blockHandle;
    const handle = document.createElement('div');
    handle.className = 'md-block-handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.innerHTML =
      '<button type="button" class="mbh-btn" data-move="up" title="上移此块" tabindex="-1">⌃</button>' +
      '<button type="button" class="mbh-grip" draggable="true" title="拖动以移动此块" tabindex="-1">⠿</button>' +
      '<button type="button" class="mbh-btn" data-move="down" title="下移此块" tabindex="-1">⌄</button>';
    handle.addEventListener('mousedown', (event) => event.preventDefault());
    handle.addEventListener('click', (event) => {
      const button = event.target.closest('[data-move]');
      if (!button || !handle._block) return;
      moveBlock(pane, handle._block, button.dataset.move === 'up' ? -1 : 1);
    });

    const grip = handle.querySelector('.mbh-grip');
    grip.addEventListener('dragstart', (event) => {
      if (!handle._block) return;
      pane.draggingBlock = handle._block;
      handle.classList.add('dragging');
      handle._block.classList.add('md-block-dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', 'md-block');
    });
    grip.addEventListener('dragend', () => {
      handle.classList.remove('dragging');
      pane.draggingBlock?.classList.remove('md-block-dragging');
      pane.blocks?.forEach((block) =>
        block.node.classList.remove('md-block-drop-before', 'md-block-drop-after')
      );
      pane.draggingBlock = null;
      schedulePaneEnhancements(pane);
    });

    pane.host.appendChild(handle);
    pane.blockHandle = handle;
    return handle;
  }

  function showBlockHandle(pane, node) {
    if (!node) return;
    const handle = ensureBlockHandle(pane);
    const hostRect = pane.host.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    handle._block = node;
    handle.style.left = `${rect.left - hostRect.left + pane.host.scrollLeft - 42}px`;
    handle.style.top = `${rect.top - hostRect.top + pane.host.scrollTop}px`;
    handle.classList.add('visible');
  }

  function topLevelBlockFrom(pane, target) {
    const surface = richSurface(pane);
    if (!surface || !target) return null;
    let node = target.nodeType === 1 ? target : target.parentElement;
    if (!node || !surface.contains(node)) return null;
    while (node.parentElement && node.parentElement !== surface) node = node.parentElement;
    return node.parentElement === surface ? node : null;
  }

  function setupBlockDragTargets(pane) {
    pane.host.addEventListener('dragover', (event) => {
      if (!pane.draggingBlock) return;
      const target = topLevelBlockFrom(pane, event.target);
      if (!target || target === pane.draggingBlock) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const rect = target.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      pane.blocks?.forEach((block) =>
        block.node.classList.remove('md-block-drop-before', 'md-block-drop-after')
      );
      target.classList.add(after ? 'md-block-drop-after' : 'md-block-drop-before');
    });
    pane.host.addEventListener('drop', (event) => {
      if (!pane.draggingBlock) return;
      const target = topLevelBlockFrom(pane, event.target);
      pane.blocks?.forEach((block) =>
        block.node.classList.remove('md-block-drop-before', 'md-block-drop-after')
      );
      if (!target || target === pane.draggingBlock) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = target.getBoundingClientRect();
      if (event.clientY > rect.top + rect.height / 2) target.after(pane.draggingBlock);
      else target.before(pane.draggingBlock);
      onVditorInput(pane);
      schedulePaneEnhancements(pane);
    });
  }

  function schedulePaneEnhancements(pane) {
    if (!pane) return;
    // refreshBlockModel walks every top-level block; on a large document it is
    // real work, and the MutationObserver can queue it repeatedly while Vditor
    // renders. Coalescing harder (300ms) keeps the cost off the keystroke path.
    clearTimeout(pane.enhancementTimer);
    pane.enhancementTimer = setTimeout(() => {
      if (!pane.host?.isConnected) return;
      refreshBlockModel(pane);
      pane.host
        .querySelectorAll('.vditor-wysiwyg__preview .vditor-copy')
        .forEach((node) => node.remove());
    }, 300);
  }

  function scheduleAllPaneEnhancements() {
    state.panes.forEach((pane) => schedulePaneEnhancements(pane));
  }

  function setupPaneEnhancementEvents(pane) {
    if (!pane?.host || pane.enhancementEventsBound) return;
    pane.enhancementEventsBound = true;
    setupBlockDragTargets(pane);

    pane.host.addEventListener('pointermove', (event) => {
      if (pane.draggingBlock) return;
      const code = event.target.closest?.('[data-type="code-block"]');
      if (code && pane.host.contains(code)) showCodeCopyButton(pane, code);
      const block = topLevelBlockFrom(pane, event.target);
      if (block) showBlockHandle(pane, block);
    });
    pane.host.addEventListener('pointerleave', (event) => {
      if (pane.blockHandle?.contains(event.relatedTarget)) return;
      if (pane.codeCopyButton?.contains(event.relatedTarget)) return;
      hideCodeCopyButton(pane);
      hideBlockHandle(pane);
    });
    pane.host.addEventListener(
      'scroll',
      () => {
        hideCodeCopyButton(pane);
        hideBlockHandle(pane);
      },
      { passive: true }
    );
    pane.host.addEventListener('focusout', () => schedulePaneEnhancements(pane));
  }

  /**
   * Copying out of the editor must carry the document, not the editor's own
   * controls. Only chrome inside Vditor's generated preview wrapper is dropped —
   * a container Lute never produces from user markdown — so raw HTML written by
   * the author survives verbatim.
   */
  function setupCleanEditorCopy() {
    document.addEventListener(
      'copy',
      (event) => {
        const selection = window.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return;
        const pane = paneFromNode(selection.anchorNode);
        if (!pane || pane !== paneFromNode(selection.focusNode)) return;
        const fragment = selection.getRangeAt(0).cloneContents();
        const holder = document.createElement('div');
        holder.appendChild(fragment);
        holder
          .querySelectorAll(
            '.vditor-wysiwyg__preview .vditor-copy, .md-code-copy, .md-block-handle'
          )
          .forEach((node) => node.remove());
        holder
          .querySelectorAll('[contenteditable]')
          .forEach((node) => node.removeAttribute('contenteditable'));
        event.clipboardData?.setData('text/plain', selection.toString());
        event.clipboardData?.setData('text/html', holder.innerHTML);
        event.preventDefault();
      },
      true
    );
  }

  /**
   * `/` opens the menu where a command is plausible — at the start of a block or
   * after whitespace. Anywhere else (URLs, paths, dates, fractions) it stays a
   * literal slash, and Esc puts the character back.
   */
  function slashTriggerAllowed(pane) {
    const selection = window.getSelection();
    const surface = richSurface(pane);
    if (!selection?.rangeCount || !selection.isCollapsed || !surface) return false;
    if (!surface.contains(selection.anchorNode) || selectionInCodeBlock(selection)) return false;
    let block =
      selection.anchorNode.nodeType === 1
        ? selection.anchorNode
        : selection.anchorNode.parentElement;
    while (block?.parentElement && block.parentElement !== surface) block = block.parentElement;
    if (!block || block.parentElement !== surface) return false;
    const prefix = document.createRange();
    try {
      prefix.setStart(block, 0);
      prefix.setEnd(selection.anchorNode, selection.anchorOffset);
    } catch {
      return false;
    }
    const before = prefix.toString();
    return !before || /[\s\u00a0]$/.test(before);
  }

  function setupSlashCommands() {
    document.addEventListener(
      'keydown',
      (event) => {
        if (
          event.key !== '/' ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.isComposing
        ) {
          return;
        }
        const pane = paneFromNode(event.target);
        if (!pane || !slashTriggerAllowed(pane) || !openSlashMenu(pane)) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true
    );
    // Filter / pick keys while the card is open — the editor keeps focus.
    setupSlashKeyBridge();
    document.addEventListener('mousedown', (event) => {
      if (slash.el && !slash.el.hidden && !slash.el.contains(event.target)) closeSlashMenu();
    });
    window.addEventListener('resize', () => {
      closeSlashMenu();
      scheduleAllPaneEnhancements();
    });
  }

  function transitionTheme(theme) {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!document.startViewTransition || reduced || !el.html.hasAttribute('data-theme')) {
      applyTheme(theme);
      return;
    }
    const trigger = $('#btn-theme');
    const rect = trigger?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 28;
    const y = rect ? rect.top + rect.height / 2 : 22;
    const radius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );
    el.html.classList.add('theme-transitioning');
    const transition = document.startViewTransition(() => applyTheme(theme));
    transition.ready
      .then(() =>
        el.html.animate(
          { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          {
            duration: 560,
            easing: 'cubic-bezier(.2,.8,.2,1)',
            pseudoElement: '::view-transition-new(root)',
          }
        )
      )
      .catch(() => {});
    transition.finished.finally(() => el.html.classList.remove('theme-transitioning'));
  }

  function setupChromeLayout() {
    const drag = $('.titlebar-drag');
    const settings = $('#btn-settings');
    if (drag && settings) {
      settings.classList.add('settings-primary');
      drag.insertBefore(settings, el.windowTitle || drag.firstChild);
    }
    if (drag && !$('#btn-expand-sidebar')) {
      const expand = document.createElement('button');
      expand.type = 'button';
      expand.id = 'btn-expand-sidebar';
      expand.className = 'ghost-btn sm sidebar-expand';
      expand.textContent = '›';
      expand.title = '展开资源管理器 (Ctrl+B)';
      expand.hidden = !state.sidebarCollapsed;
      expand.addEventListener('click', toggleSidebar);
      drag.insertBefore(expand, el.windowTitle || drag.firstChild);
    }
    const sideHead = $('.side-head');
    const sideLabel = sideHead?.querySelector('.side-label');
    const toggle = $('#btn-toggle-sidebar');
    if (sideHead && toggle) {
      toggle.classList.add('sidebar-collapse');
      toggle.textContent = '‹';
      toggle.title = '收起资源管理器 (Ctrl+B)';
      sideLabel?.insertAdjacentElement('afterend', toggle);
    }
    // The old 打开文件夹 / 新建 / 刷新 strip above the tree is gone, but those
    // actions cannot be: opening a folder is how the app becomes usable at all.
    // They move to the title bar, which is the "somewhere else" this asked for.
    relocateWorkspaceActions();
    setupExportMenu();
  }

  function relocateWorkspaceActions() {
    // One 打开 button (file or folder — the dialog decides), sitting on the
    // left of the title bar next to 设置, where Feishu/VS Code put primary
    // open actions. 新建 / 刷新 stay in the sidebar's hover strip.
    const drag = $('.titlebar-drag');
    const settings = $('#btn-settings');
    if (!drag || !settings) return;

    let openBtn = $('#btn-open-anything');
    if (!openBtn) {
      openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.id = 'btn-open-anything';
      openBtn.className = 'ghost-btn sm';
      openBtn.addEventListener('click', () => {
        openAnything().catch((e) => showToast(`打开失败：${e.message || e}`, 'error', 5000));
      });
    }
    openBtn.title = '打开文件或文件夹 (Ctrl+O)';
    openBtn.textContent = '📂';
    openBtn.hidden = false;
    drag.insertBefore(openBtn, settings);

    // The old separate 📄 / 📂 buttons are superseded; remove them so the
    // handlers bound by id in bindEvents cannot resurrect dead entries.
    // 新建 / 刷新 keep their strip (hover-revealed above the tree).
    for (const id of ['#btn-open-file', '#btn-open-folder']) {
      $(id)?.remove();
    }
  }

  /**
   * Dropping a folder or a markdown file from the OS opens it. Without this the
   * only ways in are Ctrl+O and the welcome screen, and Chromium would otherwise
   * try to navigate the shell away to the dropped file.
   */
  function setupWorkspaceDropTarget() {
    const stop = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      stop(event);
      event.dataTransfer.dropEffect = 'copy';
      document.body.classList.add('os-drop-active');
    });
    window.addEventListener('dragleave', (event) => {
      if (event.relatedTarget) return;
      document.body.classList.remove('os-drop-active');
    });
    window.addEventListener('drop', async (event) => {
      const files = [...(event.dataTransfer?.files || [])];
      document.body.classList.remove('os-drop-active');
      if (!files.length) return;
      // A tab drag inside the app carries our own payload, never OS files.
      stop(event);
      if (!isDesktopApp()) {
        showToast('拖入打开需要在桌面版中使用', 'warn');
        return;
      }
      for (const file of files) {
        const abs = window.desktop.pathForFile?.(file) || file.path || '';
        if (!abs) {
          showToast('无法获取拖入项目的路径', 'error');
          continue;
        }
        try {
          const kind = await window.desktop.statPath?.(abs);
          if (kind === 'dir') await confirmOpenFolder(abs);
          else await openExternalFile(abs);
        } catch (e) {
          showToast(`打不开「${file.name}」：${e.message}`, 'error', 6000);
        }
      }
    });
  }

  function setupExportMenu() {
    if ($('#btn-export')) return;
    const actions = $('.titlebar-actions');
    const theme = $('#btn-theme');
    if (!actions || !theme) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'btn-export';
    button.className = 'ghost-btn sm';
    button.title = '导出';
    button.setAttribute('aria-haspopup', 'menu');
    button.textContent = '⇩';
    actions.insertBefore(button, theme);

    const menu = document.createElement('div');
    menu.id = 'export-menu';
    menu.className = 'export-menu';
    menu.hidden = true;
    const choices = [
      ['md', 'Markdown (.md)'],
      ['docx', 'Word (.docx)'],
      ['pdf', 'PDF (.pdf)'],
      ['html', '单文件 HTML (.html)'],
    ];
    choices.forEach(([kind, label]) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.dataset.export = kind;
      item.textContent = label;
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    const position = () => {
      const rect = button.getBoundingClientRect();
      menu.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
      menu.style.top = `${rect.bottom + 6}px`;
    };
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
      if (!menu.hidden) position();
    });
    menu.addEventListener('click', (event) => {
      const item = event.target.closest('[data-export]');
      if (!item) return;
      menu.hidden = true;
      exportAs(item.dataset.export);
    });
    document.addEventListener('click', (event) => {
      if (!menu.hidden && !menu.contains(event.target) && event.target !== button)
        menu.hidden = true;
    });
  }

  function setupEditorEnhancements() {
    setupChromeLayout();
    setupSlashCommands();
    setupCleanEditorCopy();
    setupWorkspaceDropTarget();
  }

  // ───────── Init ─────────
  async function init() {
    setupErrorReporting();
    await store.init();
    loadSettings();
    // Legacy preference from when ir / sv were selectable — the app is
    // WYSIWYG-only now, so drop any stored value instead of honouring it.
    store.removeItem('md-mode');
    applyContentWidth(state.contentWidth);
    applyEditorFont(state.editorFont);
    applyZoom(state.zoom);
    applyFontSize(state.fontSize);
    applyLineHeight(state.lineHeight);
    applyTheme(state.theme);
    applyChromeVisibility();

    setupSidebarResizer();
    setupTreeRootDrop();
    renderRecentWorkspaces();
    setupOutlineHover();
    setupWindowControls();
    setupFormatting();
    setupLinks();
    setupEditorEnhancements();
    bindEvents();
    initUpdateUI();

    if (!API_TOKEN) {
      // Every /api call would 403. Say so instead of showing an empty shell.
      showTokenBanner('缺少访问令牌：请使用启动时控制台打印的带 ?token=… 的地址打开本页面。');
      el.welcome.hidden = false;
      el.panes.hidden = true;
      return;
    }

    connectWs();

    if (isDesktopApp()) {
      if (typeof window.desktop.onOpenFolder === 'function') {
        window.desktop.onOpenFolder((folder) => {
          if (folder) {
            confirmOpenFolder(folder).catch((e) =>
              showToast(`打开文件夹失败：${e.message}`, 'error', 5000)
            );
          }
        });
      }
      if (typeof window.desktop.onOpenFile === 'function') {
        window.desktop.onOpenFile((absPath) => {
          openExternalFile(absPath).catch((e) =>
            showToast(`打不开这个文件：${e.message}`, 'error', 6000)
          );
        });
      }
      if (typeof window.desktop.onCommand === 'function') {
        window.desktop.onCommand((cmd) => runCommand(cmd));
      }
      // Main-process quit flow: report dirty docs, save-all on request
      if (typeof window.desktop.onQueryDirty === 'function') {
        window.desktop.onQueryDirty((gen) => {
          try {
            flushAllPanes();
            // Only reliable pre-quit hook: destroy() skips beforeunload, so the
            // session (and its scroll offsets) must be written here.
            saveSessionNow();
            store.flushNow();
            const dirty = [...state.docs.values()].filter(isDirty);
            // Write drafts synchronously — bypass the 800ms debounce, the app
            // may be seconds from exit.
            for (const d of dirty) {
              clearTimeout(d.draftTimer);
              writeDraft(d);
            }
            window.desktop.sendDirtyState(
              gen,
              dirty.map((d) => d.path)
            );
          } catch {
            window.desktop.sendDirtyState(gen, []);
          }
        });
      }
      if (typeof window.desktop.onSaveAll === 'function') {
        window.desktop.onSaveAll(async (gen) => {
          try {
            flushAllPanes();
            for (const doc of [...state.docs.values()]) {
              if (isDirty(doc)) await saveDoc(doc, { silent: true, quitting: true });
            }
            // Re-check rather than trusting per-call results: anything still
            // dirty (including edits made while the loop ran) must block quit.
            flushAllPanes();
            const ok = ![...state.docs.values()].some(isDirty);
            window.desktop.sendSaveAllDone(gen, { ok });
          } catch (err) {
            window.desktop.sendSaveAllDone(gen, {
              ok: false,
              error: String((err && err.message) || err),
            });
          }
        });
      }
      if (typeof window.desktop.onDiscardDrafts === 'function') {
        window.desktop.onDiscardDrafts((gen) => {
          try {
            for (const doc of state.docs.values()) {
              clearTimeout(doc.draftTimer);
              clearDraft(doc.path);
            }
          } catch {
            /* ignore */
          }
          window.desktop.sendDiscardDraftsDone(gen);
        });
      }
    }

    createPane();
    el.welcome.hidden = false;
    el.panes.hidden = true;
    updateOutline();

    // A double-clicked .md wins over "reopen the last workspace": it is what the
    // user just asked for. Claimed rather than pushed — see takePendingFile.
    let pendingFile = null;
    if (isDesktopApp() && typeof window.desktop.takePendingFile === 'function') {
      pendingFile = await window.desktop.takePendingFile().catch(() => null);
    }
    if (pendingFile) {
      try {
        await openExternalFile(pendingFile);
      } catch (e) {
        showToast(`打不开 ${pendingFile}：${e.message}`, 'error', 6000);
      }
    } else {
      const last = store.getItem('md-last-workspace');
      if (last) {
        try {
          await openWorkspace(last);
        } catch {
          /* ignore */
        }
      }
    }

    // Strictly after the workspace: session paths are workspace-relative.
    try {
      await restoreSession();
    } catch {
      /* a corrupt snapshot must never keep the editor from starting */
    } finally {
      sessionRestoring = false;
      // Let the snapshot converge on what actually came back (tabs whose files
      // disappeared were dropped above).
      scheduleSessionSave();
    }
  }

  init();
})();
