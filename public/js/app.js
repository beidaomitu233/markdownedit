/* Markdown local editor — client */

(() => {
  'use strict';

  // ---------- State ----------
  const state = {
    workspace: null,
    workspaceName: null,
    tree: [],
    expanded: new Set(),
    openTabs: [], // { path, name, content, savedContent, mtime }
    activePath: null,
    view: localStorage.getItem('md-view') || 'live',
    theme: localStorage.getItem('md-theme') || 'dark',
    sidebarCollapsed: localStorage.getItem('md-sidebar') === '1',
    contextTarget: null, // tree node path
    suppressFsRefresh: false,
    renderTimer: null,
    saveTimer: null,
    ws: null,
  };

  // ---------- DOM ----------
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  const el = {
    html: document.documentElement,
    fileTree: $('#file-tree'),
    treeEmpty: $('#tree-empty'),
    workspaceLabel: $('#workspace-label'),
    welcome: $('#welcome'),
    editorWorkspace: $('#editor-workspace'),
    sourceEditor: $('#source-editor'),
    previewPane: $('#preview-pane'),
    lineNumbers: $('#line-numbers'),
    tabs: $('#tabs'),
    statusPath: $('#status-path'),
    statusDirty: $('#status-dirty'),
    statusWords: $('#status-words'),
    windowTitle: $('#window-title'),
    sidebar: $('#sidebar'),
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
  };

  // ---------- Theme ----------
  function applyTheme(theme) {
    state.theme = theme;
    el.html.setAttribute('data-theme', theme);
    localStorage.setItem('md-theme', theme);
    const hljsLink = $('#hljs-theme');
    if (hljsLink) {
      hljsLink.href =
        theme === 'dark'
          ? 'https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/styles/github-dark.min.css'
          : 'https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.11.1/build/styles/github.min.css';
    }
  }

  function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  }

  // ---------- API ----------
  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }

  // ---------- WebSocket FS watch ----------
  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    state.ws = ws;

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === 'fs') {
        onFsEvent(msg);
      } else if (msg.type === 'workspace') {
        state.workspace = msg.root;
        state.workspaceName = msg.name;
      }
    };

    ws.onclose = () => {
      setTimeout(connectWs, 1500);
    };
  }

  let fsRefreshTimer = null;
  function onFsEvent(msg) {
    if (state.suppressFsRefresh) return;
    // Debounce full tree refresh
    clearTimeout(fsRefreshTimer);
    fsRefreshTimer = setTimeout(async () => {
      try {
        await refreshTree();
        // If active file deleted externally
        if (
          (msg.event === 'unlink' || msg.event === 'unlinkDir') &&
          state.activePath &&
          (state.activePath === msg.path || state.activePath.startsWith(msg.path + '/'))
        ) {
          // keep buffer but mark
          updateStatus();
        }
        // External change to open file
        if (msg.event === 'change' && state.openTabs.some((t) => t.path === msg.path)) {
          const tab = state.openTabs.find((t) => t.path === msg.path);
          if (tab && !isDirty(tab)) {
            const file = await api(`/api/file?path=${encodeURIComponent(msg.path)}`);
            tab.content = file.content;
            tab.savedContent = file.content;
            tab.mtime = file.mtime;
            if (state.activePath === msg.path) {
              setEditorContent(file.content, false);
            }
            renderTabs();
          }
        }
      } catch {
        /* ignore */
      }
    }, 180);
  }

  // ---------- Tree ----------
  async function openWorkspace(folderPath) {
    const data = await api('/api/workspace/open', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    });
    state.workspace = data.root;
    state.workspaceName = data.name;
    state.tree = data.tree || [];
    // expand root-level dirs by default (first level)
    state.expanded = new Set(
      state.tree.filter((n) => n.type === 'dir').slice(0, 8).map((n) => n.path)
    );
    localStorage.setItem('md-last-workspace', data.root);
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

  function iconFor(node) {
    if (node.type === 'dir') return { cls: 'folder', text: '📁' };
    if (node.ext === '.md' || node.ext === '.markdown' || node.ext === '.mdx')
      return { cls: 'md', text: 'M' };
    return { cls: 'file', text: '📄' };
  }

  function renderTree() {
    el.fileTree.innerHTML = '';
    if (!state.tree.length && state.workspace) {
      el.fileTree.innerHTML =
        '<div style="padding:12px;color:var(--fg-muted);font-size:12px;">文件夹为空</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const node of state.tree) {
      frag.appendChild(renderNode(node, 0));
    }
    el.fileTree.appendChild(frag);
  }

  function renderNode(node, depth) {
    const wrap = document.createElement('div');
    wrap.className = 'tree-node';
    wrap.dataset.path = node.path;
    wrap.dataset.type = node.type;

    const row = document.createElement('div');
    row.className = 'tree-item';
    if (state.activePath === node.path) row.classList.add('active');
    const tab = state.openTabs.find((t) => t.path === node.path);
    if (tab && isDirty(tab)) row.classList.add('dirty');

    for (let i = 0; i < depth; i++) {
      const ind = document.createElement('span');
      ind.className = 'tree-indent';
      row.appendChild(ind);
    }

    const twistie = document.createElement('span');
    twistie.className = 'tree-twistie' + (node.type === 'file' ? ' empty' : '');
    if (node.type === 'dir') {
      const open = state.expanded.has(node.path);
      twistie.textContent = open ? '▼' : '▶';
      twistie.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleExpand(node.path);
      });
    }
    row.appendChild(twistie);

    const ic = iconFor(node);
    const icon = document.createElement('span');
    icon.className = `tree-icon ${ic.cls}`;
    if (ic.cls === 'md') {
      icon.textContent = 'M';
      icon.style.fontWeight = '700';
      icon.style.fontSize = '11px';
    } else {
      icon.textContent = ic.text;
    }
    row.appendChild(icon);

    const name = document.createElement('span');
    name.className = 'tree-name';
    name.textContent = node.name;
    name.title = node.path;
    row.appendChild(name);

    row.addEventListener('click', () => {
      if (node.type === 'dir') {
        toggleExpand(node.path);
      } else {
        openFile(node.path);
      }
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, node);
    });

    wrap.appendChild(row);

    if (node.type === 'dir' && node.children) {
      const kids = document.createElement('div');
      kids.className = 'tree-children' + (state.expanded.has(node.path) ? '' : ' collapsed');
      for (const child of node.children) {
        kids.appendChild(renderNode(child, depth + 1));
      }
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
      cur = cur ? cur + '/' + parts[i] : parts[i];
      state.expanded.add(cur);
    }
  }

  // ---------- Tabs & files ----------
  function isDirty(tab) {
    return tab.content !== tab.savedContent;
  }

  async function openFile(relPath) {
    let tab = state.openTabs.find((t) => t.path === relPath);
    if (!tab) {
      const file = await api(`/api/file?path=${encodeURIComponent(relPath)}`);
      tab = {
        path: file.path,
        name: file.name,
        content: file.content,
        savedContent: file.content,
        mtime: file.mtime,
      };
      state.openTabs.push(tab);
    }
    state.activePath = tab.path;
    expandParents(tab.path);
    showEditor();
    setEditorContent(tab.content, false);
    renderTabs();
    renderTree();
    updateStatus();
    el.btnSave.disabled = !isDirty(tab);
  }

  function showEditor() {
    el.welcome.hidden = true;
    el.editorWorkspace.hidden = false;
    el.tabs.hidden = false;
    applyView(state.view);
  }

  function showWelcome() {
    el.welcome.hidden = false;
    el.editorWorkspace.hidden = true;
    el.tabs.hidden = true;
    state.activePath = null;
    el.windowTitle.textContent = 'Markdown 本地编辑器';
    el.statusPath.textContent = '—';
    el.statusDirty.textContent = '';
    el.btnSave.disabled = true;
  }

  function getActiveTab() {
    return state.openTabs.find((t) => t.path === state.activePath) || null;
  }

  function setEditorContent(text, markDirty) {
    el.sourceEditor.value = text;
    updateLineNumbers();
    renderPreview();
    if (state.view === 'live') {
      // keep live pane in sync via preview (read-only live shows rendered)
      // source remains source of truth; live mode uses source + rendered dual
    }
    if (markDirty) {
      const tab = getActiveTab();
      if (tab) {
        tab.content = text;
        el.btnSave.disabled = !isDirty(tab);
        updateStatus();
        renderTabs();
        renderTree();
      }
    }
  }

  function onSourceInput() {
    const tab = getActiveTab();
    if (!tab) return;
    tab.content = el.sourceEditor.value;
    el.btnSave.disabled = !isDirty(tab);
    updateStatus();
    renderTabs();
    // debounce preview
    clearTimeout(state.renderTimer);
    state.renderTimer = setTimeout(() => {
      renderPreview();
      renderTree();
    }, 80);
    updateLineNumbers();
  }

  async function saveActive() {
    const tab = getActiveTab();
    if (!tab || !isDirty(tab)) return;
    state.suppressFsRefresh = true;
    try {
      const res = await api('/api/file', {
        method: 'PUT',
        body: JSON.stringify({ path: tab.path, content: tab.content }),
      });
      tab.savedContent = tab.content;
      tab.mtime = res.mtime;
      el.btnSave.disabled = true;
      updateStatus();
      renderTabs();
      renderTree();
    } finally {
      setTimeout(() => {
        state.suppressFsRefresh = false;
      }, 400);
    }
  }

  function closeTab(path) {
    const idx = state.openTabs.findIndex((t) => t.path === path);
    if (idx < 0) return;
    const tab = state.openTabs[idx];
    if (isDirty(tab)) {
      const ok = confirm(`「${tab.name}」有未保存更改，确定关闭？`);
      if (!ok) return;
    }
    state.openTabs.splice(idx, 1);
    if (state.activePath === path) {
      const next = state.openTabs[idx] || state.openTabs[idx - 1] || null;
      if (next) {
        state.activePath = next.path;
        setEditorContent(next.content, false);
      } else {
        showWelcome();
      }
    }
    renderTabs();
    renderTree();
    updateStatus();
  }

  function renderTabs() {
    el.tabs.innerHTML = '';
    for (const tab of state.openTabs) {
      const t = document.createElement('div');
      t.className = 'tab' + (tab.path === state.activePath ? ' active' : '') + (isDirty(tab) ? ' dirty' : '');
      t.title = tab.path;
      const name = document.createElement('span');
      name.className = 'tab-name';
      name.textContent = tab.name;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'tab-close';
      close.textContent = '×';
      close.title = '关闭';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(tab.path);
      });
      t.appendChild(name);
      t.appendChild(close);
      t.addEventListener('click', () => {
        if (state.activePath === tab.path) return;
        // flush current
        const cur = getActiveTab();
        if (cur) cur.content = el.sourceEditor.value;
        state.activePath = tab.path;
        setEditorContent(tab.content, false);
        renderTabs();
        renderTree();
        updateStatus();
        el.btnSave.disabled = !isDirty(tab);
      });
      el.tabs.appendChild(t);
    }
  }

  function updateStatus() {
    const tab = getActiveTab();
    if (!tab) {
      el.statusPath.textContent = state.workspace || '—';
      el.statusDirty.textContent = '';
      el.statusWords.textContent = '0 字';
      el.windowTitle.textContent = 'Markdown 本地编辑器';
      return;
    }
    el.statusPath.textContent = tab.path;
    el.statusDirty.textContent = isDirty(tab) ? '未保存' : '已保存';
    const text = tab.content || '';
    const words = text.replace(/\s+/g, '').length;
    el.statusWords.textContent = `${words} 字`;
    el.windowTitle.textContent = `${isDirty(tab) ? '● ' : ''}${tab.name} — ${state.workspaceName || ''}`;
  }

  // ---------- Markdown render ----------
  function setupMarked() {
    if (typeof marked === 'undefined') return;
    marked.setOptions({ gfm: true, breaks: false });
    marked.use({
      renderer: {
        code({ text, lang }) {
          const language = (lang || '').match(/\S*/)?.[0] || '';
          let html = text;
          if (typeof hljs !== 'undefined') {
            try {
              if (language && hljs.getLanguage(language)) {
                html = hljs.highlight(text, { language }).value;
              } else {
                html = hljs.highlightAuto(text).value;
              }
            } catch {
              html = text
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            }
          } else {
            html = text
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
          }
          const cls = language ? ` class="hljs language-${language}"` : ' class="hljs"';
          return `<pre><code${cls}>${html}</code></pre>\n`;
        },
      },
    });
  }

  function renderPreview() {
    const text = el.sourceEditor.value;
    if (typeof marked === 'undefined') {
      el.previewPane.textContent = text;
      return;
    }
    el.previewPane.innerHTML = marked.parse(text || '');
    el.previewPane.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.disabled = true;
    });
  }

  function updateLineNumbers() {
    const lines = el.sourceEditor.value.split('\n').length;
    const nums = [];
    for (let i = 1; i <= lines; i++) nums.push(String(i));
    el.lineNumbers.textContent = nums.join('\n');
    el.lineNumbers.scrollTop = el.sourceEditor.scrollTop;
  }

  // ---------- View modes ----------
  function applyView(view) {
    state.view = view;
    localStorage.setItem('md-view', view);
    $$('.view-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));

    el.editorWorkspace.classList.remove('view-live', 'view-source', 'view-split', 'view-preview');
    el.sourceEditor.classList.remove('typora-write');
    el.editorWorkspace.dataset.live = '0';

    // Reset source chrome
    el.lineNumbers.hidden = true;
    el.sourceEditor.style.fontFamily = '';
    el.sourceEditor.style.fontSize = '';
    el.sourceEditor.style.lineHeight = '';
    el.sourceEditor.style.padding = '';
    el.sourceEditor.style.maxWidth = '';

    if (view === 'live') {
      // Typora writing: document-like source editor (no line numbers)
      el.editorWorkspace.classList.add('view-source');
      el.editorWorkspace.dataset.live = '1';
      el.sourceEditor.classList.add('typora-write');
      el.sourceEditor.style.fontFamily = 'var(--font-editor)';
      el.sourceEditor.style.fontSize = '16px';
      el.sourceEditor.style.lineHeight = '1.75';
      el.sourceEditor.style.padding = '32px 48px 80px';
      el.sourceEditor.style.maxWidth = '860px';
    } else {
      el.editorWorkspace.classList.add(`view-${view}`);
      if (view === 'source' || view === 'split') {
        el.lineNumbers.hidden = false;
        updateLineNumbers();
      }
    }
    renderPreview();
  }

  // ---------- Create / rename / delete ----------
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

  function parentDirOf(targetPath, isDir) {
    if (!targetPath) return '';
    if (isDir) return targetPath;
    const i = targetPath.lastIndexOf('/');
    return i >= 0 ? targetPath.slice(0, i) : '';
  }

  async function createFile(baseDir = '') {
    if (!state.workspace) return;
    const name = await promptName('新建文件', 'untitled.md');
    if (!name) return;
    const rel = baseDir ? `${baseDir}/${name}` : name;
    state.suppressFsRefresh = true;
    try {
      await api('/api/file', {
        method: 'POST',
        body: JSON.stringify({ path: rel, content: `# ${name.replace(/\.md$/i, '')}\n\n`, type: 'file' }),
      });
      if (baseDir) state.expanded.add(baseDir);
      await refreshTree();
      await openFile(rel);
    } catch (e) {
      alert(e.message);
    } finally {
      setTimeout(() => {
        state.suppressFsRefresh = false;
      }, 400);
    }
  }

  async function createFolder(baseDir = '') {
    if (!state.workspace) return;
    const name = await promptName('新建文件夹', 'new-folder');
    if (!name) return;
    const rel = baseDir ? `${baseDir}/${name}` : name;
    state.suppressFsRefresh = true;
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
        state.suppressFsRefresh = false;
      }, 400);
    }
  }

  async function renameNode(node) {
    const newName = await promptName('重命名', node.name);
    if (!newName || newName === node.name) return;
    state.suppressFsRefresh = true;
    try {
      const res = await api('/api/rename', {
        method: 'POST',
        body: JSON.stringify({ path: node.path, newName }),
      });
      // update tabs
      for (const tab of state.openTabs) {
        if (tab.path === node.path) {
          tab.path = res.path;
          tab.name = newName;
        } else if (tab.path.startsWith(node.path + '/')) {
          tab.path = res.path + tab.path.slice(node.path.length);
        }
      }
      if (state.activePath === node.path) state.activePath = res.path;
      else if (state.activePath && state.activePath.startsWith(node.path + '/')) {
        state.activePath = res.path + state.activePath.slice(node.path.length);
      }
      // fix expanded
      if (state.expanded.has(node.path)) {
        state.expanded.delete(node.path);
        state.expanded.add(res.path);
      }
      await refreshTree();
      renderTabs();
      updateStatus();
    } catch (e) {
      alert(e.message);
    } finally {
      setTimeout(() => {
        state.suppressFsRefresh = false;
      }, 400);
    }
  }

  async function deleteNode(node) {
    const ok = confirm(`确定删除「${node.name}」？此操作不可撤销。`);
    if (!ok) return;
    state.suppressFsRefresh = true;
    try {
      await api('/api/file', {
        method: 'DELETE',
        body: JSON.stringify({ path: node.path }),
      });
      // close related tabs
      const toClose = state.openTabs
        .filter((t) => t.path === node.path || t.path.startsWith(node.path + '/'))
        .map((t) => t.path);
      for (const p of toClose) {
        const idx = state.openTabs.findIndex((t) => t.path === p);
        if (idx >= 0) state.openTabs.splice(idx, 1);
      }
      if (
        state.activePath === node.path ||
        (state.activePath && state.activePath.startsWith(node.path + '/'))
      ) {
        const next = state.openTabs[0];
        if (next) {
          state.activePath = next.path;
          setEditorContent(next.content, false);
        } else {
          showWelcome();
        }
      }
      await refreshTree();
      renderTabs();
      updateStatus();
    } catch (e) {
      alert(e.message);
    } finally {
      setTimeout(() => {
        state.suppressFsRefresh = false;
      }, 400);
    }
  }

  // ---------- Context menu ----------
  function showContextMenu(x, y, node) {
    state.contextTarget = node;
    const menu = el.contextMenu;
    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const rect = menu.getBoundingClientRect();
    let left = x;
    let top = y;
    if (left + rect.width > window.innerWidth) left = window.innerWidth - rect.width - 8;
    if (top + rect.height > window.innerHeight) top = window.innerHeight - rect.height - 8;
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  function hideContextMenu() {
    el.contextMenu.hidden = true;
    state.contextTarget = null;
  }

  // ---------- Folder picker ----------
  let browsePath = '';

  async function openFolderModal() {
    el.folderModal.hidden = false;
    el.folderPathInput.value = state.workspace || localStorage.getItem('md-last-workspace') || '';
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
        (navigator.platform.toLowerCase().includes('win') ? 'C:\\' : '/');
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
        item.addEventListener('dblclick', async () => {
          await confirmOpenFolder(d.path);
        });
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

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------- Sidebar resize ----------
  function setupResizer() {
    const resizer = $('#sidebar-resizer');
    let dragging = false;
    resizer.addEventListener('mousedown', (e) => {
      dragging = true;
      resizer.classList.add('dragging');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const w = Math.min(480, Math.max(180, e.clientX));
      document.documentElement.style.setProperty('--sidebar-width', w + 'px');
      localStorage.setItem('md-sidebar-w', String(w));
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove('dragging');
    });
    const saved = localStorage.getItem('md-sidebar-w');
    if (saved) document.documentElement.style.setProperty('--sidebar-width', saved + 'px');
  }

  function toggleSidebar() {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    el.sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
    localStorage.setItem('md-sidebar', state.sidebarCollapsed ? '1' : '0');
  }

  // ---------- Events ----------
  function bindEvents() {
    $('#btn-theme').addEventListener('click', toggleTheme);
    $('#btn-save').addEventListener('click', () => saveActive());
    $('#btn-open-folder').addEventListener('click', openFolderModal);
    $('#btn-welcome-open').addEventListener('click', openFolderModal);
    $('#btn-refresh').addEventListener('click', () => refreshTree().catch(alert));
    $('#btn-new-file').addEventListener('click', () => createFile(''));
    $('#btn-new-folder').addEventListener('click', () => createFolder(''));
    $('#btn-collapse-sidebar').addEventListener('click', toggleSidebar);
    $('#modal-close').addEventListener('click', closeFolderModal);
    $('#btn-open-path').addEventListener('click', async () => {
      const p = el.folderPathInput.value.trim();
      if (!p) return;
      await confirmOpenFolder(p);
    });
    el.folderPathInput.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        const p = el.folderPathInput.value.trim();
        if (p) await confirmOpenFolder(p);
      }
    });
    $('#btn-browse-up').addEventListener('click', async () => {
      if (!browsePath) return;
      const parent = browsePath.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '') || browsePath;
      // Windows root
      if (/^[a-zA-Z]:\\?$/.test(browsePath) || browsePath === '/' || parent === browsePath) return;
      const up = browsePath.endsWith('\\') || browsePath.endsWith('/')
        ? browsePath.slice(0, -1)
        : browsePath;
      const idx = Math.max(up.lastIndexOf('\\'), up.lastIndexOf('/'));
      if (idx <= 0) {
        // go to drive root
        if (/^[a-zA-Z]:/.test(up)) await loadBrowse(up.slice(0, 2) + '\\');
        return;
      }
      let parentPath = up.slice(0, idx);
      if (/^[a-zA-Z]:$/.test(parentPath)) parentPath += '\\';
      await loadBrowse(parentPath);
    });

    el.folderModal.addEventListener('click', (e) => {
      if (e.target === el.folderModal) closeFolderModal();
    });

    $$('.view-btn').forEach((btn) => {
      btn.addEventListener('click', () => applyView(btn.dataset.view));
    });

    el.sourceEditor.addEventListener('input', onSourceInput);
    el.sourceEditor.addEventListener('scroll', () => {
      el.lineNumbers.scrollTop = el.sourceEditor.scrollTop;
    });

    // Tab key inserts spaces
    el.sourceEditor.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const ta = el.sourceEditor;
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const v = ta.value;
        ta.value = v.slice(0, start) + '  ' + v.slice(end);
        ta.selectionStart = ta.selectionEnd = start + 2;
        onSourceInput();
      }
    });

    // Context menu actions
    el.contextMenu.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const node = state.contextTarget;
      hideContextMenu();
      if (!node && action !== 'new-file' && action !== 'new-folder') return;
      const base =
        node && node.type === 'dir'
          ? node.path
          : node
            ? parentDirOf(node.path, false)
            : '';
      if (action === 'new-file') await createFile(base);
      if (action === 'new-folder') await createFolder(base);
      if (action === 'rename' && node) await renameNode(node);
      if (action === 'delete' && node) await deleteNode(node);
      if (action === 'reveal' && node) {
        alert((state.workspace || '') + (node.path ? '\\' + node.path.replace(/\//g, '\\') : ''));
      }
    });

    document.addEventListener('click', (e) => {
      if (!el.contextMenu.hidden && !el.contextMenu.contains(e.target)) hideContextMenu();
    });

    // Tree empty area context
    $('#tree-scroll').addEventListener('contextmenu', (e) => {
      if (e.target.closest('.tree-item')) return;
      if (!state.workspace) return;
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, { path: '', name: state.workspaceName, type: 'dir' });
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveActive();
      }
      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (state.workspace) createFile('');
      }
      if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      }
      if (mod && e.key === '\\') {
        e.preventDefault();
        toggleTheme();
      }
      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openFolderModal();
      }
      if (e.key === 'Escape') {
        hideContextMenu();
        if (!el.folderModal.hidden) closeFolderModal();
        if (!el.promptModal.hidden) el.promptModal.hidden = true;
      }
    });

    // Warn on unload if dirty
    window.addEventListener('beforeunload', (e) => {
      if (state.openTabs.some(isDirty)) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  // ---------- Init ----------
  async function init() {
    applyTheme(state.theme);
    if (state.sidebarCollapsed) el.sidebar.classList.add('collapsed');
    setupMarked();
    setupResizer();
    bindEvents();
    connectWs();
    applyView(state.view);
    showWelcome();

    // Restore last workspace
    const last = localStorage.getItem('md-last-workspace');
    if (last) {
      try {
        await openWorkspace(last);
      } catch {
        /* ignore invalid path */
      }
    }
  }

  init();
})();
