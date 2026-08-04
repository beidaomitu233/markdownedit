import React from "react";
import type { AppPreferences, RecentEntry } from "../../utils/types";

interface WelcomeScreenProps {
  preferences: AppPreferences;
  recentEntries: RecentEntry[];
  onOpenDefault: () => void;
  onOpenFile: () => void;
  onOpenFolder: () => void;
  onOpenRecent: (entry: RecentEntry) => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  preferences,
  recentEntries,
  onOpenDefault,
  onOpenFile,
  onOpenFolder,
  onOpenRecent,
}) => (
  <div className="welcome-screen">
    <div className="welcome-content">
      <div className="welcome-logo">M</div>
      <h1>MarkdownEdit</h1>
      <p>本地 Markdown 编辑、文件管理与媒体预览</p>
      <div className="welcome-actions">
        <button className="welcome-btn primary" type="button" onClick={onOpenDefault}>
          {preferences.defaultOpenTarget === "folder" ? "打开文件夹" : "打开文件"}
        </button>
        <button className="welcome-btn" type="button" onClick={onOpenFile}>单个文件</button>
        <button className="welcome-btn" type="button" onClick={onOpenFolder}>文件夹</button>
      </div>
      <div className="drop-hint">可将文件或文件夹直接拖入窗口</div>
      {recentEntries.length > 0 && (
        <div className="recent-section">
          <h3>最近打开</h3>
          {recentEntries.map((recent) => (
            <button
              key={recent.path}
              type="button"
              className="recent-item"
              onClick={() => onOpenRecent(recent)}
            >
              <span>{recent.isDir ? "📁" : "📄"} {recent.name}</span>
              <span className="recent-path">{recent.path}</span>
            </button>
          ))}
        </div>
      )}
      <div className="welcome-shortcuts">
        <p><kbd>Ctrl+O</kbd> 默认打开操作</p>
        <p><kbd>Ctrl+Shift+O</kbd> 打开文件夹</p>
        <p><kbd>Ctrl+S</kbd> 保存文件</p>
        <p><kbd>Ctrl+,</kbd> 打开设置</p>
      </div>
    </div>
  </div>
);
