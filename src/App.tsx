import React, { useState, useCallback, useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import type {
  FileEntry,
  OpenTab,
  SearchResult,
  RecentEntry,
  CreatingState,
} from "./utils/types";
import {
  readDir,
  readFile,
  writeFile,
  createFile,
  createDir,
  renameEntry,
  deleteEntry,
  searchInFiles,
  watchDirectory,
  unwatchDirectory,
  loadTreeWithExpanded,
} from "./utils/fs";
import { joinPath, basename, dirname } from "./utils/path";
import { FileTree } from "./components/FileTree/FileTree";
import { MarkdownEditor } from "./components/Editor/MarkdownEditor";
import { Tabs } from "./components/Tabs/Tabs";
import { SearchPanel } from "./components/Search/SearchPanel";
import "./App.css";

const RECENT_KEY = "markdown-edit-recent";
const SESSION_KEY = "markdown-edit-session";

function loadRecent(): RecentEntry[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveRecent(entries: RecentEntry[]) {
  localStorage.setItem(RECENT_KEY, JSON.stringify(entries.slice(0, 10)));
}

interface SessionData {
  rootPath: string;
  openPaths: string[];
  activePath: string | null;
}

function loadSession(): SessionData | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

function saveSession(rootPath: string, openPaths: string[], activePath: string | null) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ rootPath, openPaths, activePath }));
}

export default function App() {
  const [rootPath, setRootPath] = useState<string>("");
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
  const [recentFolders, setRecentFolders] = useState<RecentEntry[]>(loadRecent);
  const [showWelcome, setShowWelcome] = useState(true);
  const [statusMsg, setStatusMsg] = useState("");

  const sidebarRef = useRef<HTMLDivElement>(null);
  const rootPathRef = useRef(rootPath);
  const expandedDirsRef = useRef(expandedDirs);
  const tabsRef = useRef(tabs);
  const activePathRef = useRef(activePath);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  const flashStatus = useCallback((msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(""), 2500);
  }, []);

  const loadTree = useCallback(async (path: string, expanded?: Set<string>) => {
    try {
      const exp = expanded ?? expandedDirsRef.current;
      const result = await loadTreeWithExpanded(path, exp);
      setEntries(result);
    } catch (e) {
      console.error("Failed to load tree:", e);
    }
  }, []);

  const openFolderPath = useCallback(
    async (folderPath: string) => {
      const prev = rootPathRef.current;
      if (prev && prev !== folderPath) {
        try {
          await unwatchDirectory(prev);
        } catch {
          /* ignore */
        }
      }

      setRootPath(folderPath);
      setShowWelcome(false);
      setExpandedDirs(new Set());
      setCreating(null);
      setRenamingPath(null);
      await loadTree(folderPath, new Set());
      try {
        await watchDirectory(folderPath);
      } catch (e) {
        console.error("Watch failed:", e);
      }

      const entry: RecentEntry = {
        path: folderPath,
        name: basename(folderPath),
        isDir: true,
        openedAt: Date.now(),
      };
      const updated = [entry, ...loadRecent().filter((r) => r.path !== folderPath)].slice(0, 10);
      saveRecent(updated);
      setRecentFolders(updated);
      flashStatus(`已打开: ${entry.name}`);
    },
    [loadTree, flashStatus]
  );

  const openFolder = useCallback(async () => {
    const selected = await open({ directory: true, multiple: false });
    if (selected) {
      await openFolderPath(selected as string);
    }
  }, [openFolderPath]);

  const openFileByPath = useCallback(async (path: string) => {
    try {
      const existing = tabsRef.current.find((t) => t.path === path);
      if (existing) {
        setActivePath(path);
        return;
      }
      const content = await readFile(path);
      const name = basename(path);
      setTabs((prev) => {
        if (prev.find((t) => t.path === path)) return prev;
        return [...prev, { path, name, content, isDirty: false }];
      });
      setActivePath(path);
      setShowWelcome(false);
    } catch (e) {
      console.error("Failed to open file:", e);
      flashStatus(`打开失败: ${basename(path)}`);
    }
  }, [flashStatus]);

  // Restore session once on mount
  useEffect(() => {
    if (sessionRestoredRef.current) return;
    sessionRestoredRef.current = true;

    (async () => {
      const session = loadSession();
      if (!session?.rootPath) return;

      try {
        setRootPath(session.rootPath);
        setShowWelcome(false);
        await loadTree(session.rootPath, new Set());
        await watchDirectory(session.rootPath);

        const openPaths = session.openPaths || [];
        for (const p of openPaths) {
          try {
            const content = await readFile(p);
            setTabs((prev) => {
              if (prev.find((t) => t.path === p)) return prev;
              return [...prev, { path: p, name: basename(p), content, isDirty: false }];
            });
          } catch {
            /* file may have been deleted */
          }
        }
        if (session.activePath) {
          setActivePath(session.activePath);
        } else if (openPaths.length > 0) {
          setActivePath(openPaths[openPaths.length - 1]);
        }

        const entry: RecentEntry = {
          path: session.rootPath,
          name: basename(session.rootPath),
          isDir: true,
          openedAt: Date.now(),
        };
        const updated = [entry, ...loadRecent().filter((r) => r.path !== session.rootPath)].slice(
          0,
          10
        );
        saveRecent(updated);
        setRecentFolders(updated);
      } catch (e) {
        console.error("Session restore failed:", e);
        setShowWelcome(true);
      }
    })();
  }, [loadTree]);

  // Persist session
  useEffect(() => {
    if (rootPath) {
      saveSession(
        rootPath,
        tabs.map((t) => t.path),
        activePath
      );
    }
  }, [rootPath, tabs, activePath]);

  // File system watcher → refresh tree (debounced, keep expanded)
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;

    listen("file-changed", () => {
      if (!rootPathRef.current) return;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        loadTree(rootPathRef.current, expandedDirsRef.current);
      }, 250);
    }).then((fn) => {
      unlistenFn = fn;
    });

    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      unlistenFn?.();
    };
  }, [loadTree]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (e.ctrlKey && !e.shiftKey && key === "o") {
        e.preventDefault();
        openFolder();
      }
      if (e.ctrlKey && !e.shiftKey && key === "s") {
        e.preventDefault();
        void saveActiveFile();
      }
      if (e.ctrlKey && e.shiftKey && key === "f") {
        e.preventDefault();
        setSearchVisible((v) => !v);
      }
      if (e.ctrlKey && key === "w") {
        e.preventDefault();
        if (activePathRef.current) handleTabClose(activePathRef.current);
      }
      if (e.ctrlKey && key === "n" && rootPathRef.current) {
        e.preventDefault();
        startCreate(rootPathRef.current, "file");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openFolder]);

  // Sidebar resize
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isResizing) {
        setSidebarWidth(Math.max(180, Math.min(520, e.clientX)));
      }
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

  const handleFileClick = useCallback(
    (entry: FileEntry) => {
      if (!entry.is_dir) openFileByPath(entry.path);
    },
    [openFileByPath]
  );

  const handleExpandDir = useCallback(
    async (entry: FileEntry) => {
      const wasExpanded = expandedDirsRef.current.has(entry.path);
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        return next;
      });

      if (!wasExpanded) {
        try {
          const children = await readDir(entry.path, 1);
          setEntries((prev) => updateTreeChildren(prev, entry.path, children));
        } catch (e) {
          console.error("Failed to expand:", e);
        }
      }
    },
    []
  );

  const handleEditorChange = useCallback((content: string) => {
    const path = activePathRef.current;
    if (!path) return;
    setTabs((prev) =>
      prev.map((t) => (t.path === path ? { ...t, content, isDirty: true } : t))
    );
  }, []);

  const saveActiveFile = useCallback(async () => {
    const path = activePathRef.current;
    if (!path) return;
    const tab = tabsRef.current.find((t) => t.path === path);
    if (!tab) return;
    try {
      await writeFile(tab.path, tab.content);
      setTabs((prev) =>
        prev.map((t) => (t.path === path ? { ...t, isDirty: false } : t))
      );
      flashStatus(`已保存: ${tab.name}`);
    } catch (e) {
      console.error("Failed to save:", e);
      flashStatus(`保存失败: ${e}`);
    }
  }, [flashStatus]);

  const handleTabClose = useCallback((path: string) => {
    const tab = tabsRef.current.find((t) => t.path === path);
    if (tab?.isDirty) {
      const ok = confirm(`「${tab.name}」尚未保存，确定关闭吗？\n未保存的更改将丢失。`);
      if (!ok) return;
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.path !== path);
      if (activePathRef.current === path) {
        setActivePath(next.length > 0 ? next[next.length - 1].path : null);
      }
      return next;
    });
  }, []);

  const startCreate = useCallback((dirPath: string, kind: "file" | "dir") => {
    setRenamingPath(null);
    setCreating({ parentPath: dirPath, kind });
    // Ensure parent is expanded so inline input is visible
    if (dirPath && dirPath !== rootPathRef.current) {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        next.add(dirPath);
        return next;
      });
      void readDir(dirPath, 1)
        .then((children) => {
          setEntries((prev) => updateTreeChildren(prev, dirPath, children));
        })
        .catch(() => {
          /* ignore */
        });
    }
  }, []);

  const handleCreateFile = useCallback(
    (dirPath: string) => startCreate(dirPath, "file"),
    [startCreate]
  );

  const handleCreateDir = useCallback(
    (dirPath: string) => startCreate(dirPath, "dir"),
    [startCreate]
  );

  const handleCreateSubmit = useCallback(
    async (name: string) => {
      if (!creating || !rootPath) {
        setCreating(null);
        return;
      }
      let fileName = name.trim();
      if (!fileName) {
        setCreating(null);
        return;
      }
      // Auto-append .md for files without extension
      if (creating.kind === "file" && !fileName.includes(".")) {
        fileName = `${fileName}.md`;
      }
      const fullPath = joinPath(creating.parentPath, fileName);
      try {
        if (creating.kind === "file") {
          await createFile(fullPath);
          await loadTree(rootPath);
          setCreating(null);
          await openFileByPath(fullPath);
          flashStatus(`已创建: ${fileName}`);
        } else {
          await createDir(fullPath);
          await loadTree(rootPath);
          setCreating(null);
          setExpandedDirs((prev) => new Set(prev).add(fullPath));
          flashStatus(`已创建文件夹: ${fileName}`);
        }
      } catch (e) {
        alert(`创建失败: ${e}`);
        setCreating(null);
      }
    },
    [creating, rootPath, loadTree, openFileByPath, flashStatus]
  );

  const handleCreateCancel = useCallback(() => setCreating(null), []);

  const handleRename = useCallback(
    async (entry: FileEntry, newName: string) => {
      if (!newName.trim() || newName === entry.name) {
        setRenamingPath(null);
        return;
      }
      const newPath = joinPath(dirname(entry.path), newName.trim());
      try {
        await renameEntry(entry.path, newPath);
        await loadTree(rootPath);
        setTabs((prev) =>
          prev.map((t) => {
            if (t.path === entry.path) {
              return { ...t, path: newPath, name: newName.trim() };
            }
            // Nested files under renamed directory
            if (entry.is_dir && t.path.startsWith(entry.path + "\\")) {
              const rest = t.path.slice(entry.path.length);
              return { ...t, path: newPath + rest };
            }
            if (entry.is_dir && t.path.startsWith(entry.path + "/")) {
              const rest = t.path.slice(entry.path.length);
              return { ...t, path: newPath + rest };
            }
            return t;
          })
        );
        if (activePath === entry.path) setActivePath(newPath);
        else if (activePath?.startsWith(entry.path + "\\") || activePath?.startsWith(entry.path + "/")) {
          setActivePath(newPath + activePath.slice(entry.path.length));
        }
        // Update expanded dirs
        setExpandedDirs((prev) => {
          const next = new Set<string>();
          for (const p of prev) {
            if (p === entry.path) next.add(newPath);
            else if (p.startsWith(entry.path + "\\") || p.startsWith(entry.path + "/")) {
              next.add(newPath + p.slice(entry.path.length));
            } else next.add(p);
          }
          return next;
        });
        setRenamingPath(null);
        flashStatus(`已重命名: ${newName}`);
      } catch (e) {
        alert(`重命名失败: ${e}`);
        setRenamingPath(null);
      }
    },
    [rootPath, loadTree, activePath, flashStatus]
  );

  const handleDelete = useCallback(
    async (entry: FileEntry) => {
      const confirmed = confirm(
        `确定删除「${entry.name}」吗？\n${entry.is_dir ? "文件夹及其全部内容" : "文件"}将被永久删除。`
      );
      if (!confirmed) return;
      try {
        await deleteEntry(entry.path);
        await loadTree(rootPath);
        setTabs((prev) =>
          prev.filter((t) => {
            if (t.path === entry.path) return false;
            if (entry.is_dir && (t.path.startsWith(entry.path + "\\") || t.path.startsWith(entry.path + "/"))) {
              return false;
            }
            return true;
          })
        );
        if (
          activePath === entry.path ||
          (entry.is_dir &&
            activePath &&
            (activePath.startsWith(entry.path + "\\") || activePath.startsWith(entry.path + "/")))
        ) {
          setActivePath(null);
        }
        flashStatus(`已删除: ${entry.name}`);
      } catch (e) {
        alert(`删除失败: ${e}`);
      }
    },
    [rootPath, loadTree, activePath, flashStatus]
  );

  const handleSearch = useCallback(
    async (query: string, pattern: string) => {
      if (!rootPath) return;
      setIsSearching(true);
      try {
        const results = await searchInFiles(rootPath, query, pattern, 200);
        setSearchResults(results);
      } catch (e) {
        console.error("Search failed:", e);
        flashStatus("搜索失败");
      }
      setIsSearching(false);
    },
    [rootPath, flashStatus]
  );

  const handleSearchResultClick = useCallback(
    (result: SearchResult) => {
      openFileByPath(result.file_path);
    },
    [openFileByPath]
  );

  const activeTab = tabs.find((t) => t.path === activePath);

  return (
    <div className="app">
      <div className="titlebar" data-tauri-drag-region>
        <div className="titlebar-left" data-tauri-drag-region>
          <span className="app-icon">📝</span>
          <span className="app-title">MarkdownEdit</span>
        </div>
        <div className="titlebar-center" data-tauri-drag-region>
          {activeTab ? `${activeTab.name}${activeTab.isDirty ? " ●" : ""}` : rootPath ? basename(rootPath) : ""}
        </div>
        <div className="titlebar-right">
          <button className="titlebar-btn" onClick={openFolder} title="打开文件夹 (Ctrl+O)">
            📂
          </button>
          <button
            className="titlebar-btn"
            onClick={() => setSearchVisible((v) => !v)}
            title="搜索 (Ctrl+Shift+F)"
          >
            🔍
          </button>
          <button className="titlebar-btn" onClick={() => void saveActiveFile()} title="保存 (Ctrl+S)">
            💾
          </button>
        </div>
      </div>

      <div className="main-layout">
        {rootPath && (
          <>
            <div className="sidebar" ref={sidebarRef} style={{ width: sidebarWidth }}>
              <FileTree
                entries={entries}
                activePath={activePath}
                rootPath={rootPath}
                onFileClick={handleFileClick}
                onExpandDir={handleExpandDir}
                onCreateFile={handleCreateFile}
                onCreateDir={handleCreateDir}
                onCreateSubmit={handleCreateSubmit}
                onCreateCancel={handleCreateCancel}
                onRename={handleRename}
                onDelete={handleDelete}
                onRefresh={() => loadTree(rootPath)}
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
          {showWelcome && !rootPath ? (
            <div className="welcome-screen">
              <div className="welcome-content">
                <h1>📝 MarkdownEdit</h1>
                <p>轻量本地 Markdown 编辑器 · VS Code 风格资源管理器</p>
                <div className="welcome-actions">
                  <button className="welcome-btn primary" onClick={openFolder}>
                    打开文件夹
                  </button>
                </div>
                {recentFolders.length > 0 && (
                  <div className="recent-section">
                    <h3>最近打开</h3>
                    {recentFolders.map((r) => (
                      <div
                        key={r.path}
                        className="recent-item"
                        onClick={() => void openFolderPath(r.path)}
                      >
                        📁 {r.name}
                        <span className="recent-path">{r.path}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="welcome-shortcuts">
                  <p>
                    <kbd>Ctrl+O</kbd> 打开文件夹
                  </p>
                  <p>
                    <kbd>Ctrl+S</kbd> 保存文件
                  </p>
                  <p>
                    <kbd>Ctrl+N</kbd> 新建文件
                  </p>
                  <p>
                    <kbd>Ctrl+W</kbd> 关闭标签
                  </p>
                  <p>
                    <kbd>Ctrl+Shift+F</kbd> 全文搜索
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <MarkdownEditor
              content={activeTab?.content ?? ""}
              filePath={activePath || ""}
              onChange={handleEditorChange}
            />
          )}
        </div>

        {searchVisible && (
          <div className="search-sidebar">
            <SearchPanel
              visible={searchVisible}
              results={searchResults}
              isSearching={isSearching}
              onSearch={handleSearch}
              onResultClick={handleSearchResultClick}
              onClose={() => setSearchVisible(false)}
            />
          </div>
        )}
      </div>

      <div className="statusbar">
        <span className="status-left">
          {rootPath ? `📂 ${rootPath}` : "未打开文件夹"}
        </span>
        <span className="status-center">{statusMsg}</span>
        <span className="status-right">
          {activeTab ? `${activeTab.name}${activeTab.isDirty ? " · 未保存" : " · 已保存"}` : "就绪"}
        </span>
      </div>
    </div>
  );
}

function updateTreeChildren(
  entries: FileEntry[],
  targetPath: string,
  children: FileEntry[]
): FileEntry[] {
  return entries.map((entry) => {
    if (entry.path === targetPath) {
      return { ...entry, children };
    }
    if (entry.children) {
      return {
        ...entry,
        children: updateTreeChildren(entry.children, targetPath, children),
      };
    }
    return entry;
  });
}
