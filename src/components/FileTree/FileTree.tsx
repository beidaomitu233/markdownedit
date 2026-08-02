import React, { useState, useCallback } from "react";
import type { CreatingState, FileEntry } from "../../utils/types";
import { FileTreeItem, InlineInput } from "./FileTreeItem";
import { ContextMenu } from "./ContextMenu";
import "./FileTree.css";

interface FileTreeProps {
  entries: FileEntry[];
  activePath: string | null;
  rootPath: string;
  onFileClick: (entry: FileEntry) => void;
  onExpandDir: (entry: FileEntry) => void;
  onCreateFile: (dirPath: string) => void;
  onCreateDir: (dirPath: string) => void;
  onCreateSubmit: (name: string) => void;
  onCreateCancel: () => void;
  onRename: (entry: FileEntry, newName: string) => void;
  onDelete: (entry: FileEntry) => void;
  onRefresh: () => void;
  expandedDirs: Set<string>;
  renamingPath: string | null;
  setRenamingPath: (path: string | null) => void;
  creating: CreatingState | null;
}

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  entry: FileEntry | null;
}

export const FileTree: React.FC<FileTreeProps> = ({
  entries,
  activePath,
  rootPath,
  onFileClick,
  onExpandDir,
  onCreateFile,
  onCreateDir,
  onCreateSubmit,
  onCreateCancel,
  onRename,
  onDelete,
  onRefresh,
  expandedDirs,
  renamingPath,
  setRenamingPath,
  creating,
}) => {
  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    visible: false,
    x: 0,
    y: 0,
    entry: null,
  });

  const handleContextMenu = useCallback((e: React.MouseEvent, entry: FileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ visible: true, x: e.clientX, y: e.clientY, entry });
  }, []);

  const handleBlankContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({ visible: true, x: e.clientX, y: e.clientY, entry: null });
  }, []);

  const closeContextMenu = useCallback(() => {
    setContextMenu((prev) => ({ ...prev, visible: false }));
  }, []);

  const handleRenameSubmit = useCallback(
    (entry: FileEntry, newName: string) => {
      onRename(entry, newName);
      setRenamingPath(null);
    },
    [onRename, setRenamingPath]
  );

  const rootName = rootPath.split(/[/\\]/).pop() || rootPath;
  const showRootCreate = creating && creating.parentPath === rootPath;

  return (
    <div className="file-tree" onClick={closeContextMenu}>
      <div className="tree-header">
        <span className="tree-title" title={rootPath}>
          {rootName.toUpperCase()}
        </span>
        <div className="tree-actions">
          <button
            className="tree-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              onCreateFile(rootPath);
            }}
            title="新建文件"
          >
            ＋
          </button>
          <button
            className="tree-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              onCreateDir(rootPath);
            }}
            title="新建文件夹"
          >
            📁
          </button>
          <button
            className="tree-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              onRefresh();
            }}
            title="刷新"
          >
            ↻
          </button>
        </div>
      </div>
      <div className="tree-content" onContextMenu={handleBlankContextMenu}>
        {showRootCreate && (
          <InlineInput
            depth={0}
            defaultValue={creating.kind === "file" ? "untitled.md" : "新建文件夹"}
            placeholder={creating.kind === "file" ? "文件名.md" : "文件夹名"}
            icon={creating.kind === "file" ? "📝" : "📁"}
            onSubmit={onCreateSubmit}
            onCancel={onCreateCancel}
          />
        )}
        {entries.length === 0 && !showRootCreate ? (
          <div className="tree-empty">
            暂无文件
            <br />
            <span className="tree-empty-hint">右键新建，或点击上方 ＋</span>
          </div>
        ) : (
          entries.map((entry) => (
            <FileTreeItem
              key={entry.path}
              entry={entry}
              depth={0}
              activePath={activePath}
              onFileClick={onFileClick}
              onExpandDir={onExpandDir}
              onContextMenu={handleContextMenu}
              expandedDirs={expandedDirs}
              renamingPath={renamingPath}
              onRenameSubmit={handleRenameSubmit}
              onRenameCancel={() => setRenamingPath(null)}
              creating={creating}
              onCreateSubmit={onCreateSubmit}
              onCreateCancel={onCreateCancel}
            />
          ))
        )}
      </div>
      {contextMenu.visible && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entry={contextMenu.entry}
          rootPath={rootPath}
          onClose={closeContextMenu}
          onCreateFile={(dir) => {
            onCreateFile(dir);
            closeContextMenu();
          }}
          onCreateDir={(dir) => {
            onCreateDir(dir);
            closeContextMenu();
          }}
          onRename={(entry) => {
            setRenamingPath(entry.path);
            closeContextMenu();
          }}
          onDelete={(entry) => {
            onDelete(entry);
            closeContextMenu();
          }}
          onRefresh={onRefresh}
        />
      )}
    </div>
  );
};
