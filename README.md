# Markdown 本地编辑器

运行在 Windows 本机端口的 Markdown 阅读/编辑器：

- **Typora 风格** 即时渲染（IR）/ 所见即所得（WYSIWYG）
- **VS Code 风格** 资源管理器 + 活动栏 + 最多 **3 栏**分屏
- 大纲目录、全局搜索、图片粘贴、浅色/深色主题
- 文件夹实时同步（新建文档自动出现在侧栏）

## 快速开始

### 浏览器模式

```powershell
cd D:\AIBuilder\markdowedit
npm install
npm start
```

浏览器打开：**http://127.0.0.1:3456**

端口可通过环境变量 `PORT` 修改。

### 桌面应用（Electron）

```powershell
# 开发运行
npm run electron

# 打包 Windows 安装包 + 便携版
npm run dist
```

打包产物在 `release/` 目录：

| 文件 | 说明 |
|------|------|
| `Markdown本地编辑器-1.1.0-x64.exe` | NSIS 安装程序 |
| `Markdown本地编辑器-1.1.0-portable.exe` | 便携版（免安装） |

桌面版特性：

- 独立窗口，系统菜单栏
- 原生「打开文件夹」对话框
- 内置本地服务（自动选空闲端口，不占用 3456）

## Gitflow

本仓库按 **Gitflow** 管理：

| 分支 | 用途 |
|------|------|
| `main` | 稳定可发布版本 |
| `develop` | 集成分支 |
| `feature/*` | 功能开发（从 `develop` 拉出，合并回 `develop`） |
| `release/*` | 发版准备（可选） |
| `hotfix/*` | 生产紧急修复（可选） |

当前增强在 `feature/typora-wysiwyg-multpane` 开发，合并至 `develop` 后经验证再合入 `main`。

```powershell
# 开发新功能
git checkout develop
git pull
git checkout -b feature/my-feature
# ... 提交 ...
git checkout develop
git merge --no-ff feature/my-feature
```

## 功能

| 功能 | 说明 |
|------|------|
| 写作 (IR) | 最接近 Typora 的即时渲染 |
| 所见即所得 | 纯 WYSIWYG 模式 |
| 源码分屏 | 源码 + 预览 |
| 资源管理器 | 打开文件夹、树浏览、右键新建/重命名/删除 |
| 实时同步 | chokidar 监听磁盘，侧栏自动刷新 |
| 多栏分屏 | 最多 3 栏，可对照阅读/编辑 |
| 大纲 | 右侧标题目录，点击跳转 |
| 全局搜索 | `Ctrl+Shift+F`，工作区内全文检索 |
| 图片粘贴 | `Ctrl+V` 保存到文档旁 `assets/` 并插入相对路径 |
| 主题 | 浅色 / 深色（配色参考 Typora） |

## 快捷键

| 快捷键 | 作用 |
|--------|------|
| `Ctrl+S` | 保存 |
| `Ctrl+N` | 新建文件 |
| `Ctrl+O` | 打开文件夹 |
| `Ctrl+B` | 侧边栏 |
| `Ctrl+Shift+F` | 全局搜索 |
| `Ctrl+\` | 切换主题 |
| `Ctrl+V` | 粘贴图片（在编辑器内） |

顶部「分栏」按钮：向右拆分编辑器（最多 3 栏）。右键文件可选「在侧栏打开」。

## 技术栈

- **后端**：Node.js · Express · WebSocket · chokidar  
- **编辑器**：[Vditor](https://github.com/Vanessa219/vditor)（IR / WYSIWYG / SV）  
- **前端**：原生 HTML/CSS/JS  

> Typora 为商业闭源软件。本项目为独立实现，交互与视觉尽量贴近 Typora，便于迁移习惯；不包含 Typora 源码或授权组件。

## 目录结构

```
markdowedit/
├── package.json
├── server/index.js       # 文件 API、上传、搜索、监听
├── public/
│   ├── index.html
│   ├── css/themes.css    # Typora 感浅/深色
│   ├── css/app.css
│   └── js/app.js
├── samples/
└── README.md
```

## 安全说明

- 默认只监听 `127.0.0.1`，仅本机可访问  
- 文件读写限制在当前工作区内，防止路径穿越  
