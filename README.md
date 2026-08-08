# Markdown 本地编辑器

本地文件夹即工作区的 Markdown 编辑器：Electron 桌面壳 + 本机 HTTP 服务 + 原生 JS 前端，编辑内核是 [Vditor](https://github.com/Vanessa219/vditor) 的纯所见即所得模式。

- **磁盘上永远是纯 `.md`**：没有私有格式、没有数据库、没有边车文件，随时可以换用别的编辑器。
- **编辑完全离线**：不请求 CDN，无账号、无遥测；只有用户检查更新或启动后的静默版本检查会访问 GitHub Releases。
- **文件夹工作区**：树浏览、增删改名、全局搜索、图片粘贴落盘、磁盘变更自动刷新。
- **文件直接打开**：可用按钮、系统文件关联或拖放打开单个文件；图片与常见音视频直接预览。
- **多标签 + 最多 3 分栏**、悬停大纲、深浅主题、导出 PDF / 单文件 HTML / Markdown 副本。

不做的事：云同步、协作、插件市场、移动端。

当前版本 v1.3.1。开发与验证都在 Windows 11 上进行，macOS / Linux 未验证（见"已知限制"）。

---

## 架构

```
┌── Electron 主进程  electron/main.js ─────────────────────────────────┐
│  无边框窗口 · 原生菜单 · 文件夹选择框 · 回收站删除 · printToPDF      │
│  userData/prefs.json  设置        userData/drafts/  崩溃恢复草稿      │
│  退出前向渲染进程问一次脏状态，超时则强退保底                        │
│                                                                      │
│            ▲ IPC（preload.js 用 contextBridge 暴露 window.desktop.*）│
│            ▼                                                         │
│  BrowserWindow → loadURL(http://127.0.0.1:<随机端口>/?token=<随机>)   │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ HTTP / WebSocket（仅 127.0.0.1）
┌───────────────────────────────▼──────────────────────────────────────┐
│  本机服务  server/index.js（Express + ws + chokidar）                 │
│    /api/*         文件读写 / 树 / 搜索 / 上传 / 重命名 / raw          │
│                   全部要求 X-Api-Token（或 ?token=），否则 403        │
│                   Host 头必须是回环地址，防 DNS rebinding             │
│    /vendor/vditor 本地 Vditor 资源（离线）                            │
│    WebSocket      chokidar 文件变更推送，握手同样校验 token           │
│    响应头         Content-Security-Policy（script-src 'self' + 一个   │
│                   vditor 图标资源的 sha256，启动时按实际文件计算）    │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ fs（路径一律收敛在工作区内）
                       工作区文件夹：*.md + assets/
```

前端 `public/`：`index.html` + 单个 IIFE `js/app.js`（约 3000 行）+ 三个 CSS。**没有构建工具**——浏览器直接跑源码，改完刷新即可。

几个不能动的约束，以及原因：

| 约束                                | 原因                                                     |
| ----------------------------------- | -------------------------------------------------------- |
| 不引入 CDN / 远程资源               | 断网、内网、离线打包场景必须可用                         |
| 磁盘上只写纯 markdown               | 文件要能被任何别的工具直接打开；富功能不得破坏 md 往返   |
| 前端不引入 bundler / TypeScript     | 保持"改完刷新就生效"，也让 Electron 打包体积可控         |
| `/api` 一律带 token                 | 本机端口对任意网页都是可达的；无鉴权等于把整块磁盘交出去 |
| 不写内联 `<script>` 和 `onclick=""` | 会被 CSP 拦掉，而且是静默失败，只有控制台里能看到        |

---

## 开发运行

需要 Node.js ≥ 20。

```powershell
npm install
```

> `npm install` 会下载 Electron 二进制（约 100MB），这一步需要联网；应用本身运行时不联网。

### 浏览器模式

```powershell
npm start          # 或 npm run dev，二者相同
```

控制台会打印带 token 的地址，**必须用这个地址打开**：

```
  访问地址: http://127.0.0.1:3456/?token=3f9c…（每次启动都不同）
```

直接访问 `http://127.0.0.1:3456` 会拿到页面壳子，但所有 `/api` 请求 403，界面是空的。token 拿到后存在 `sessionStorage`，同一标签页刷新不用重新带。

端口可用环境变量改：`$env:PORT=4000; npm start`。

浏览器模式下没有原生文件夹选择框，用页面里的目录浏览器选工作区；设置存在 `localStorage`。

### 桌面模式

```powershell
npm run electron
```

主进程自己启服务（端口 0，由系统分配空闲端口）、自己生成 token、自己拼好带 token 的 URL 加载，不需要手工操作。

设置与崩溃草稿存在 `app.getPath('userData')`（Windows 上通常是 `%APPDATA%\<产品名>\`）下的 `prefs.json` 与 `drafts/`——**不能**存 `localStorage`：端口每次启动都不同，页面 origin 跟着变，localStorage 每次都是空的。

---

## 打包

```powershell
npm run make:icon      # 从代码生成 build/icon.ico + icon.png（已提交，改了图形才需要重跑）
npm run pack           # 只出免安装目录，用来快速验证打包结果
npm run smoke:pack     # 用 CDP 冒烟验证刚打出来的包（见下）
npm run dist           # NSIS 安装包 + 便携版
npm run dist:portable  # 只出便携版
```

产物在 `release/`（已被 gitignore）：

| 文件                                    | 说明                                                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `Markdown本地编辑器-1.3.1-x64.exe`      | NSIS 安装包。非一键、可改安装目录、装到当前用户（不要求管理员）、建桌面与开始菜单快捷方式、注册 `.md`/`.markdown`/`.mdx` 关联 |
| `Markdown本地编辑器-1.3.1-portable.exe` | 便携版，解压到临时目录后运行，不写注册表、不注册文件关联                                                                      |
| `release/win-unpacked/`                 | `--dir` 的免安装目录，冒烟验证用                                                                                              |

打包清单见 `package.json` 的 `build.files`：只带 `electron/`、`server/`、`public/`、`package.json`，`samples/` 和 sourcemap 被排除。
虽然开了 `asar`，Vditor 是从 `node_modules/vditor` 目录直接服务出去的，所以生产依赖会一并打进 asar。

**没有代码签名**：`no signing info identified, signing is skipped`。首次运行 Windows SmartScreen 会拦一次（"更多信息 → 仍要运行"）。
设置页可通过 GitHub Releases 检查并下载更新。由于目前没有代码签名，安装更新时仍可能出现 SmartScreen 提示。

## 分支与发布

开发必须遵循 [GitFlow 与发布工作流](docs/GITFLOW.md)，自动化代理还必须遵循 [AGENTS.md](AGENTS.md)。`dev` 用于集成，`main` 只保存可发布版本；`v*` 标签触发 GitHub Actions 构建并发布 Windows 安装包和便携版。

### 打包后必须单独验证

`npm run check:ui` 跑的是 `electron .`（工作树），**验证不到只在打包后才会坏的东西**：从 `app.asar` 里服务静态资源、
CSP 的 sha256 是从归档内的文件算出来的、`app.isPackaged` 为真时 argv 的切法不同、userData 路径。
`npm run smoke:pack` 直接驱动 `release/win-unpacked` 里的 exe 补上这一段（8 项）：

- 应用启动并服务出自己的页面（127.0.0.1 随机端口）
- Vditor 主包 + 图标雪碧图 + highlight.js 样式都能从 asar 里读出来（图标雪碧图缺失即说明 CSP 哈希没对上）
- 命令行参数传进来的 `.md` 能打开，且工作区是它所在文件夹
- KaTeX / Mermaid / 表格真的渲染出来了
- 打字、Ctrl+S、磁盘内容核对
- 第二次启动把文件交接给已在运行的窗口（单实例锁）
- `prefs.json` / `window.json` / `logs/main.log` 落在 userData，且日志里记着 `packaged=true`
- 渲染进程没有未捕获异常

文件关联的注册代码没法在不真装一遍的前提下端到端验证（会写 HKCU 和快捷方式），
但生成的 NSIS 脚本可以直接读：`npx electron-builder --win nsis` 之后，`release/builder-debug.yml` 里能看到
`APP_ASSOCIATE "md" … "$appExe $\"%1$\""`——把文件路径作为参数传给 exe，正是 `fileFromArgv` 读的那条路径。

---

## 质量工具

```powershell
npm test           # node:test，无第三方测试框架
npm run lint       # eslint（扁平配置 eslint.config.js）
npm run lint:fix
npm run format     # prettier --write
npm run format:check
```

### 测试

`test/` 下四个文件，跑完大约几秒：

| 文件                       | 覆盖                                                                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/server-api.test.js`  | token 鉴权（缺 token / 错 token，全路由 403）、Host 白名单、CSP 响应头、路径穿越拦截、保存冲突 409、`/api/raw` 字节原样返回、树与搜索、WebSocket 握手鉴权 |
| `test/outline.test.js`     | 大纲解析 `parseHeadings`：层级/行号、代码围栏、front matter、行内标记剥离，以及两处已知行为（未闭合 front matter、缩进标题）                              |
| `test/app-helpers.test.js` | `isMarkdownPath` / `escapeHtml` / `encPath` / `fuzzyScore`                                                                                                |
| `test/syntax.test.js`      | 所有 JS 能被解析（前端没有构建步骤，语法错误否则要等用户看到白屏）、前端没有 CDN 引用、`index.html` 没有内联脚本 / 内联事件属性                           |

服务端测试直接 `require('server/index.js').startServer({ port: 0 })`，在临时目录里建工作区，跑完 `stopServer()`。

前端那部分有个坑要知道：`public/js/app.js` 是一个不导出任何东西的 IIFE，为了测试去拆模块会和正在进行的功能开发大面积冲突。所以 `test/helpers/extract-function.js` 的做法是**从源码里把指定的纯函数原文抠出来再 eval**——测的仍然是线上那份实现，app.js 改了测试就会跟着变，不会悄悄漂移。代价是它只能处理顶层的 `function 名字(…) {…}` 声明，且被抠出来的函数不能依赖闭包里的变量。等 app.js 拆成模块之后，这个 helper 就该删掉。

### 代码风格

eslint 只开正确性相关的规则，格式交给 prettier（2 空格、单引号、分号、`printWidth: 100`、`endOfLine: auto`——工作区里是 CRLF）。

两点现状要说清楚：

- `npm run lint` 目前是 **0 error / 5 warning**。其中 `public/js/app.js:936` 调用了并不存在的 `loadIntoVditor`（别处都叫 `initVditor`），是关闭分栏时会触发的真实 ReferenceError。它属于别的改动范围，这里没有顺手改，只把 `public/js` 下的 `no-undef` 降成 warning 让 lint 能过——**这些 warning 是待修的 bug，不是噪音**。
- `npm run format:check` 目前不是干净的：存量文件（尤其 `index.html`、`app.css`）从没做过全量 prettier 格式化。这里也没有做，因为一次仓库级重排会和所有在飞的分支冲突。**改到哪个文件就格式化哪个文件**：`npx prettier --write <file>`。

没有 CI。GitHub Actions 还没配（见 ROADMAP 工程化小节）。

---

## 目录结构

```
markdowedit/
├── electron/
│   ├── main.js          # 主进程：窗口、菜单、IPC、导出 PDF、userData 持久化、退出前保存确认
│   └── preload.js       # contextBridge → window.desktop.*（唯一的主进程通道）
├── server/
│   └── index.js         # Express + ws + chokidar；鉴权、CSP、文件 API、静态资源
├── public/
│   ├── index.html       # 页面骨架（禁止内联 script / 内联事件属性）
│   ├── css/
│   │   ├── themes.css   # 深浅主题变量
│   │   ├── app.css      # 应用布局与组件
│   │   └── export.css   # 导出 HTML / 打印用样式
│   └── js/app.js        # 全部前端逻辑：文件树、标签、分栏、编辑器、大纲、搜索、设置
├── test/                # node:test 测试 + helpers/
├── samples/             # 示例文档（不参与打包）
├── build/               # electron-builder 资源目录
├── eslint.config.js
├── .prettierrc.json
├── ROADMAP.md           # 按 P0–P3 排过优先级的改进清单
└── package.json
```

---

## 快捷键

| 快捷键                        | 作用                       |
| ----------------------------- | -------------------------- |
| `Ctrl+S`                      | 保存当前文档               |
| `Ctrl+P`                      | 按文件名模糊快速打开       |
| `Ctrl+N`                      | 新建文件                   |
| `Ctrl+O`                      | 打开文件夹                 |
| `Ctrl+Shift+N`                | 打开单个文件               |
| `Ctrl+W`                      | 关闭当前标签（不是关窗口） |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 在当前分栏内切换标签       |
| `Ctrl+B`                      | 显示 / 隐藏资源管理器      |
| `Ctrl+Shift+O`                | 固定 / 隐藏大纲            |
| `Ctrl+Shift+F`                | 全局搜索                   |
| `Ctrl+Shift+\`                | 向右分栏（最多 3 栏）      |
| `Ctrl+\`                      | 切换深浅主题               |
| `Esc`                         | 关闭当前浮层               |

编辑器内 `Ctrl+V` 粘贴图片会写到文档同级的 `assets/`，并插入相对路径。

---

## 安全说明

- 服务只监听 `127.0.0.1`，每个进程生成一次性随机 token；`/api` 全部校验 token，`Host` 头必须是回环地址（防 DNS rebinding）。WebSocket 握手同样校验。
- 文件读写全部经过路径收敛，越出工作区一律 403。
- 页面 CSP 由服务端下发，`script-src` 只允许 `'self'` 加一个按文件内容算出 sha256 的 vditor 图标资源，因此文档里的 `<script>` 不会在应用上下文里执行。
- 桌面端删除走系统回收站（`shell.trashItem`），不是 `fs.rm`。
- 外部链接不会让窗口整体跳走（`will-navigate` 按 origin 拦截）。

需要知道的暴露面：`/api/browse` 可以列举本机任意目录（选工作区要用），只靠"仅本机 + token"保护。

---

## 已知限制

编辑体验：

- 没有文档内查找替换（Ctrl+F / Ctrl+H）。
- 没有格式化工具条 / 格式快捷键；`Ctrl+B` 被"收起侧栏"占用。
- 切主题、切标签会重建编辑器，撤销历史、光标和滚动位置会丢。
- 数学公式（KaTeX）和 Mermaid 都不渲染；代码块预览是关掉的。
- 超过 5 万字符的 Markdown 会自动降级为纯文本编辑；强制使用富文本仍可能卡顿。
- 只按 UTF-8 读写，GBK 等旧编码的中文文件会乱码。

集成：

- 双击 `.md` 不会用本应用打开（没做文件关联、启动参数和单实例锁）。
- 会话恢复只恢复工作区，不恢复标签、分栏和滚动位置。
- 窗口大小 / 位置不记忆；应用图标还是 Electron 默认图标。
- 在线更新只支持公开 GitHub Release；私有仓库需要额外的认证方案。

工程：

- 只在 Windows 11 上开发和验证过。回收站、盘符列举、打包目标都是 Windows 向的，macOS / Linux 大概率能跑但没测。
- 没有端到端（真开应用点一遍）的自动化测试，`test/` 只覆盖服务端 API 和前端纯函数。
- 没有 CI；lint 与 format 的现状见上文"代码风格"。
- 每次输入都会全量重建文件树，工作区文件多时有可感的开销。

---

## 许可

MIT。Typora 是商业闭源软件，本项目是独立实现，只在交互习惯上有所借鉴，不包含其任何代码或授权组件。
