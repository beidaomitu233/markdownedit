import React, { useEffect, useState } from "react";
import type { OpenTab } from "../../utils/types";
import "./MediaPreview.css";

interface MediaPreviewProps {
  tab: OpenTab;
}

export const MediaPreview: React.FC<MediaPreviewProps> = ({ tab }) => {
  const [zoom, setZoom] = useState(1);
  const [mediaError, setMediaError] = useState("");

  useEffect(() => {
    setZoom(1);
    setMediaError("");
  }, [tab.path]);

  if (tab.kind === "unsupported" || !tab.mediaUrl) {
    return (
      <div className="media-preview media-empty">
        <div className="media-empty-card">
          <span className="media-empty-icon">📦</span>
          <h2>暂不支持预览此文件</h2>
          <p>{tab.errorMessage || "该文件不是可编辑文本，也不是当前支持的媒体格式。"}</p>
          <code>{tab.path}</code>
        </div>
      </div>
    );
  }

  if (tab.kind === "video") {
    return (
      <div className="media-preview">
        <div className="media-toolbar">
          <span>{tab.name}</span>
          <span className="media-format">{tab.mimeType}</span>
        </div>
        <div className="media-stage">
          {mediaError ? (
            <div className="media-empty-card">
              <span className="media-empty-icon">🎞️</span>
              <h2>当前 WebView 无法解码此视频</h2>
              <p>{mediaError}</p>
              <p className="media-hint">AVI、MOV 等格式是否可播放取决于系统 WebView2 的编解码器。</p>
            </div>
          ) : (
            <video
              className="video-viewer"
              src={tab.mediaUrl}
              controls
              preload="metadata"
              onError={() => setMediaError("请尝试转换为 MP4、WebM 或 OGG 后再次打开。")}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="media-preview">
      <div className="media-toolbar">
        <span>{tab.name}</span>
        <div className="media-toolbar-actions">
          <button type="button" onClick={() => setZoom((value) => Math.max(0.1, value - 0.1))}>
            −
          </button>
          <button type="button" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
          <button type="button" onClick={() => setZoom((value) => Math.min(5, value + 0.1))}>
            ＋
          </button>
        </div>
      </div>
      <div className="media-stage image-stage">
        {mediaError ? (
          <div className="media-empty-card">
            <span className="media-empty-icon">🖼️</span>
            <h2>图片加载失败</h2>
            <p>{mediaError}</p>
          </div>
        ) : (
          <img
            src={tab.mediaUrl}
            alt={tab.name}
            className="image-viewer"
            style={{ transform: `scale(${zoom})` }}
            onError={() => setMediaError("文件可能损坏，或扩展名与实际编码不一致。")}
          />
        )}
      </div>
    </div>
  );
};
