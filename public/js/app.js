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
    // Feishu-style: always WYSIWYG (no click-to-source markdown)
    editorMode: 'wysiwyg',
    theme: 'dark',
    // Content width as % of editor pane: 60 | 65 | 70
    contentWidth: 60,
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
    statusMode: $('#status-mode'),
    statusPanes: $('#status-panes'),
    searchOverlay: $('#search-overlay'),
    searchInput: $('#search-input'),
    searchCase: $('#search-case'),
    searchMeta: $('#search-meta'),
    searchResults: $('#search-results'),
    topChrome: $('#top-chrome'),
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
    };
  })();

  // ───────── Crash-recovery drafts ─────────
  function draftKey(docPath) {
    return `md-draft:${state.workspace || ''}:${docPath}`;
  }

  function useDesktopDrafts() {
    return isDesktopApp() && typeof window.desktop.draftWrite === 'function';
  }

  function writeDraft(doc) {
    if (!doc || !isDirty(doc)) return;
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
   * Reverse of fixRenderedImages: wysiwyg getValue() serializes the live DOM
   * (lute.VditorDOM2Md), so rewritten `/api/raw?path=…` srcs would otherwise
   * leak into the saved markdown. Convert them back to doc-relative paths.
   */
  function denormalizeAssetUrls(docPath, md) {
    if (!md || md.indexOf('/api/raw?') === -1) return md;
    const docDir = docPath && docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : '';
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

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isDirty(doc) {
    return doc && doc.content !== doc.savedContent;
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

  // ───────── Theme / mode ─────────
  function applyContentWidth(pct) {
    const w = [60, 65, 70].includes(Number(pct)) ? Number(pct) : 60;
    state.contentWidth = w;
    store.setItem('md-content-width', String(w));
    document.documentElement.style.setProperty('--content-width-pct', w + '%');
    $$('.settings-width-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.width) === w);
    });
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
      if (pane.vditor) {
        // Full recreate so WYSIWYG + hljs theme stay in sync
        recreateVditor(pane);
      }
    }
  }

  function setEditorMode(mode) {
    // Keep WYSIWYG as primary Feishu-like experience; still allow sv via menu
    const next = mode === 'sv' ? 'sv' : 'wysiwyg';
    state.editorMode = next;
    store.setItem('md-mode', next);
    if (el.statusMode) el.statusMode.textContent = next.toUpperCase();
    for (const pane of state.panes) {
      if (pane.vditor) {
        try {
          pane.vditor.setCurrentMode(next);
        } catch {
          recreateVditor(pane);
        }
      }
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
  async function openWorkspace(folderPath) {
    const data = await api('/api/workspace/open', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    });
    state.workspace = data.root;
    state.workspaceName = data.name;
    state.tree = data.tree || [];
    state.expanded = new Set(
      state.tree.filter((n) => n.type === 'dir').slice(0, 10).map((n) => n.path)
    );
    store.setItem('md-last-workspace', data.root);
    updateWorkspaceUI();
    renderTree();
    enableWorkspaceActions(true);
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

  function renderNode(node, depth) {
    const wrap = document.createElement('div');
    wrap.className = 'tree-node';
    wrap.dataset.path = node.path;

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

    wrap.appendChild(row);
    if (node.type === 'dir' && node.children) {
      const kids = document.createElement('div');
      kids.className = 'tree-children' + (state.expanded.has(node.path) ? '' : ' collapsed');
      for (const child of node.children) kids.appendChild(renderNode(child, depth + 1));
      wrap.appendChild(kids);
    }
    return wrap;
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
    // full-bleed content when file tree hidden — no curved join
    $('#editor-area')?.classList.toggle('full-bleed', state.sidebarCollapsed);
    applyOutlineVisibility();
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
      alert('最多支持 3 个分栏');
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
    renderTree();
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
    renderTree();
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
            const raw = e.dataTransfer.getData('application/x-md-tab') || e.dataTransfer.getData('text/plain');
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
    mountPanesDOM();
    const active = getActivePane();
    if (active && active.activePath) {
      loadIntoVditor(active, state.docs.get(active.activePath)?.content || '');
    }
    ensurePanesVisible();
    updateOutline();
    updateStatus();
    renderTree();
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
    renderTree();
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
      const container = el.panes.getBoundingClientRect();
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
        'tab' +
        (path === pane.activePath ? ' active' : '') +
        (isDirty(doc) ? ' dirty' : '');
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

  function flushPane(pane) {
    if (!pane.activePath) return;
    const doc = state.docs.get(pane.activePath);
    if (!doc) return;
    // Another pane holds the authoritative view of this doc — flushing this
    // one would roll its edits back (bulk flush loops iterate every pane).
    if (doc.editedInPaneId && doc.editedInPaneId !== pane.id) return;
    const md = markdownFromPane(pane);
    if (typeof md === 'string') doc.content = md;
  }

  function flushAllPanes() {
    for (const pane of state.panes) flushPane(pane);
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

    if (!state.docs.has(relPath)) {
      const file = await api(`/api/file?path=${encodeURIComponent(relPath)}`);
      const doc = {
        path: file.path,
        name: file.name,
        content: file.content,
        savedContent: file.content,
        mtime: file.mtime,
      };
      const draft = await readDraft(relPath);
      if (draft && typeof draft.content === 'string' && draft.content !== file.content) {
        const restore = confirm(
          `检测到「${file.name}」有未保存的草稿（可能由上次异常退出产生）。\n\n` +
            '确定 = 恢复草稿内容（之后 Ctrl+S 写入文件）\n' +
            '取消 = 丢弃草稿，使用磁盘内容'
        );
        if (restore) doc.content = draft.content;
        else clearDraft(relPath);
      }
      state.docs.set(relPath, doc);
    }
    const doc = state.docs.get(relPath);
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
    pane.activePath = path;
    setActivePane(pane.id);
    const doc = state.docs.get(path);
    renderPaneTabs(pane);
    if (doc) initVditor(pane, doc.content);
    updateStatus();
    renderTree();
  }

  function closeTab(pane, path) {
    const doc = state.docs.get(path);
    if (doc && isDirty(doc)) {
      // only confirm if no other pane has it open
      const others = state.panes.some((p) => p.id !== pane.id && p.tabs.includes(path));
      if (!others) {
        const ok = confirm(`「${doc.name}」有未保存更改，确定关闭？`);
        if (!ok) return;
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
      }
      state.docs.delete(path);
      // user consciously closed (and confirmed discarding if dirty) — draft must not resurrect
      clearDraft(path);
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
    renderTree();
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
    const docDir = docPath && docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : '';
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
    if (pane.vditor) {
      try {
        pane.vditor.destroy();
      } catch {
        /* ignore */
      }
      pane.vditor = null;
    }
    pane.plainEl = null;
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
      doc.content = ta.value;
      markDocChanged(pane, doc);
    });
    pane.host.appendChild(ta);
    pane.plainEl = ta;
    updateOutline();
  }

  function initVditor(pane, content) {
    if (!pane.host) return;
    destroyPaneEditor(pane);
    pane.host.innerHTML = '';
    if (pane.activePath && !isMarkdownPath(pane.activePath)) {
      initPlainEditor(pane, content);
      return;
    }
    const hostId = `vditor-${pane.id}-${Date.now()}`;
    const mount = document.createElement('div');
    mount.id = hostId;
    mount.style.height = '100%';
    pane.host.appendChild(mount);

    const docPath = pane.activePath;
    const displayValue = content || '';

    const hljsStyle = state.theme === 'dark' ? 'github-dark' : 'github';

    // eslint-disable-next-line no-undef
    pane.vditor = new Vditor(hostId, {
      height: '100%',
      // Feishu-like: pure WYSIWYG — never flash raw markdown on focus
      mode: state.editorMode === 'sv' ? 'sv' : 'wysiwyg',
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
          // false: avoid vditor-wysiwyg__preview duplicate code boxes on click
          codeBlockPreview: false,
          mathBlockPreview: false,
        },
        actions: [],
      },
      toolbar: [],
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
        requestAnimationFrame(() => {
          fixRenderedImages(pane);
          attachCodeCopyButtons(pane);
        });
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
            }
          },
          true
        );
        // Strip any leftover preview shells (from older sessions / corrupt DOM)
        stripBrokenCodePreviews(pane);
        attachCodeCopyButtons(pane);
        fixRenderedImages(pane);
        updateOutline();
      },
    });
  }

  /**
   * Remove Vditor code-block preview shells that cause duplicate boxes
   * and corrupted line breaks (vditor-wysiwyg__preview).
   * Do NOT run hljs.highlightElement on live contenteditable nodes.
   */
  function stripBrokenCodePreviews(pane) {
    if (!pane?.host) return;
    pane.host.querySelectorAll('.vditor-wysiwyg__preview').forEach((node) => {
      try {
        node.remove();
      } catch {
        /* ignore */
      }
    });
    pane.host.querySelectorAll('code[data-hljs-done]').forEach((c) => {
      delete c.dataset.hljsDone;
    });
  }

  /** Hover copy button on fenced code blocks */
  function attachCodeCopyButtons(pane) {
    if (!pane?.host) return;
    const blocks = pane.host.querySelectorAll(
      '.vditor-wysiwyg__block[data-type="code-block"], .vditor-wysiwyg div[data-type="code-block"]'
    );
    blocks.forEach((block) => {
      if (block.querySelector(':scope > .md-code-copy')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'md-code-copy';
      btn.textContent = '复制';
      btn.title = '复制代码';
      btn.addEventListener('mousedown', (e) => {
        // Keep focus/selection from hijacking the editor
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const codeEl = block.querySelector('pre code, code');
        const text = (codeEl?.innerText || codeEl?.textContent || '').replace(/\n$/, '');
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
          btn.textContent = '已复制';
          btn.classList.add('copied');
          setTimeout(() => {
            btn.textContent = '复制';
            btn.classList.remove('copied');
          }, 1600);
        } catch (err) {
          btn.textContent = '失败';
          setTimeout(() => {
            btn.textContent = '复制';
          }, 1600);
        }
      });
      block.appendChild(btn);
    });
  }

  function recreateVditor(pane) {
    flushPane(pane);
    const doc = pane.activePath ? state.docs.get(pane.activePath) : null;
    initVditor(pane, doc ? doc.content : '');
  }

  function onVditorInput(pane) {
    if (!pane.vditor || !pane.activePath) return;
    const doc = state.docs.get(pane.activePath);
    if (!doc) return;
    const md = markdownFromPane(pane);
    if (typeof md === 'string') doc.content = md;
    markDocChanged(pane, doc);
  }

  /** Shared dirty pipeline: UI refresh + crash draft + optional autosave */
  function markDocChanged(pane, doc) {
    // The pane that produced this edit owns the buffer; other panes showing the
    // same doc hold a stale view and must not flush over it.
    doc.editedInPaneId = pane.id;
    el.btnSave.disabled = !isDirty(doc);
    renderPaneTabs(pane);
    renderTree();
    updateStatus();

    // Timers live on the doc, not globally — editing doc B must not cancel
    // doc A's pending draft write / autosave.
    clearTimeout(doc.draftTimer);
    if (isDirty(doc)) {
      doc.draftTimer = setTimeout(() => writeDraft(doc), 800);
    } else {
      // undo back to the saved state — a stale draft would trigger a bogus
      // "unsaved draft found" prompt on next open
      clearDraft(doc.path);
      doc.autosavePaused = false;
    }

    if (state.autosave && !doc.autosavePaused) {
      clearTimeout(doc.autosaveTimer);
      doc.autosaveTimer = setTimeout(() => {
        const d = state.docs.get(doc.path);
        if (d === doc && isDirty(d)) saveDoc(d, { silent: true });
      }, 1500);
    }

    clearTimeout(state.outlineTimer);
    state.outlineTimer = setTimeout(updateOutline, 200);
  }

  /** Load content into whichever editor kind the pane is running */
  function setPaneContent(pane, content) {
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
    if (shared) {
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
      alert('请先打开或保存一个文档，再粘贴图片');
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
          }),
        });
        const md = `\n![${file.name || 'image'}](${res.mdPath})\n`;
        if (pane.vditor) {
          pane.vditor.insertValue(md);
          onVditorInput(pane);
        }
      } catch (e) {
        alert('图片上传失败：' + e.message);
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
        }),
      });
      doc.savedContent = sent;
      doc.mtime = res.mtime;
      doc.externalNotice = false;
      doc.autosavePaused = false;
      if (!isDirty(doc)) clearDraft(doc.path);
      else writeDraft(doc);
      const active = getActiveDoc();
      el.btnSave.disabled = !active || !isDirty(active);
      renderAllTabs();
      renderTree();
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
        const overwrite = confirm(
          `「${doc.name}」在磁盘上已被其他程序修改。\n\n` +
            '确定 = 用当前编辑器内容覆盖磁盘版本\n' +
            '取消 = 暂不保存（编辑内容保留在编辑器与草稿中）'
        );
        if (overwrite) return saveDoc(doc, { force: true });
        return false;
      }
      if (silent) showToast(`自动保存失败：${e.message}`, 'error');
      else alert('保存失败：' + e.message);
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

  // ───────── Outline (left panel) ─────────
  function updateOutline() {
    if (!el.outlineList) return;
    const pane = getActivePane();
    const doc = getActiveDoc();
    el.outlineList.innerHTML = '';
    if (!doc) {
      el.outlineList.innerHTML = '<div class="outline-empty">—</div>';
      return;
    }
    if (!isMarkdownPath(doc.path)) {
      el.outlineList.innerHTML = '<div class="outline-empty">—</div>';
      return;
    }
    let md = doc.content;
    if (pane && pane.vditor) {
      const fromPane = markdownFromPane(pane);
      if (typeof fromPane === 'string') md = fromPane;
    }
    const items = parseHeadings(md);
    if (!items.length) {
      el.outlineList.innerHTML = '<div class="outline-empty">—</div>';
      return;
    }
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
        scrollToHeading(pane, idx);
      });
      el.outlineList.appendChild(btn);
    });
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
    let i = 0;
    if (lines[0] !== undefined && /^---\s*$/.test(lines[0])) {
      i = 1;
      while (i < lines.length && !/^(---|\.\.\.)\s*$/.test(lines[i])) i++;
      i++;
    }
    for (; i < lines.length; i++) {
      const line = lines[i];
      const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!fence) fence = { marker, len: fenceMatch[1].length };
        else if (marker === fence.marker && fenceMatch[1].length >= fence.len) fence = null;
        continue;
      }
      if (fence) continue;
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (!m) continue;
      const text = m[2]
        .replace(/`([^`]*)`/g, '$1')
        .replace(/\*\*([^*]*)\*\*/g, '$1')
        .replace(/\*([^*]*)\*/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .trim();
      if (text) items.push({ level: m[1].length, text, line: i + 1 });
    }
    return items;
  }

  /** Scroll to the Nth rendered heading — matching by text jumps to the wrong
   *  one whenever a document repeats a heading (e.g. several "示例"). */
  function scrollToHeading(pane, index) {
    if (!pane || !pane.host) return;
    const headings = pane.host.querySelectorAll('h1,h2,h3,h4,h5,h6');
    const target = headings[index];
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

  function setSidePanel(name) {
    if (name === 'search') openSearchOverlay();
  }

  async function runSearch() {
    const q = el.searchInput.value.trim();
    if (!q) {
      el.searchResults.innerHTML = '';
      el.searchMeta.textContent = '';
      return;
    }
    if (!state.workspace) {
      el.searchMeta.textContent = '请先打开文件夹';
      return;
    }
    el.searchMeta.textContent = '搜索中…';
    try {
      const caseSensitive = el.searchCase.checked ? '1' : '0';
      const data = await api(
        `/api/search?q=${encodeURIComponent(q)}&case=${caseSensitive}`
      );
      el.searchMeta.textContent = `共 ${data.count} 处匹配`;
      renderSearchResults(data.results, q);
    } catch (e) {
      el.searchMeta.textContent = e.message;
    }
  }

  function renderSearchResults(results, q) {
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
        const preview = escapeHtml(hit.preview);
        const re = new RegExp(escapeRegExp(q), el.searchCase.checked ? 'g' : 'gi');
        const marked = preview.replace(re, (m) => `<mark>${m}</mark>`);
        row.innerHTML = `<span class="ln">${hit.line}</span>${marked}`;
        row.title = hit.preview;
        row.addEventListener('click', () => {
          closeSearchOverlay();
          openFile(path);
        });
        el.searchResults.appendChild(row);
      }
    }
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
      alert(e.message);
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
      alert(e.message);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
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
      // rewrite ALL state keyed by path — including children of a renamed dir
      const remap = (oldPath, newPath) => {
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
        for (const key of [...state.expanded]) {
          const np = moved(key);
          if (np) {
            state.expanded.delete(key);
            state.expanded.add(np);
          }
        }
      };
      const affected = state.panes.filter(
        (p) =>
          p.activePath &&
          (p.activePath === node.path || p.activePath.startsWith(node.path + '/'))
      );
      remap(node.path, res.path);

      // Drafts are keyed by path too, and the ones that matter most belong to
      // files that are NOT open (crash leftovers) — migrate them by key prefix.
      const prefix = `md-draft:${state.workspace || ''}:`;
      for (const rec of await listDrafts()) {
        if (!rec.key || !rec.key.startsWith(prefix)) continue;
        const oldRel = rec.key.slice(prefix.length);
        const np = (() => {
          if (oldRel === node.path) return res.path;
          if (oldRel.startsWith(node.path + '/')) return res.path + oldRel.slice(node.path.length);
          return null;
        })();
        if (!np) continue;
        const { key, ...record } = rec;
        clearDraftRaw(key);
        writeDraftRaw(prefix + np, record);
      }

      // Rebuild editors for moved docs so image srcs resolve against the new dir
      for (const pane of affected) {
        const doc = state.docs.get(pane.activePath);
        if (doc) initVditor(pane, doc.content);
      }
      await refreshTree();
      renderAllTabs();
      updateStatus();
    } catch (e) {
      alert(e.message);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
    }
  }

  async function deleteNode(node) {
    const canTrash =
      isDesktopApp() && typeof window.desktop.trashItem === 'function' && !!state.workspace;
    const msg = canTrash
      ? `确定删除「${node.name}」？将移动到系统回收站。`
      : `确定删除「${node.name}」？此操作不可撤销。`;
    if (!confirm(msg)) return;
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
        const victims = pane.tabs.filter(
          (t) => t === node.path || t.startsWith(node.path + '/')
        );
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
      alert(e.message);
    } finally {
      setTimeout(() => {
        state.suppressFs = false;
      }, 400);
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
        alert('打开文件夹失败：' + (e.message || e));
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
      const start =
        el.folderPathInput.value ||
        (drives && drives[0]) ||
        'C:\\';
      await loadBrowse(start);
    } catch (e) {
      console.error(e);
    }
    el.folderPathInput.focus();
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
      alert(e.message);
    }
  }

  async function confirmOpenFolder(path) {
    try {
      await openWorkspace(path);
      closeFolderModal();
    } catch (e) {
      alert('无法打开文件夹：' + e.message);
    }
  }

  // ───────── Status / UI chrome ─────────
  function updateStatus() {
    const doc = getActiveDoc();
    if (el.statusPanes) el.statusPanes.textContent = `${state.panes.length}`;
    if (el.statusMode) el.statusMode.textContent = state.editorMode.toUpperCase();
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
    const dirty = isDirty(doc);
    el.statusDirty.textContent = dirty ? '未保存' : '';
    const text = doc.content || '';
    el.statusWords.textContent = `${text.replace(/\s+/g, '').length} 字`;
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

    window.desktop.isMaximized?.().then(setMaxIcon).catch(() => {});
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
      case 'toggle-theme':
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
        break;
      case 'export-pdf':
        exportAs('pdf');
        break;
      case 'export-html':
        exportAs('html');
        break;
      case 'export-md':
        exportAs('md');
        break;
      case 'mode-ir':
        setEditorMode('ir');
        break;
      case 'mode-wysiwyg':
        setEditorMode('wysiwyg');
        break;
      case 'mode-sv':
        setEditorMode('sv');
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

  /**
   * Render a document to standalone HTML: markdown through the same engine the
   * editor uses, local images embedded as data URIs, stylesheet inlined — so
   * the result is a single file that works with no server and no network.
   */
  async function buildExportHtml(doc) {
    if (typeof Vditor === 'undefined' || !Vditor.md2html) {
      throw new Error('渲染引擎未就绪');
    }
    const hljsOptions = { enable: true, style: 'github', lineNumber: false };
    const body = await Vditor.md2html(doc.content || '', {
      cdn: '/vendor/vditor',
      anchor: 0,
      markdown: { toc: true, mark: true, footnotes: true, sanitize: false },
      hljs: hljsOptions,
    });

    // md2html only returns markup — syntax highlighting, math and diagrams are
    // DOM passes. Run them in a live (but invisible) container so the exported
    // file carries the finished output.
    const stage = document.createElement('div');
    stage.setAttribute('aria-hidden', 'true');
    stage.style.cssText = 'position:absolute;left:-99999px;top:0;width:800px;visibility:hidden';
    stage.innerHTML = body;
    document.body.appendChild(stage);

    try {
      const CDN = '/vendor/vditor';
      try {
        Vditor.highlightRender?.(hljsOptions, stage, CDN);
      } catch {
        /* highlighting is cosmetic — never fail the export over it */
      }
      try {
        Vditor.mathRender?.(stage, { cdn: CDN });
        Vditor.mermaidRender?.(stage, CDN, state.theme);
      } catch {
        /* optional renderers */
      }
      // give async renderers a moment to settle
      await new Promise((r) => setTimeout(r, 250));

      // Embed workspace images; leave remote ones as links
      await Promise.all(
        [...stage.querySelectorAll('img')].map(async (img) => {
          const rel = resolveDocAssetPath(doc.path, img.getAttribute('src') || '');
          if (!rel) return;
          try {
            const res = await fetch(rawUrl(rel), { headers: { 'X-Api-Token': API_TOKEN } });
            if (!res.ok) return;
            img.setAttribute('src', await blobToDataUrl(await res.blob()));
          } catch {
            /* keep original src */
          }
        })
      );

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

  // ───────── Events ─────────
  function bindEvents() {
    $('#btn-theme')?.addEventListener('click', () =>
      applyTheme(state.theme === 'dark' ? 'light' : 'dark')
    );
    const settingsPop = $('#settings-pop');
    $('#btn-settings')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!settingsPop) return;
      settingsPop.hidden = !settingsPop.hidden;
    });
    $$('.settings-width-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        applyContentWidth(btn.dataset.width);
      });
    });
    const autosaveCheck = $('#settings-autosave');
    if (autosaveCheck) {
      autosaveCheck.checked = state.autosave;
      autosaveCheck.addEventListener('change', () => {
        state.autosave = autosaveCheck.checked;
        store.setItem('md-autosave', state.autosave ? '1' : '0');
        showToast(state.autosave ? '已开启自动保存' : '已关闭自动保存');
      });
    }
    document.addEventListener('click', (e) => {
      if (!settingsPop || settingsPop.hidden) return;
      if (e.target.closest('#settings-pop') || e.target.closest('#btn-settings')) return;
      settingsPop.hidden = true;
    });
    $('#btn-toggle-sidebar')?.addEventListener('click', toggleSidebar);
    $('#btn-save')?.addEventListener('click', () => saveActive());
    $('#btn-open-folder')?.addEventListener('click', openFolderModal);
    $('#btn-welcome-open')?.addEventListener('click', openFolderModal);
    $('#btn-refresh')?.addEventListener('click', () => refreshTree().catch(alert));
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
    el.searchCase?.addEventListener('change', runSearch);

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

    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        openQuickOpen();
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
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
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
        closeQuickOpen();
        closeSearchOverlay();
        if (el.folderModal && !el.folderModal.hidden) closeFolderModal();
        if (el.promptModal && !el.promptModal.hidden) el.promptModal.hidden = true;
      }
    });

    window.addEventListener('beforeunload', (e) => {
      flushAllPanes();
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
    state.autosave = store.getItem('md-autosave') === '1';
  }

  // ───────── Init ─────────
  async function init() {
    await store.init();
    loadSettings();
    // Clear legacy IR preference — product is Feishu-style WYSIWYG
    store.removeItem('md-mode');
    state.editorMode = 'wysiwyg';
    applyContentWidth(state.contentWidth);
    applyTheme(state.theme);
    applyChromeVisibility();
    if (el.statusMode) el.statusMode.textContent = 'WYSIWYG';

    setupSidebarResizer();
    setupOutlineHover();
    setupWindowControls();
    bindEvents();

    if (!API_TOKEN) {
      // Every /api call would 403. Say so instead of showing an empty shell.
      showTokenBanner(
        '缺少访问令牌：请使用启动时控制台打印的带 ?token=… 的地址打开本页面。'
      );
      el.welcome.hidden = false;
      el.panes.hidden = true;
      return;
    }

    connectWs();

    if (isDesktopApp()) {
      if (typeof window.desktop.onOpenFolder === 'function') {
        window.desktop.onOpenFolder((folder) => {
          if (folder) confirmOpenFolder(folder).catch((e) => alert(e.message));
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
            const dirty = [...state.docs.values()].filter(isDirty);
            // Write drafts synchronously — bypass the 800ms debounce, the app
            // may be seconds from exit.
            for (const d of dirty) {
              clearTimeout(d.draftTimer);
              writeDraft(d);
            }
            window.desktop.sendDirtyState(gen, dirty.map((d) => d.path));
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

    const last = store.getItem('md-last-workspace');
    if (last) {
      try {
        await openWorkspace(last);
      } catch {
        /* ignore */
      }
    }
  }

  init();
})();
