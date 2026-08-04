import React, { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type {
  AppPreferences,
  CreatingState,
  FileEntry,
  OpenTab,
  RecentEntry,
  SearchResult,
} from "./utils/types";
import {
  createDir,
  createFile,
  deleteEntry,
  getPathInfo,
  loadTreeWithExpanded,
  readBinaryFile,
  readDir,
  readFile,
  renameEntry,
  searchInFiles,
  unwatchDirectory,
  watchDirectory,
  writeFile,
} from "./utils/fs";
import { basename, detectFileKind, dirname, joinPath, mimeTypeFor } from "./utils/path";
import { FileTree } from "./components/FileTree/FileTree";
import { MarkdownEditor } from "./components/Editor/MarkdownEditor";
import { MediaPreview } from "./components/Media/MediaPreview";
import { SettingsPanel } from "./components/Settings/SettingsPanel";
import { Tabs } from "./components/Tabs/Tabs";
import { SearchPanel } from "./components/Search/SearchPanel";
import { WelcomeScreen } from "./components/Welcome/WelcomeScreen";
import {
  loadPreferences,
  loadRecent,
  loadSession,
  savePreferences,
  saveRecent,
  saveSession,
} from "./utils/persistence";
import "./App.css";

export default function App() {
  const [rootPath, setRootPath] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [creating, setCreating] = useState<CreatingState | null>(null);
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(280);
  const [isResizing, setIsResizing] = useState(false);
  const [recentEntries, setRecentEntries] = useState<RecentEntry[]>(loadRecent);
  const [statusMsg, setStatusMsg] = useState("");
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [preferences, setPreferences] = useState<AppPreferences>(loadPreferences);

  const rootPathRef = useRef(rootPath);
  const expandedDirsRef = useRef(expandedDirs);
  const tabsRef = useRef(tabs);
  const activePathRef = useRef(activePath);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionRestoredRef = useRef(false);

  useEffect(() => {
    rootPathRef.current = rootPath;
  }, [rootPath]);

  useEffect(() => {
    expandedDirsRef.current = expandedDirs;
  }, [expandedDirs]);

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  useEffect(() => {
    activePathRef.current = activePath;
  }, [activePath]);

  useEffect(() => {
    savePreferences(preferences);
  }, [preferences]);

  const flashStatus = useCallback((message: string) => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    setStatusMsg(message);
    statusTimerRef.current = setTimeout(() => setStatusMsg(""), 2800);
  }, []);

  const addRecent = useCallback((path: string, isDir: boolean) => {
    const entry: RecentEntry = {
      path,
      name: basename(path),
      isDir,
      openedAt: Date.now(),
    };
    const updated = [entry, ...loadRecent().filter((item) => item.path !== path)].slice(0, 12);
    saveRecent(updated);
    setRecentEntries(updated);
  }, []);

  const loadTree = useCallback(async (path: string, expanded?: Set<string>) => {
    try {
      const result = await loadTreeWithExpanded(path, expanded ?? expandedDirsRef.current);
      setEntries(result);
    } catch (error) {
      console.error("Failed to load tree:", error);
      flashStatus("文件树加载失败");
    }
  }, [flashStatus]);

  const openFileByPath = useCallback(async (path: string, recordRecent = true) => {
    const existing = tabsRef.current.find((tab) => tab.path === path);
    if (existing) {
      setActivePath(path);
      setSettingsVisible(false);
      return;
    }

    const name = basename(path);
    const detectedKind = detectFileKind(name);

    try {
      let tab: OpenTab;
      if (detectedKind === "image" || detectedKind === "video") {
        const bytes = await readBinaryFile(path);
        const mimeType = mimeTypeFor(name);
        const mediaUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
        tab = {
          path,
          name,
          content: "",
          isDirty: false,
          kind: detectedKind,
          mediaUrl,
          mimeType,
        };
      } else {
        try {
          const content = await readFile(path);
          tab = { path, name, content, isDirty: false, kind: "text" };
        } catch (error) {
          if (detectedKind === "text") throw error;
          tab = {
            path,
            name,
            content: "",
            isDirty: false,
            kind: "unsupported",
            errorMessage: "文件无法按 UTF-8 文本读取，且没有匹配到受支持的图片或视频格式。",
          };
        }
      }

      setTabs((current) => (current.some((item) => item.path === path) ? current : [...current, tab]));
      setActivePath(path);
      setSettingsVisible(false);
      if (recordRecent) addRecent(path, false);
      flashStatus(`已打开：${name}`);
    } catch (error) {
      console.error("Failed to open file:", error);
      flashStatus(`打开失败：${name}`);
    }
  }, [addRecent, flashStatus]);

  const openFolderPath = useCallback(async (folderPath: string, recordRecent = true) => {
    const previousRoot = rootPathRef.current;
    if (previousRoot && previousRoot !== folderPath) {
      try {
        await unwatchDirectory(previousRoot);
      } catch {
        // Ignore watcher cleanup errors when switching workspace.
      }
    }

    setRootPath(folderPath);
    setExpandedDirs(new Set());
    setCreating(null);
    setRenamingPath(null);
    setSearchVisible(false);
    setSettingsVisible(false);
    await loadTree(folderPath, new Set());

    try {
      await watchDirectory(folderPath);
    } catch (error) {
      console.error("Watch failed:", error);
    }

    if (recordRecent) addRecent(folderPath, true);
    flashStatus(`已打开工作区：${basename(folderPath)}`);
  }, [addRecent, flashStatus, loadTree]);

  const openSingleFile = useCallback(async () => {
    const selected = await open({ directory: false, multiple: false });
    if (typeof selected === "string") await openFileByPath(selected);
  }, [openFileByPath]);

  const openFolder = useCallback(async () => {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") await openFolderPath(selected);
  }, [openFolderPath]);

  const openDefaultTarget = useCallback(() => {
    if (preferences.defaultOpenTarget === "folder") void openFolder();
    else void openSingleFile();
  }, [openFolder, openSingleFile, preferences.defaultOpenTarget]);

  const saveFileByPath = useCallback(async (path: string, silent = false) => {
    const tab = tabsRef.current.find((item) => item.path === path);
    if (!tab || tab.kind !== "text") return;

    try {
      await writeFile(tab.path, tab.content);
      setTabs((current) => current.map((item) => (
        item.path === path ? { ...item, isDirty: false } : item
      )));
      if (!silent) flashStatus(`已保存：${tab.name}`);
    } catch (error) {
      console.error("Failed to save:", error);
      flashStatus(`保存失败：${String(error)}`);
    }
  }, [flashStatus]);

  const saveActiveFile = useCallback(() => {
    const path = activePathRef.current;
    if (path) void saveFileByPath(path);
  }, [saveFileByPath]);

  const handleTabClose = useCallback((path: string) => {
    const tab = tabsRef.current.find((item) => item.path === path);
    if (tab?.isDirty) {
      const confirmed = confirm(`「${tab.name}」尚未保存，确定关闭吗？\n未保存的更改将丢失。`);
      if (!confirmed) return;
    }

    if (tab?.mediaUrl) URL.revokeObjectURL(tab.mediaUrl);
    setTabs((current) => {
      const next = current.filter((item) => item.path !== path);
      if (activePathRef.current === path) {
        setActivePath(next.length > 0 ? next[next.length - 1].path : null);
      }
      return next;
    });
  }, []);

  const startCreate = useCallback((dirPath: string, kind: "file" | "dir") => {
    setRenamingPath(null);
    setCreating({ parentPath: dirPath, kind });
    if (dirPath && dirPath !== rootPathRef.current) {
      setExpandedDirs((current) => new Set(current).add(dirPath));
      void readDir(dirPath, 1)
        .then((children) => setEntries((current) => updateTreeChildren(current, dirPath, children)))
        .catch(() => undefined);
    }
  }, []);

  const handleCreateSubmit = useCallback(async (name: string) => {
    if (!creating || !rootPath) {
      setCreating(null);
      return;
    }

    let fileName = name.trim();
    if (!fileName) {
      setCreating(null);
      return;
    }
    if (creating.kind === "file" && !fileName.includes(".")) fileName += ".md";

    const fullPath = joinPath(creating.parentPath, fileName);
    try {
      if (creating.kind === "file") {
        await createFile(fullPath);
        await loadTree(rootPath);
        setCreating(null);
        await openFileByPath(fullPath);
        flashStatus(`已创建：${fileName}`);
      } else {
        await createDir(fullPath);
        await loadTree(rootPath);
        setCreating(null);
        setExpandedDirs((current) => new Set(current).add(fullPath));
        flashStatus(`已创建文件夹：${fileName}`);
      }
    } catch (error) {
      alert(`创建失败：${String(error)}`);
      setCreating(null);
    }
  }, [creating, flashStatus, loadTree, openFileByPath, rootPath]);

  const handleRename = useCallback(async (entry: FileEntry, newName: string) => {
    if (!newName.trim() || newName === entry.name) {
      setRenamingPath(null);
      return;
    }

    const nextPath = joinPath(dirname(entry.path), newName.trim());
    try {
      await renameEntry(entry.path, nextPath);
      await loadTree(rootPath);
      setTabs((current) => current.map((tab) => {
        if (tab.path === entry.path) return { ...tab, path: nextPath, name: newName.trim() };
        if (entry.is_dir && isNestedPath(tab.path, entry.path)) {
          return { ...tab, path: nextPath + tab.path.slice(entry.path.length) };
        }
        return tab;
      }));
      if (activePath === entry.path) setActivePath(nextPath);
      else if (activePath && entry.is_dir && isNestedPath(activePath, entry.path)) {
        setActivePath(nextPath + activePath.slice(entry.path.length));
      }
      setExpandedDirs((current) => {
        const next = new Set<string>();
        for (const path of current) {
          if (path === entry.path) next.add(nextPath);
          else if (isNestedPath(path, entry.path)) next.add(nextPath + path.slice(entry.path.length));
          else next.add(path);
        }
        return next;
      });
      setRenamingPath(null);
      flashStatus(`已重命名：${newName}`);
    } catch (error) {
      alert(`重命名失败：${String(error)}`);
      setRenamingPath(null);
    }
  }, [activePath, flashStatus, loadTree, rootPath]);

  const handleDelete = useCallback(async (entry: FileEntry) => {
    const confirmed = confirm(
      `确定删除「${entry.name}」吗？\n${entry.is_dir ? "文件夹及其全部内容" : "文件"}将被永久删除。`
    );
    if (!confirmed) return;

    try {
      await deleteEntry(entry.path);
      await loadTree(rootPath);
      for (const tab of tabsRef.current) {
        if ((tab.path === entry.path || (entry.is_dir && isNestedPath(tab.path, entry.path))) && tab.mediaUrl) {
          URL.revokeObjectURL(tab.mediaUrl);
        }
      }
      setTabs((current) => current.filter((tab) => (
        tab.path !== entry.path && !(entry.is_dir && isNestedPath(tab.path, entry.path))
      )));
      if (activePath === entry.path || (activePath && entry.is_dir && isNestedPath(activePath, entry.path))) {
        setActivePath(null);
      }
      flashStatus(`已删除：${entry.name}`);
    } catch (error) {
      alert(`删除失败：${String(error)}`);
    }
  }, [activePath, flashStatus, loadTree, rootPath]);

  const handleSearch = useCallback(async (query: string, pattern: string) => {
    if (!rootPath) return;
    setIsSearching(true);
    try {
      setSearchResults(await searchInFiles(rootPath, query, pattern, 200));
    } catch (error) {
      console.error("Search failed:", error);
      flashStatus("搜索失败");
    } finally {
      setIsSearching(false);
    }
  }, [flashStatus, rootPath]);

  useEffect(() => {
    if (sessionRestoredRef.current) return;
    sessionRestoredRef.current = true;
    if (!preferences.restoreSession) return;

    const session = loadSession();
    if (!session) return;

    void (async () => {
      try {
        if (session.rootPath) await openFolderPath(session.rootPath, false);
        for (const path of session.openPaths || []) {
          await openFileByPath(path, false);
        }
        const availablePaths = new Set((session.openPaths || []));
        if (session.activePath && availablePaths.has(session.activePath)) {
          setActivePath(session.activePath);
        }
      } catch (error) {
        console.error("Session restore failed:", error);
        flashStatus("上次会话恢复失败");
      }
    })();
  }, [flashStatus, openFileByPath, openFolderPath, preferences.restoreSession]);

  useEffect(() => {
    saveSession(rootPath, tabs.map((tab) => tab.path), activePath);
  }, [activePath, rootPath, tabs]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen("file-changed", () => {
      if (!rootPathRef.current) return;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        void loadTree(rootPathRef.current, expandedDirsRef.current);
      }, 250);
    }).then((handler) => {
      unlisten = handler;
    });

    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      unlisten?.();
    };
  }, [loadTree]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "over") {
        setDraggingFiles(true);
        return;
      }
      if (event.payload.type === "leave") {
        setDraggingFiles(false);
        return;
      }
      const payload = event.payload;
      if (payload.type !== "drop") return;

      setDraggingFiles(false);
      void (async () => {
        const files: string[] = [];
        let folder: string | null = null;
        for (const path of payload.paths) {
          try {
            const info = await getPathInfo(path);
            if (info.is_dir && !folder) folder = path;
            else if (info.is_file) files.push(path);
          } catch (error) {
            console.error("Dropped path inspection failed:", error);
          }
        }
        if (folder) await openFolderPath(folder);
        for (const path of files) await openFileByPath(path);
      })();
    }).then((handler) => {
      unlisten = handler;
    });
    return () => unlisten?.();
  }, [openFileByPath, openFolderPath]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.ctrlKey && !event.shiftKey && key === "o") {
        event.preventDefault();
        openDefaultTarget();
      } else if (event.ctrlKey && event.shiftKey && key === "o") {
        event.preventDefault();
        void openFolder();
      } else if (event.ctrlKey && key === "s") {
        event.preventDefault();
        saveActiveFile();
      } else if (event.ctrlKey && event.shiftKey && key === "f" && rootPathRef.current) {
        event.preventDefault();
        setSearchVisible((visible) => !visible);
      } else if (event.ctrlKey && key === "w") {
        event.preventDefault();
        if (activePathRef.current) handleTabClose(activePathRef.current);
      } else if (event.ctrlKey && key === "n" && rootPathRef.current) {
        event.preventDefault();
        startCreate(rootPathRef.current, "file");
      } else if (event.ctrlKey && key === ",") {
        event.preventDefault();
        setSettingsVisible(true);
      } else if (event.key === "Escape" && settingsVisible) {
        setSettingsVisible(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleTabClose, openDefaultTarget, openFolder, saveActiveFile, settingsVisible, startCreate]);

  useEffect(() => {
    const activeTab = tabs.find((tab) => tab.path === activePath);
    if (!preferences.autoSave || activeTab?.kind !== "text" || !activeTab.isDirty) return;
    const timer = setTimeout(() => void saveFileByPath(activeTab.path, true), 800);
    return () => clearTimeout(timer);
  }, [activePath, preferences.autoSave, saveFileByPath, tabs]);

  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      if (isResizing) setSidebarWidth(Math.max(190, Math.min(520, event.clientX)));
    };
    const handleMouseUp = () => setIsResizing(false);
    if (isResizing) {
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    }
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [isResizing]);

  useEffect(() => () => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    for (const tab of tabsRef.current) {
      if (tab.mediaUrl) URL.revokeObjectURL(tab.mediaUrl);
    }
    if (rootPathRef.current) void unwatchDirectory(rootPathRef.current);
  }, []);

  const activeTab = tabs.find((tab) => tab.path === activePath);
  const showWelcome = !rootPath && tabs.length === 0;
  const appClassName = `app ${preferences.wordWrap ? "" : "word-wrap-off"}`.trim();

  return (
    <div
      className={appClassName}
      style={{ "--editor-font-size": `${preferences.fontSize}px` } as React.CSSProperties}
    >
      <div className="titlebar" data-tauri-drag-region>
        <div className="titlebar-left" data-tauri-drag-region>
          <span className="app-icon">M</span>
          <span className="app-title">MarkdownEdit</span>
        </div>
        <div className="titlebar-center" data-tauri-drag-region>
          {settingsVisible
            ? "设置"
            : activeTab
              ? `${activeTab.name}${activeTab.isDirty ? " ●" : ""}`
              : rootPath
                ? basename(rootPath)
                : ""}
        </div>
        <div className="titlebar-right">
          <button className="titlebar-btn" type="button" onClick={() => void openSingleFile()} title="打开文件">
            📄
          </button>
          <button className="titlebar-btn" type="button" onClick={() => void openFolder()} title="打开文件夹 (Ctrl+Shift+O)">
            📂
          </button>
          <button
            className="titlebar-btn"
            type="button"
            disabled={!rootPath}
            onClick={() => setSearchVisible((visible) => !visible)}
            title="全文搜索 (Ctrl+Shift+F)"
          >
            🔍
          </button>
          <button
            className="titlebar-btn"
            type="button"
            disabled={activeTab?.kind !== "text"}
            onClick={saveActiveFile}
            title="保存 (Ctrl+S)"
          >
            💾
          </button>
          <button className="titlebar-btn" type="button" onClick={() => setSettingsVisible(true)} title="设置 (Ctrl+,)">
            ⚙
          </button>
        </div>
      </div>

      <div className="main-layout">
        {settingsVisible ? (
          <SettingsPanel
            preferences={preferences}
            onPreferencesChange={setPreferences}
            onClose={() => setSettingsVisible(false)}
          />
        ) : (
          <>
            {rootPath && (
              <>
                <div className="sidebar" style={{ width: sidebarWidth }}>
                  <FileTree
                    entries={entries}
                    activePath={activePath}
                    rootPath={rootPath}
                    onFileClick={(entry) => void openFileByPath(entry.path)}
                    onExpandDir={async (entry) => {
                      const wasExpanded = expandedDirsRef.current.has(entry.path);
                      setExpandedDirs((current) => {
                        const next = new Set(current);
                        if (next.has(entry.path)) next.delete(entry.path);
                        else next.add(entry.path);
                        return next;
                      });
                      if (!wasExpanded) {
                        try {
                          const children = await readDir(entry.path, 1);
                          setEntries((current) => updateTreeChildren(current, entry.path, children));
                        } catch (error) {
                          console.error("Failed to expand:", error);
                        }
                      }
                    }}
                    onCreateFile={(path) => startCreate(path, "file")}
                    onCreateDir={(path) => startCreate(path, "dir")}
                    onCreateSubmit={handleCreateSubmit}
                    onCreateCancel={() => setCreating(null)}
                    onRename={handleRename}
                    onDelete={handleDelete}
                    onRefresh={() => void loadTree(rootPath)}
                    expandedDirs={expandedDirs}
                    renamingPath={renamingPath}
                    setRenamingPath={setRenamingPath}
                    creating={creating}
                  />
                </div>
                <div className="resize-handle" onMouseDown={() => setIsResizing(true)} />
              </>
            )}

            <div className="editor-area">
              <Tabs
                tabs={tabs}
                activePath={activePath}
                onTabClick={setActivePath}
                onTabClose={handleTabClose}
              />
              {showWelcome ? (
                <WelcomeScreen
                  preferences={preferences}
                  recentEntries={recentEntries}
                  onOpenDefault={openDefaultTarget}
                  onOpenFile={() => void openSingleFile()}
                  onOpenFolder={() => void openFolder()}
                  onOpenRecent={(recent) => {
                    if (recent.isDir) void openFolderPath(recent.path);
                    else void openFileByPath(recent.path);
                  }}
                />
              ) : activeTab?.kind === "text" ? (
                <MarkdownEditor
                  content={activeTab.content}
                  filePath={activeTab.path}
                  onChange={(content) => {
                    const path = activePathRef.current;
                    if (!path) return;
                    setTabs((current) => current.map((tab) => (
                      tab.path === path ? { ...tab, content, isDirty: true } : tab
                    )));
                  }}
                />
              ) : activeTab ? (
                <MediaPreview tab={activeTab} />
              ) : (
                <MarkdownEditor content="" filePath="" onChange={() => undefined} />
              )}
            </div>

            {searchVisible && rootPath && (
              <div className="search-sidebar">
                <SearchPanel
                  visible={searchVisible}
                  results={searchResults}
                  isSearching={isSearching}
                  onSearch={handleSearch}
                  onResultClick={(result) => void openFileByPath(result.file_path)}
                  onClose={() => setSearchVisible(false)}
                />
              </div>
            )}
          </>
        )}
      </div>

      <div className="statusbar">
        <span className="status-left">
          {rootPath ? `📂 ${rootPath}` : activeTab ? activeTab.path : "未打开工作区"}
        </span>
        <span className="status-center">{statusMsg}</span>
        <span className="status-right">
          {activeTab
            ? activeTab.kind === "text"
              ? `${activeTab.name}${activeTab.isDirty ? " · 未保存" : preferences.autoSave ? " · 自动保存" : " · 已保存"}`
              : `${activeTab.name} · ${activeTab.kind === "image" ? "图片" : activeTab.kind === "video" ? "视频" : "只读"}`
            : "就绪"}
        </span>
      </div>

      {draggingFiles && (
        <div className="drop-overlay">
          <div>
            <span>＋</span>
            <strong>松开以打开</strong>
            <p>支持文件、图片、视频和文件夹</p>
          </div>
        </div>
      )}
    </div>
  );
}

function updateTreeChildren(entries: FileEntry[], targetPath: string, children: FileEntry[]): FileEntry[] {
  return entries.map((entry) => {
    if (entry.path === targetPath) return { ...entry, children };
    if (entry.children) {
      return { ...entry, children: updateTreeChildren(entry.children, targetPath, children) };
    }
    return entry;
  });
}

function isNestedPath(path: string, parent: string): boolean {
  return path.startsWith(parent + "\\") || path.startsWith(parent + "/");
}
