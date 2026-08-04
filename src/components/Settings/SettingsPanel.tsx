import React, { useEffect, useMemo, useState } from "react";
import type { AppPreferences } from "../../utils/types";
import {
  checkForUpdate,
  getAppVersion,
  getUpdaterConfiguration,
  installUpdate,
  restartApp,
  type UpdateMetadata,
  type UpdaterConfiguration,
} from "../../utils/updater";
import "./SettingsPanel.css";

type SettingsSection = "general" | "editor" | "updates" | "about";
type UpdatePhase = "idle" | "checking" | "latest" | "available" | "downloading" | "ready" | "error";

interface SettingsPanelProps {
  preferences: AppPreferences;
  onPreferencesChange: (preferences: AppPreferences) => void;
  onClose: () => void;
}

const navigation: Array<{ id: SettingsSection; label: string; icon: string }> = [
  { id: "general", label: "常规", icon: "⚙" },
  { id: "editor", label: "编辑器", icon: "✎" },
  { id: "updates", label: "更新", icon: "↻" },
  { id: "about", label: "关于", icon: "ⓘ" },
];

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  preferences,
  onPreferencesChange,
  onClose,
}) => {
  const [section, setSection] = useState<SettingsSection>("general");
  const [version, setVersion] = useState("读取中…");
  const [configuration, setConfiguration] = useState<UpdaterConfiguration | null>(null);
  const [update, setUpdate] = useState<UpdateMetadata | null>(null);
  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [message, setMessage] = useState("尚未检查更新");
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([getAppVersion(), getUpdaterConfiguration()])
      .then(([appVersion, updaterConfiguration]) => {
        if (!active) return;
        setVersion(appVersion);
        setConfiguration(updaterConfiguration);
      })
      .catch((error) => {
        if (!active) return;
        setVersion("未知");
        setMessage(`读取应用信息失败：${String(error)}`);
      });
    return () => {
      active = false;
    };
  }, []);

  const progress = useMemo(() => {
    if (!total || total <= 0) return null;
    return Math.min(100, Math.round((downloaded / total) * 100));
  }, [downloaded, total]);

  const patchPreferences = <K extends keyof AppPreferences>(key: K, value: AppPreferences[K]) => {
    onPreferencesChange({ ...preferences, [key]: value });
  };

  const handleCheckUpdate = async () => {
    setPhase("checking");
    setMessage("正在连接 GitHub Releases…");
    setUpdate(null);
    try {
      const nextUpdate = await checkForUpdate();
      if (!nextUpdate) {
        setPhase("latest");
        setMessage("当前已经是最新版本");
        return;
      }
      setUpdate(nextUpdate);
      setPhase("available");
      setMessage(`发现新版本 ${nextUpdate.version}`);
    } catch (error) {
      setPhase("error");
      setMessage(String(error));
    }
  };

  const handleInstallUpdate = async () => {
    setPhase("downloading");
    setDownloaded(0);
    setTotal(null);
    setMessage("正在下载更新包…");
    try {
      await installUpdate((event) => {
        if (event.event === "Started") {
          setTotal(event.data.contentLength);
          setMessage("更新包下载中…");
        } else if (event.event === "Progress") {
          setDownloaded((value) => value + event.data.chunkLength);
        } else {
          setMessage("下载完成，正在安装…");
          setPhase("ready");
        }
      });
      setPhase("ready");
      setMessage("更新已安装，请重启应用完成升级");
    } catch (error) {
      setPhase("error");
      setMessage(String(error));
    }
  };

  const renderGeneral = () => (
    <>
      <SettingsHeader title="常规" description="控制启动、文件打开和会话行为。" />
      <SettingsGroup title="文件与会话">
        <SettingRow label="默认打开目标" description="标题栏主打开按钮的默认行为。">
          <select
            value={preferences.defaultOpenTarget}
            onChange={(event) => patchPreferences("defaultOpenTarget", event.target.value as "file" | "folder")}
          >
            <option value="file">单个文件</option>
            <option value="folder">文件夹</option>
          </select>
        </SettingRow>
        <SettingRow label="恢复上次会话" description="启动时重新打开上次的目录和标签页。">
          <Toggle
            checked={preferences.restoreSession}
            onChange={(checked) => patchPreferences("restoreSession", checked)}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="拖放">
        <SettingRow label="拖入文件直接打开" description="支持拖入一个或多个文本、图片和视频文件。">
          <span className="settings-value muted">始终启用</span>
        </SettingRow>
        <SettingRow label="拖入文件夹" description="将文件夹作为新的工作区打开并启用文件监听。">
          <span className="settings-value muted">始终启用</span>
        </SettingRow>
      </SettingsGroup>
    </>
  );

  const renderEditor = () => (
    <>
      <SettingsHeader title="编辑器" description="调整编辑体验。设置会保存在本机。" />
      <SettingsGroup title="编辑">
        <SettingRow label="自动保存" description="停止输入 800 毫秒后自动保存当前文本文件。">
          <Toggle
            checked={preferences.autoSave}
            onChange={(checked) => patchPreferences("autoSave", checked)}
          />
        </SettingRow>
        <SettingRow label="自动换行" description="在编辑区域边界处换行显示长文本。">
          <Toggle
            checked={preferences.wordWrap}
            onChange={(checked) => patchPreferences("wordWrap", checked)}
          />
        </SettingRow>
        <SettingRow label="字体大小" description="Markdown 编辑区域的基础字号。">
          <select
            value={preferences.fontSize}
            onChange={(event) => patchPreferences("fontSize", Number(event.target.value))}
          >
            {[12, 13, 14, 15, 16, 18, 20].map((size) => (
              <option key={size} value={size}>{size}px</option>
            ))}
          </select>
        </SettingRow>
      </SettingsGroup>
    </>
  );

  const renderUpdates = () => (
    <>
      <SettingsHeader title="更新" description="通过 GitHub Releases 检查、下载并安装签名更新。" />
      <SettingsGroup title="版本">
        <SettingRow label="当前版本" description="版本号来自 Tauri 应用包。">
          <span className="version-pill">v{version}</span>
        </SettingRow>
        <SettingRow label="更新通道" description="稳定版，来源为仓库最新 GitHub Release。">
          <span className="settings-value">Stable</span>
        </SettingRow>
        <SettingRow label="更新签名" description="更新包必须通过 Tauri 公钥验证后才能安装。">
          <span className={`configuration-badge ${configuration?.configured ? "ready" : "warning"}`}>
            {configuration?.configured ? "已配置" : "待配置"}
          </span>
        </SettingRow>
      </SettingsGroup>

      <div className={`update-card phase-${phase}`}>
        <div className="update-card-top">
          <div>
            <h3>{phase === "available" ? `MarkdownEdit ${update?.version}` : "在线更新"}</h3>
            <p>{message}</p>
          </div>
          <span className="update-card-icon">{phase === "latest" ? "✓" : phase === "error" ? "!" : "↻"}</span>
        </div>

        {update?.notes && <div className="update-notes">{update.notes}</div>}

        {phase === "downloading" && (
          <div className="update-progress-wrap">
            <div className={`update-progress ${progress === null ? "indeterminate" : ""}`}>
              <span style={progress === null ? undefined : { width: `${progress}%` }} />
            </div>
            <div className="update-progress-label">
              <span>{formatBytes(downloaded)}</span>
              <span>{progress === null ? "下载中" : `${progress}% / ${formatBytes(total || 0)}`}</span>
            </div>
          </div>
        )}

        <div className="update-actions">
          {(phase === "idle" || phase === "latest" || phase === "error") && (
            <button className="settings-button primary" type="button" onClick={() => void handleCheckUpdate()}>
              {phase === "checking" ? "检查中…" : "检查更新"}
            </button>
          )}
          {phase === "checking" && (
            <button className="settings-button primary" type="button" disabled>检查中…</button>
          )}
          {phase === "available" && (
            <button className="settings-button primary" type="button" onClick={() => void handleInstallUpdate()}>
              下载并安装
            </button>
          )}
          {phase === "downloading" && (
            <button className="settings-button primary" type="button" disabled>正在更新</button>
          )}
          {phase === "ready" && (
            <button className="settings-button primary" type="button" onClick={() => void restartApp()}>
              立即重启
            </button>
          )}
        </div>
      </div>

      {!configuration?.configured && (
        <div className="settings-callout">
          发布前需要在 GitHub Actions 中配置 <code>TAURI_SIGNING_PRIVATE_KEY</code>、
          <code>TAURI_SIGNING_PRIVATE_KEY_PASSWORD</code> 和 <code>MARKDOWNEDIT_UPDATER_PUBLIC_KEY</code>。
          详细步骤见 <code>docs/UPDATER.md</code>。
        </div>
      )}
    </>
  );

  const renderAbout = () => (
    <>
      <SettingsHeader title="关于" description="MarkdownEdit 项目信息。" />
      <div className="about-card">
        <div className="about-logo">M</div>
        <div>
          <h2>MarkdownEdit</h2>
          <p>轻量本地 Markdown 编辑器</p>
          <span>版本 {version}</span>
        </div>
      </div>
      <SettingsGroup title="技术栈">
        <SettingRow label="桌面框架" description="原生文件系统、窗口与更新能力。">
          <span className="settings-value">Tauri 2</span>
        </SettingRow>
        <SettingRow label="界面" description="组件化桌面界面。">
          <span className="settings-value">React + TypeScript</span>
        </SettingRow>
        <SettingRow label="Markdown" description="所见即所得编辑体验。">
          <span className="settings-value">Milkdown</span>
        </SettingRow>
      </SettingsGroup>
    </>
  );

  return (
    <div className="settings-shell">
      <aside className="settings-sidebar">
        <button className="settings-back" type="button" onClick={onClose}>← 返回应用</button>
        <div className="settings-search">搜索设置…</div>
        <div className="settings-nav-label">个人</div>
        <nav>
          {navigation.map((item) => (
            <button
              key={item.id}
              type="button"
              className={section === item.id ? "active" : ""}
              onClick={() => setSection(item.id)}
            >
              <span>{item.icon}</span>
              {item.label}
            </button>
          ))}
        </nav>
      </aside>
      <main className="settings-content">
        <div className="settings-content-inner">
          {section === "general" && renderGeneral()}
          {section === "editor" && renderEditor()}
          {section === "updates" && renderUpdates()}
          {section === "about" && renderAbout()}
        </div>
      </main>
    </div>
  );
};

const SettingsHeader: React.FC<{ title: string; description: string }> = ({ title, description }) => (
  <header className="settings-header">
    <h1>{title}</h1>
    <p>{description}</p>
  </header>
);

const SettingsGroup: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="settings-group">
    <h2>{title}</h2>
    <div className="settings-group-card">{children}</div>
  </section>
);

const SettingRow: React.FC<{
  label: string;
  description: string;
  children: React.ReactNode;
}> = ({ label, description, children }) => (
  <div className="setting-row">
    <div className="setting-copy">
      <strong>{label}</strong>
      <span>{description}</span>
    </div>
    <div className="setting-control">{children}</div>
  </div>
);

const Toggle: React.FC<{ checked: boolean; onChange: (checked: boolean) => void }> = ({
  checked,
  onChange,
}) => (
  <button
    type="button"
    className={`settings-toggle ${checked ? "checked" : ""}`}
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
  >
    <span />
  </button>
);

function formatBytes(value: number): string {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}
