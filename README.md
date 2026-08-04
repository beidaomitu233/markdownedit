# MarkdownEdit

轻量级本地 Markdown 编辑器，基于 Tauri 2、React、TypeScript 和 Milkdown 构建。

## 下载

- [下载最新正式版](https://github.com/beidaomitu233/markdownedit/releases/latest)
- [查看 v1.1.0 发布页](https://github.com/beidaomitu233/markdownedit/releases/tag/v1.1.0)

Windows 用户可在 Release 的 **Assets** 中下载 `.exe` 或 `.msi` 安装包。

## 功能

- 打开文件夹并使用资源管理器浏览、创建、重命名和删除文件。
- 直接打开单个文件，不要求先选择工作区。
- 将文件或文件夹拖入应用后立即打开。
- 所见即所得 Markdown 编辑、标签页、自动保存和会话恢复。
- 预览 PNG、JPG/JPEG、GIF、WebP/WebG、BMP、SVG、ICO、AVIF 等图片。
- 尝试播放 MP4、WebM、OGG、MOV、M4V、AVI；实际解码能力取决于系统 WebView2。
- Codex 风格暗色设置页，包含常规、编辑器、更新和关于页面。
- 通过 GitHub Releases 检查、下载和安装签名更新，并显示进度卡片。
- 全文搜索和实时目录监听。

## 环境要求

- Node.js 18+
- Rust 1.77.2+
- Windows 10/11 与 WebView2

## 开发

```bash
npm ci
npm run tauri dev
```

生产构建：

```bash
npm run tauri build
```

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+O` | 执行设置中的默认打开操作 |
| `Ctrl+Shift+O` | 打开文件夹 |
| `Ctrl+S` | 保存当前文本文件 |
| `Ctrl+N` | 在工作区根目录新建文件 |
| `Ctrl+W` | 关闭当前标签 |
| `Ctrl+Shift+F` | 工作区全文搜索 |
| `Ctrl+,` | 打开设置 |

## 分支与贡献

仓库使用 GitFlow：

- `main`：生产稳定分支。
- `dev`：下一版本集成分支。
- `feature/*`：从 `dev` 创建并合并回 `dev`。
- `hotfix/*`：从 `main` 创建，合并到 `main` 后回合并 `dev`。

完整规则见 [`docs/GITFLOW.md`](docs/GITFLOW.md)，自动化代理规则见 [`agent.md`](agent.md)。

## 在线更新

更新功能依赖 Tauri 签名密钥和 GitHub Actions 配置。首次发布前请完成 [`docs/UPDATER.md`](docs/UPDATER.md) 中的一次性配置。

## 项目结构

```text
src/
├── components/
│   ├── Editor/
│   ├── FileTree/
│   ├── Media/
│   ├── Search/
│   ├── Settings/
│   └── Tabs/
└── utils/

src-tauri/
└── src/commands/
    ├── file_ops.rs
    ├── search.rs
    ├── updater.rs
    └── watcher.rs
```
