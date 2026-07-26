# 优化路线图（ROADMAP）

> 基于 2026-07 对 v1.1.0 全量代码审读得出的改进清单。
> 架构现状：Electron（无边框）→ 本机 Express + WebSocket（127.0.0.1 随机端口）→ 原生 JS 前端，
> 编辑内核 Vditor 3.10.9，纯 WYSIWYG 模式。
> 已有能力：工作区/文件树（增删改名）、多标签 + 3 分栏、悬停大纲、全局搜索、图片粘贴落盘、
> 文件监听自动刷新、深浅主题、内容宽度设置、字数统计。

优先级说明：**P0** 数据安全/损坏级，必须先修 · **P1** 主流编辑器高频标配 · **P2** 展示力与导出 · **P3** 性能与打磨。

---

## P0 — 必须先修（数据安全 / 数据损坏 / 可用性底线）

- [x] **P0-1 离线可用**：Vditor / highlight.js 全走 jsdelivr CDN（`public/index.html`、`app.js` 主题切换），断网即白屏。本地打包进安装包，并配置 vditor `cdn` 选项防止运行时懒加载外网资源。
- [x] **P0-2 关闭窗口丢稿**：`window:close` → `forceQuitApp()` → `mainWindow.destroy()` 绕过 `beforeunload`，未保存内容静默丢失。主进程先查询渲染进程脏状态，弹原生确认框；渲染进程无响应则超时强退保底。
- [x] **P0-3 保存冲突检测**：`PUT /api/file` 不校验 mtime，外部修改 + 编辑器脏 → Ctrl+S 静默覆盖；脏文档收到外部 change 也无提示。加 baseMtime → 409 → 冲突提示（覆盖/重载）。
- [x] **P0-4 自动保存 + 崩溃恢复**：`cache.enable:false` 且无草稿机制，崩溃全丢。加可开关的自动保存（默认关）+ localStorage 草稿 + 打开时恢复提示。
- [x] **P0-5 图片路径写回污染**：`fixRenderedImages` 改写 DOM `img.src` 为 `/api/raw?...`，WYSIWYG `getValue()` 从 DOM 反序列化，编辑后保存会把 `/api/raw` 写进 md 文件（其他工具全裂图）。getValue 读取点做反向归一化。
- [x] **P0-6 非 md 文件被改坏**：`.js/.json` 等也用 Vditor WYSIWYG 打开，按 markdown 规则重排后保存即损坏源文件。按扩展名分流：非 md 走纯文本编辑器。
- [x] **P0-7 文件夹重命名状态错乱**：remap 只迁移精确路径，`state.docs` 子文件 key 不迁移，之后保存写回旧路径重建已改名目录。
- [x] **P0-8 删除进回收站**：现为 `fs.rm` 永久删除，Electron 下改 `shell.trashItem`。
- [x] **P0-9 本地 API 裸奔**：`cors()` 默认放行任意来源且无鉴权，恶意网页可扫端口后读写删工作区文件、`/api/browse` 列全盘目录。随机 token + Host 校验（防 DNS rebinding）+ 移除全开 CORS + WS 握手校验。
- [x] **P0-10 渲染 XSS 与导航**：`sanitize:false` 使 md 内原始脚本在应用上下文执行（可调用本地 API）；未拦 `will-navigate`，点链接可能整窗跳走。
  实现时改了方案：**保留 `sanitize:false`**（开启会破坏原始 HTML 的往返保真，与"完美兼容 markdown"冲突），改用服务端下发的 CSP 响应头 `script-src 'self' + vditor 图标资源 sha256`（启动时按实际文件计算，升级依赖不会失效）来阻断脚本执行；另加 `will-navigate` 按解析后的 origin 比对拦截。

### P0 新增（后续发现，已实证）

- [x] **P0-11 设置与草稿每次启动都被清空**：服务端 `port: 0` 随机端口 → 页面 origin 每次不同 → localStorage 每次都是空的。主题、内容宽度、"上次工作区"从未真正保存过；崩溃草稿更是恰好在重启这唯一需要它的场景下必然丢失。已迁到主进程 userData（`prefs.json` + `drafts/` 每文档一文件，原子写）。跨两次真实启动（不同端口）实测设置存活。
- [ ] **P0-12 崩溃草稿跨重启恢复未跑通**：IPC 层直接调用正常，设置类持久化已验证，但完整「编辑→硬杀→重启→恢复」链路后草稿目录为空。疑点之一：`openFile` 用原生 `confirm()` 做恢复提示会阻塞渲染进程。**修好前不要依赖崩溃恢复。**
- [ ] **P0-13 裸 HTML 表格被 lute 截断（数据丢失）**：跨空行的 `<table>` 往返后丢失内容且不幂等（实测 145 → 106 字符，`<tr>` 与 `</table>` 被删、尾部段落被吞）。正是飞书/Notion 导出的含合并单元格文档的形状——打开、敲一个字、保存即永久丢失。
  方案：打开 `.md` 时廉价预筛（行首 `<` 的裸 HTML 块）→ 命中才跑一次往返检查 → 有损则不进 WYSIWYG，改纯文本模式打开并说明原因。详见 [docs/block-syntax.md](docs/block-syntax.md)。
- [ ] **P0-14 导出代码污染实时页面主题**：`Vditor.highlightRender/mathRender` 会往当前页面 `<head>` 注入 `<link>`，导出一次后深色模式下编辑器代码块变成浅色主题且不可逆。需在导出前后保存/恢复 `#vditorHljsStyle` 的 href。

## P1 — 高频功能补齐（主流编辑器标配）

### 编辑核心
- [ ] 文档内查找替换（Ctrl+F / Ctrl+H）——当前完全没有，使用频率最高的缺失
- [ ] 格式快捷键体系：焦点在编辑器时 Ctrl+B/I/K、Ctrl+1~6 让位给格式化（当前 Ctrl+B 被"收起侧栏"全局抢占）
- [ ] 选中文本悬浮格式工具条（工具栏当前被整体隐藏，无任何格式化入口）
- [ ] 表格编辑体验：悬浮的插入/删除行列、对齐控件
- [ ] 清理死菜单："写作模式 (IR)" 实际被强制归一为 WYSIWYG；明确产品方向（飞书式纯 WYSIWYG vs Typora 三模式）
- [ ] 主题/切标签不再全量重建编辑器（undo 历史、光标、滚动全丢）：主题用 `vditor.setTheme()`，切标签保存/恢复滚动与光标
- [ ] 链接体验：Ctrl+点击打开外链、相对 `.md` 链接应用内跳转、粘贴 URL 到选中文本自动成链接

### 文件与导航
- [x] Ctrl+P 文件名模糊快速打开
- [ ] 双击 .md 用本应用打开：fileAssociations + 启动参数处理 + 无工作区单文件模式 + 单实例锁
- [ ] 全局搜索结果跳转到具体行并高亮（现在只是打开文件）；补正则/全词选项
- [ ] 大纲三处修复：按序号跳转（重复标题跳错）、忽略代码块内 `#`、滚动跟随高亮当前章节
- [ ] 会话恢复：重启恢复上次打开的标签、分栏、滚动位置（现在只恢复工作区）
- [ ] 树内拖拽移动文件、复制路径、在系统资源管理器中显示、最近打开的文件夹列表
- [ ] 标签操作：Ctrl+W 关标签（当前直接关窗口）、Ctrl+Tab 切换、中键关闭

## P2 — 展示力与导出

- [ ] KaTeX 数学公式（行内 + 块级，离线打包）
- [ ] Mermaid 图表（当前 `codeBlockPreview:false` 完全不渲染；相关库一并本地化）
- [x] 导出 PDF（Electron `printToPDF`）、单文件 HTML（内联样式）、打印
- [ ] 复制为富文本 / 公众号格式（中文写作高频）
- [ ] （可选）检测 pandoc 提供 docx 导出
- [ ] 设置面板升级：字体/字号/行高/主题/自动保存间隔/图片保存目录规则（现在只有内容宽度小弹窗）
- [ ] Toast 通知体系替换全部 alert/confirm（无边框窗口下系统弹窗突兀）

## P3 — 性能与打磨

- [ ] 每敲一字全量重建文件树（`onVditorInput → renderTree()`，折叠子树也全渲染），改增量更新 + 展开目录懒渲染
- [ ] 大文件保护：超阈值降级源码/纯文本模式，避免 WYSIWYG 冻死
- [ ] 搜索/文件树遵循 `.gitignore`
- [ ] 窗口大小/位置记忆
- [ ] Ctrl+= / Ctrl+- 内容缩放
- [ ] 应用图标（现在是 Electron 默认图标）
- [ ] GBK 等编码检测（中文 Windows 旧 txt 乱码）
- [ ] 命令面板 Ctrl+Shift+P
- [ ] 本地历史版本快照（类 Obsidian File Recovery）

## 工程化

- [ ] README（仓库目前没有）
- [ ] Playwright 冒烟测试（打开→编辑→保存→重启恢复）+ server API 单测
- [ ] eslint + prettier + GitHub Actions
- [ ] `app.js`（~2000 行单文件）拆模块：tree / panes / editor / search / outline / settings
- [ ] electron-log 错误落盘
- [ ] electron-updater 自动更新
- [ ] **长期决策（已调研完毕）**：见 [docs/block-syntax.md](docs/block-syntax.md)。
  结论：飞书式富组件的**落盘语法已定案**（自定义围栏块 + 生态既有标准，全部经真实 lute 引擎往返实测）；
  编辑器内可用 vditor `customRenders` 拿到约 8 成组件能力，但拿不到真正的块模型（lute 无反向 JS 渲染器）。
  中期若要真正的块编辑，推荐迁移 Milkdown（ProseMirror + remark）+ esbuild 一次性打包。
  零风险第一步：把编辑器抽成 `createKernel()` 适配接口，先用现有 Vditor 实现。

## 版本节奏

| 版本 | 主题 | 内容 |
|---|---|---|
| v1.2 | 止损 | P0 全部 |
| v1.3 | 高频编辑 | 查找替换、快捷键体系+工具条、表格 UX、Ctrl+P、搜索跳行、大纲修复、undo/滚动保持 |
| v1.4 | 展示与导出 | KaTeX、Mermaid、PDF/HTML 导出、公众号复制、设置面板、Toast |
| v1.5 | 体验收尾 | 会话恢复、文件关联、历史版本、命令面板、性能优化 |
| v2.0 | 工程与内核 | 测试/CI/拆模块，评估编辑内核升级 |
