# MarkdownEdit

轻量级本地 Markdown 编辑器，基于 Tauri 2.x + React + Milkdown 构建。

## 功能特性

- **VS Code 风格文件树** — 左侧资源管理器，支持展开/折叠、右键菜单操作
- **所见即所得编辑** — 基于 Milkdown，输入 Markdown 即时渲染，无需分栏预览
- **实时文件监听** — 目录变更自动刷新文件树，新建文件即时可见
- **文件操作** — 新建文件/文件夹、重命名、删除，右键菜单一键完成
- **全文搜索** — 支持按内容和文件类型搜索 (Ctrl+Shift+F)
- **会话恢复** — 记住上次打开的文件夹和文件，启动时自动恢复
- **最近打开** — 记录最近打开的文件夹，快速切换
- **暗色主题** — 护眼的深色界面

## 环境要求

- [Node.js](https://nodejs.org/) >= 18
- [Rust](https://rustup.rs/) >= 1.70
- Windows 10/11 (需要 [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/))

## 快速开始

### 开发模式

双击 `dev.bat`，或手动执行：

```bash
npm install
npm run tauri dev
```

首次运行需要编译 Rust 依赖，可能需要 3-5 分钟。

### 生产构建

双击 `build.bat`，或手动执行：

```bash
npm install
npm run tauri build
```

构建产物在 `src-tauri/target/release/bundle/` 目录下。

## 快捷键

| 快捷键 | 功能 |
|--------|------|
| Ctrl+O | 打开文件夹 |
| Ctrl+S | 保存当前文件 |
| Ctrl+N | 在根目录新建文件 |
| Ctrl+W | 关闭当前标签 |
| Ctrl+Shift+F | 全文搜索 |

## 使用说明

1. 启动后点击 **打开文件夹**，或从「最近打开」中选择
2. 左侧为 VS Code 风格资源管理器：展开/折叠、右键新建/重命名/删除
3. 点击 `.md` 等文件即可在右侧所见即所得编辑
4. 外部或本程序新建的文件会通过目录监听自动刷新到文件树
5. 上次打开的文件夹与标签会在下次启动时自动恢复

## 项目结构

```
markdownEDIT/
├── src/                    # 前端 React 代码
│   ├── components/
│   │   ├── FileTree/       # 文件树组件
│   │   ├── Editor/         # Milkdown 编辑器
│   │   ├── Tabs/           # 标签页
│   │   └── Search/         # 搜索面板
│   ├── utils/              # 工具函数和类型
│   ├── App.tsx             # 主应用
│   └── main.tsx            # 入口
├── src-tauri/              # Rust 后端
│   └── src/commands/
│       ├── file_ops.rs     # 文件操作
│       ├── search.rs       # 全文搜索
│       └── watcher.rs      # 文件监听
├── dev.bat                 # 开发启动脚本
└── build.bat               # 生产构建脚本
```
