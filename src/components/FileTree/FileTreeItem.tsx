import React, { useState, useCallback, useEffect, useRef } from "react";
import type { CreatingState, FileEntry } from "../../utils/types";
import "./FileTree.css";

interface FileTreeItemProps {
  entry: FileEntry;
  depth: number;
  activePath: string | null;
  onFileClick: (entry: FileEntry) => void;
  onExpandDir: (entry: FileEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  expandedDirs: Set<string>;
  renamingPath: string | null;
  onRenameSubmit: (entry: FileEntry, newName: string) => void;
  onRenameCancel: () => void;
  creating: CreatingState | null;
  onCreateSubmit: (name: string) => void;
  onCreateCancel: () => void;
}

const FileIcon: React.FC<{ name: string; isDir: boolean; expanded?: boolean }> = ({
  name,
  isDir,
  expanded,
}) => {
  if (isDir) {
    return (
      <span className="tree-icon folder-icon">{expanded ? "📂" : "📁"}</span>
    );
  }
  const ext = name.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "md":
    case "mdx":
    case "markdown":
      return <span className="tree-icon md-icon">📝</span>;
    case "json":
      return <span className="tree-icon json-icon">📋</span>;
    case "js":
    case "ts":
    case "jsx":
    case "tsx":
      return <span className="tree-icon code-icon">⚡</span>;
    case "css":
    case "scss":
      return <span className="tree-icon css-icon">🎨</span>;
    case "png":
    case "jpg":
    case "jpeg":
    case "svg":
    case "gif":
    case "webp":
      return <span className="tree-icon img-icon">🖼️</span>;
    case "txt":
      return <span className="tree-icon file-icon">📃</span>;
    default:
      return <span className="tree-icon file-icon">📄</span>;
  }
};

const InlineInput: React.FC<{
  depth: number;
  defaultValue: string;
  placeholder: string;
  icon: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}> = ({ depth, defaultValue, placeholder, icon, onSubmit, onCancel }) => {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div
      className="tree-item creating"
      style={{ paddingLeft: `${depth * 16 + 8}px` }}
    >
      <span className="tree-arrow hidden">▶</span>
      <span className="tree-icon">{icon}</span>
      <input
        ref={inputRef}
        className="rename-input"
        value={value}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const v = value.trim();
            if (v) onSubmit(v);
            else onCancel();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        onBlur={() => {
          const v = value.trim();
          if (v) onSubmit(v);
          else onCancel();
        }}
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
};

export const FileTreeItem: React.FC<FileTreeItemProps> = ({
  entry,
  depth,
  activePath,
  onFileClick,
  onExpandDir,
  onContextMenu,
  expandedDirs,
  renamingPath,
  onRenameSubmit,
  onRenameCancel,
  creating,
  onCreateSubmit,
  onCreateCancel,
}) => {
  const [renameValue, setRenameValue] = useState(entry.name);
  const renameRef = useRef<HTMLInputElement>(null);
  const isExpanded = expandedDirs.has(entry.path);
  const isActive = activePath === entry.path;
  const isRenaming = renamingPath === entry.path;
  const showCreateHere =
    creating && creating.parentPath === entry.path && entry.is_dir && isExpanded;

  useEffect(() => {
    if (isRenaming) {
      setRenameValue(entry.name);
      requestAnimationFrame(() => {
        renameRef.current?.focus();
        renameRef.current?.select();
      });
    }
  }, [isRenaming, entry.name]);

  const handleClick = useCallback(() => {
    if (entry.is_dir) {
      onExpandDir(entry);
    } else {
      onFileClick(entry);
    }
  }, [entry, onExpandDir, onFileClick]);

  const handleRenameKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const v = renameValue.trim();
      if (v && v !== entry.name) onRenameSubmit(entry, v);
      else onRenameCancel();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onRenameCancel();
    }
  };

  return (
    <div className="tree-item-wrapper">
      <div
        className={`tree-item ${isActive ? "active" : ""}`}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
        onClick={handleClick}
        onContextMenu={(e) => onContextMenu(e, entry)}
        onDoubleClick={(e) => {
          if (!entry.is_dir) {
            e.stopPropagation();
          }
        }}
        title={entry.path}
      >
        <span
          className={`tree-arrow ${entry.is_dir ? (isExpanded ? "expanded" : "") : "hidden"}`}
        >
          ▶
        </span>
        <FileIcon name={entry.name} isDir={entry.is_dir} expanded={isExpanded} />
        {isRenaming ? (
          <input
            ref={renameRef}
            className="rename-input"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={handleRenameKeyDown}
            onBlur={() => {
              const v = renameValue.trim();
              if (v && v !== entry.name) onRenameSubmit(entry, v);
              else onRenameCancel();
            }}
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <span className="tree-label">{entry.name}</span>
        )}
      </div>
      {entry.is_dir && isExpanded && (
        <div className="tree-children">
          {showCreateHere && (
            <InlineInput
              depth={depth + 1}
              defaultValue={creating.kind === "file" ? "untitled.md" : "新建文件夹"}
              placeholder={creating.kind === "file" ? "文件名.md" : "文件夹名"}
              icon={creating.kind === "file" ? "📝" : "📁"}
              onSubmit={onCreateSubmit}
              onCancel={onCreateCancel}
            />
          )}
          {entry.children?.map((child) => (
            <FileTreeItem
              key={child.path}
              entry={child}
              depth={depth + 1}
              activePath={activePath}
              onFileClick={onFileClick}
              onExpandDir={onExpandDir}
              onContextMenu={onContextMenu}
              expandedDirs={expandedDirs}
              renamingPath={renamingPath}
              onRenameSubmit={onRenameSubmit}
              onRenameCancel={onRenameCancel}
              creating={creating}
              onCreateSubmit={onCreateSubmit}
              onCreateCancel={onCreateCancel}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export { InlineInput };
