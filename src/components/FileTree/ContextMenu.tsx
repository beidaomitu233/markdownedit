import React, { useEffect, useRef } from "react";
import type { FileEntry } from "../../utils/types";
import "./FileTree.css";

interface ContextMenuProps {
  x: number;
  y: number;
  entry: FileEntry | null;
  rootPath: string;
  onClose: () => void;
  onCreateFile: (dirPath: string) => void;
  onCreateDir: (dirPath: string) => void;
  onRename: (entry: FileEntry) => void;
  onDelete: (entry: FileEntry) => void;
  onReveal?: (entry: FileEntry) => void;
  onRefresh: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  entry,
  rootPath,
  onClose,
  onCreateFile,
  onCreateDir,
  onRename,
  onDelete,
  onRefresh,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [onClose]);

  // Keep menu inside viewport
  const style: React.CSSProperties = {
    left: Math.min(x, window.innerWidth - 200),
    top: Math.min(y, window.innerHeight - 220),
  };

  const targetDir = entry
    ? entry.is_dir
      ? entry.path
      : entry.path.replace(/[/\\][^/\\]+$/, "")
    : rootPath;

  return (
    <div className="context-menu" ref={menuRef} style={style}>
      <div className="context-menu-item" onClick={() => onCreateFile(targetDir)}>
        <span className="menu-icon">📄</span> 新建文件
      </div>
      <div className="context-menu-item" onClick={() => onCreateDir(targetDir)}>
        <span className="menu-icon">📁</span> 新建文件夹
      </div>
      <div className="context-menu-divider" />
      {entry && (
        <>
          <div className="context-menu-item" onClick={() => onRename(entry)}>
            <span className="menu-icon">✏️</span> 重命名
          </div>
          <div className="context-menu-item danger" onClick={() => onDelete(entry)}>
            <span className="menu-icon">🗑️</span> 删除
          </div>
          <div className="context-menu-divider" />
        </>
      )}
      <div className="context-menu-item" onClick={() => { onRefresh(); onClose(); }}>
        <span className="menu-icon">↻</span> 刷新
      </div>
    </div>
  );
};
