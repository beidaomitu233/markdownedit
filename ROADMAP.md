# 优化路线图（ROADMAP）

> 基于 2026-07 对 v1.1.0 全量代码审读得出的改进清单。
> 架构现状：Electron（无边框）→ 本机 Express + WebSocket（127.0.0.1 随机端口）→ 原生 JS 前端，
> 编辑内核 Vditor 3.10.9，纯 WYSIWYG 模式。
> 已有能力：工作区/文件树（增删改名）、多标签 + 3 分栏、悬停大纲、全局搜索、图片粘贴落盘、
> 文件监听自动刷新、深浅主题、内容宽度设置、字数统计。

优先级说明：**P0** 数据安全/损坏级，必须先修 · **P1** 主流编辑器高频标配 · **P2** 展示力与导出 · **P3** 性能与打磨。

> **2026-07 复查提醒**：本清单里曾有三条被勾选但实际只做了一半（全局搜索跳转与选项、大纲滚动跟随、
> 标签中键关闭——服务端、样式、HTML 都在，唯独 `app.js` 没接线）。此后新增的勾选项都必须有
> `npm test` 或 `npm run check:ui` 里的对应检查，条目本身也写清"实测到了什么"。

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
- [x] **P0-12 崩溃草稿跨重启恢复**：根因是 `openFile` 里的原生 `confirm()` 阻塞渲染进程（编辑器停在空白、草稿流程走不完），已改为「先挂载文档，再用应用内非阻塞 UI 提示恢复」（`ensureDoc` → `offerDraftRestore`）。**已端到端复验**（`taskkill /F` 硬杀 × 4 次重启的完整链路）：编辑 → 草稿 ≤2s 落盘 → 硬杀 → 重启出提示（编辑器背后不空白、预览显示草稿内容）→「恢复草稿」进编辑器且 Ctrl+S 落盘、草稿随之清除；「暂不恢复」显示磁盘版且草稿保留、下次重启仍提示；「丢弃草稿」删文件；干净启动无提示。
- [x] **P0-13 写盘前往返检查（兜住已确认的数据丢失点）**：对**即将写入的字节**跑一次 parse→render，与原文不一致就说明「保存后重新打开」会改变内容——这正是用户会经历的事。弹窗给出左右对照（现在的内容 / 重开后会变成）、指出出错行号与修复办法（表格内 `|` → `\|`），提供「取消 / 仍然保存」。自动保存与退出路径不弹窗、直接拒绝写入并提示。设置里可关（默认开）；>200KB 跳过（检查在 UI 线程，约 1s/200KB）。
  实现中修正了两个原设想（均有实测证据，脚本 `scripts/idempotence-guard-check.js` + 真实应用 CDP 复验）：
  - **检查点必须是「写入字节的不动点」而不是「第二跳」**：编辑器缓冲区是 `VditorDOM2Md(DOM)` 的输出、从未被 parse 过；先往返一次再看第二跳，等于先把邻格吞掉再确认「很稳定」，恰好漏掉表格管道这个更危险的用例。
  - **在编辑器里打字/粘贴 `|` 根本到不了危险形态**——vditor 会把它当列分隔符当场归一化。真正可达的入口是**查找替换**（它把原始文本拼进 markdown 源码再 setValue）：实测替换 `AAA`→`a|b` 当场把 `| AAA | 2 |` 变成 `| a | ba |`，`2` 直接消失。因此检查同时挂在**替换执行前**（当场拦截，损失发生点）与**写盘前**（兜底：外部工具/源码模式写出的坏形态）。
- [x] **P0-14 导出污染实时页面主题**：`Vditor.md2html/highlightRender` 把页面级 `#vditorHljsStyle` 换成导出用的浅色样式，深色模式下导出一次代码块就永久变浅。已在 `renderExportStage` 前快照、`finally` 恢复该 link 的 href。真实应用实测：先证明未防护的 `highlightRender` 确实会污染，再走真实菜单导出路径确认 href 复原。

## P1 — 高频功能补齐（主流编辑器标配）

### 编辑核心
- [x] 文档内查找替换（Ctrl+F / Ctrl+H）——当前完全没有，使用频率最高的缺失
- [x] 格式快捷键体系：焦点在编辑器时 Ctrl+B/I/K、Ctrl+1~6 让位给格式化（当前 Ctrl+B 被"收起侧栏"全局抢占）
- [x] 选中文本悬浮格式工具条（工具栏当前被整体隐藏，无任何格式化入口）
- [x] **表格编辑体验**：插入/删除行列 + 对齐控件其实一直都在——vditor 光标落进单元格就会弹出 `.vditor-panel--none`，
  之前没人注意到是因为它长得不像工具条：一条 20px 高、无背景无阴影的图标带，压在表格上一行文字上，像是段落里的乱码。
  没有重写命令（vditor 的实现才是与 undo / markdown 往返一致的那个），只把它重做成浮起的卡片：26px 按钮、圆角阴影、
  当前对齐高亮、行×列输入框可用。真实应用实测：控件齐全（插入/删除行列、左中右对齐）、点"插入行"表格真的多一行且文档转脏、
  点"居中"表头 `align="center"` 生效。
- [x] **清理死菜单**：视图菜单里的「写作模式 (IR)」「所见即所得」「源码分屏」全部删掉，`setEditorMode` / `state.editorMode`
  一并删除。产品方向就此定为**飞书式纯 WYSIWYG**：格式化命令、查找高亮、大纲、写盘往返检查全都只读 wysiwyg DOM，
  那三个菜单项只能产出一个半坏的编辑器。顺带清掉 index.html 里 11 个早已无人引用的占位节点。
- [x] **主题/切标签不再全量重建编辑器**：`applyTheme` 改走 `vditor.setTheme(theme, contentTheme, codeTheme)`；
  滚动位置与光标按路径记在 `state.scroll` / `state.caret`，`initVditor` 每次挂载都还原（切标签、改主题、恢复草稿同一条路）。
  真实应用实测：切主题后编辑器 DOM 节点是同一个（undo 栈长度与 lastText 完全不变）、滚动停在 600px、
  Ctrl+Z 仍能撤销切主题之前打的字。附带修掉 mermaid：它把配色烤进 SVG 且拒绝重画已处理的图，切主题后从
  可编辑 `<pre>` 取回源码再让 vditor 重渲染。
- [x] **链接体验**：Ctrl+点击外链走系统浏览器（`window.open` → 主进程 `setWindowOpenHandler` → `shell.openExternal`）、
  相对 `.md` 应用内打开、`#锚点` 按标题 slug 滚动、粘贴 URL 到选区变链接（`execCommand('createLink')`，
  与加粗走同一条原生 input 通道，因此 undo 与 markdown 往返都正常）。四条都在真实应用里实测过。
  非 Markdown 的相对链接明确提示不支持，而不是用文本编辑器打开二进制文件显示乱码。

### 文件与导航
- [x] Ctrl+P 文件名模糊快速打开
- [x] **双击 .md 用本应用打开**：`build.fileAssociations`（md/markdown/mdx）+ 启动参数解析 + 单实例锁。
  Windows 是给**新进程**传文件名的，所以单实例锁不是可选项：两个实例各跑一份文件监听和一份崩溃草稿目录，
  抢同一批文件必然丢编辑。第二个实例把 argv 交接给已在运行的窗口（macOS 走 `open-file` 事件，
  它可能在 app ready 之前就触发，因此有一个待领取的槽位）。
  **原设想的"无工作区单文件模式"没有采用**：服务端每条路径都要相对工作区根解析，
  单文件模式等于让整套文件 API 多出一条没人测过的分支，而文件树、搜索、相对链接又都依赖那个根目录。
  改为**把文件所在文件夹作为工作区打开**，再打开这个文件；文件已在当前工作区内时不切换。
  另一个坑实测出来了：启动时**推**一条 IPC 会丢——渲染进程的监听器是在异步 `init()` 中途才注册的，
  远在 `did-finish-load` 之后。改成主进程存着、渲染进程在 init 末尾主动领取（`takePendingFile`），
  并且它优先于"恢复上次工作区"。菜单里同时加了「打开文件…」(Ctrl+Shift+N)。
  真实应用实测两条路径：命令行参数启动 → 文件打开且工作区是它所在文件夹；再启动一次带另一个文件 →
  交接到原窗口成为第二个标签，没有第二个应用实例。
- [x] **全局搜索结果跳转到具体行并高亮；补正则/全词选项** —— 复查时发现这一条此前被误标为完成：服务端的
  regex / word / preview ranges / occ 都在，`index.html` 里的两个复选框和 `::highlight(md-search-hit)`、`.reveal-flash`
  样式也在，但 `app.js` 从来没有接线：只读 `case`，点结果只 `openFile(path)`。现已补齐——选项传到服务端、
  高亮用服务端给的 ranges 渲染（不拼 innerHTML）、点结果打开文件并定位；纯文本文件按行列做真实选区，
  WYSIWYG 用服务端的 `occ`（第几次出现）在渲染文本里定位后用 Custom Highlight API 闪一下。
  还加了请求序号，避免慢的旧请求覆盖新结果。真实应用实测 6 项。
- [x] 大纲三处修复：按序号跳转（重复标题跳错）、忽略代码块内 `#`、滚动跟随高亮当前章节
  （**滚动跟随此前同样是漏项**，只有点击才会高亮；现按"阅读线"取当前章节，rAF 节流，实测滚到第 3 个标题时高亮跟到第 3 项）
- [x] 会话恢复：重启恢复上次打开的标签、分栏、滚动位置（现在只恢复工作区）
- [x] **树内拖拽移动文件、复制路径、在系统资源管理器中显示、最近打开的文件夹列表**
  - 拖拽移动走新的 `POST /api/move`。客户端只决定"拖到哪了"，**是否允许**全部由服务端判定：
    文件夹不能拖进自己里面（`rename` 会失败或在某些文件系统上把子树弄丢）、目标同名文件绝不静默覆盖、
    越界一律 403。7 项服务端单测覆盖这些拒绝路径。拖到树的空白处 = 移到工作区根目录。
  - 移动后复用 `remapPaths()`（从 `renameNode` 里抽出来的，顺带把 `state.scroll` / `state.caret` 也一起迁移），
    因此打开的标签会跟着文件走——否则下一次 Ctrl+S 会写到一个已经不存在的路径上。实测标签变成 `box/target.md`。
  - 右键菜单加：复制路径 / 复制相对路径 / 在资源管理器中显示（`shell.showItemInFolder`，
    和回收站一样限定在工作区内，渲染进程递过来的路径不能指向别处）。
  - 最近打开的文件夹：欢迎页列表（可单条移除）+ 命令面板动态条目（自动隐藏当前已打开的那个）。
    实测：打开第二个工作区后，第一个出现在列表与命令面板里，回车能切回去。
- [x] 标签操作：Ctrl+W 关标签（当前直接关窗口）、Ctrl+Tab 切换、中键关闭
  （**中键关闭此前也是漏项**，现已补上，并吞掉 mousedown 以免 Chromium 起自动滚动光标）

## P2 — 展示力与导出

- [x] KaTeX 数学公式（行内 + 块级，离线打包）
- [x] Mermaid 图表（当前 `codeBlockPreview:false` 完全不渲染；相关库一并本地化）
- [x] 导出 PDF（Electron `printToPDF`）、单文件 HTML（内联样式）、打印
- [x] **复制为富文本 / 公众号格式**（编辑 菜单 + 命令面板；富文本 Ctrl+Shift+C）。
  两个目标要的是同一件事：样式必须挂在元素自己身上——Word / Outlook 丢掉 `<style>`，
  公众号编辑器连 class 一起剥掉，所以样式表无论内联到 head 还是外链都活不下来。
  做法是把渲染结果复制一份、按标签逐个写 `style`（KaTeX / SVG / mermaid 内部一律不碰，
  它们靠自己的行内样式定位每个字符），再用 `ClipboardItem` 同时写 `text/html` 与 `text/plain`。
  公众号版另有一套值：手机上的字号行高、中文 `letter-spacing`、块级图片居中。
  本地图片以 data: URI 随剪贴板走，Word / 飞书能吃，公众号通常不能——**这一点在 toast 里直接说明**，
  而不是让作者发文后才发现。真实应用实测：把复制结果用真实 Ctrl+V 粘进一个 contenteditable 再读回 HTML，
  表格结构与 `border-collapse` 等行内样式都在。
- [x] 导出 Word（`docx` 包直接写 OOXML，不依赖 pandoc / Office）
- [x] **设置面板升级**：原先是 180px 小弹窗（只有内容宽度 + 三个后来硬塞进去的复选框），
  排版和图片位置根本没有入口。现在是分组对话框（⚙ / Ctrl+, / 命令面板）：
  主题、正文字体、字号、行高、内容宽度、自动保存及其间隔、保存保护、会话恢复、粘贴图片的落盘位置。
  每个控件即时写入 `prefs.json`，没有"确定"按钮可以忘记按。
  排版走 CSS 自定义属性（`--editor-font` / `--editor-font-size` / `--editor-line-height`），
  因此改字号不会重建编辑器——实测改完 undo 栈长度不变、编辑器 DOM 节点不变。
  图片位置三种规则（文档同级 assets/ ／ assets/&lt;文档名&gt;/ ／ 工作区根 assets/）由服务端决定最终路径，
  并且始终回写**相对路径**；面板里直接写出"编辑某文档时下一张图会落到哪"。服务端 5 项单测覆盖，
  含越界路径必须 403。
- [x] **Toast 通知体系替换全部 alert/confirm**：12 处 `alert` 全部改 toast，5 处 `confirm` 改应用内确认框
  （`askConfirm`，队列化、Esc/点击遮罩=取消、按钮文案由调用方给出、危险操作红色且默认焦点在"取消"上，
  这样回车键不可能确认一次删除）。原生 `confirm` 不只是丑：它在弹出期间冻结整个渲染进程——
  P0-12 里编辑器空白的根因就是它。真实应用实测：脏文件按 Ctrl+W 弹应用内对话框（不是系统框，
  否则驱动脚本的 evaluate 会一直卡住不返回）、Esc 保留文件、点"丢弃并关闭"才真的关掉标签。

## P3 — 性能与打磨

- [x] **每敲一字全量重建文件树** → 改增量：`refreshTreeMarkers()` 只切 `.active` / `.dirty` 两个类。
  之前 `markDocChanged → renderTree()`（以及每次点进分栏）会为了挪一个 CSS 类重建每一行、
  连折叠起来的子树也一起重建。9 个纯标记调用点已换掉；真正改变结构的地方（展开目录、刷新、
  打开文件时展开父级）仍走 `renderTree()`。展开目录懒渲染未做。
- [ ] 大文件保护：超阈值降级源码/纯文本模式，避免 WYSIWYG 冻死
- [x] 搜索/文件树遵循 `.gitignore`
- [x] **窗口大小/位置记忆**（`userData/window.json`）。不盲目还原：只有当保存的矩形仍与某个现存显示器
  相交时才用它，否则只沿用尺寸——记在已拔掉的第二块屏上的窗口会开到屏幕外且无法拽回。
  最大化状态单独记，存的是 `getNormalBounds()`（最大化时 `getBounds()` 返回整块屏幕，
  取消最大化就没得可还原）。真实应用实测：最大化 → 杀进程 → window.json 里 `maximized:true` 且
  尺寸是最大化前的 → 重启仍最大化 → 取消最大化回到记住的尺寸。
- [x] **Ctrl+= / Ctrl+- / Ctrl+0 内容缩放**（8 档，与设置里的基准字号相乘）。按 `event.code` 判键：
  Shift 和非美式键盘布局会改写 `event.key`，物理键不会。
- [ ] 应用图标（现在是 Electron 默认图标）
- [ ] GBK 等编码检测（中文 Windows 旧 txt 乱码）
- [x] **命令面板 Ctrl+Shift+P**：24 条命令，模糊匹配（复用 Ctrl+P 的打分函数），
  每条命令的 `run` 直接调用菜单项调用的同一个函数，不存在第二份实现会走偏。
- [ ] 本地历史版本快照（类 Obsidian File Recovery）

## 工程化

- [x] README
- [x] 测试骨架：`npm test`（node:test，76 项：server API 鉴权/冲突/移动/图片落盘规则、大纲解析、写盘守卫、CSP 静态检查）
- [x] **真实应用端到端检查：`npm run check:ui`**（`scripts/cdp.js` + `scripts/ui-check.js`）。
  这一批的功能全是渲染进程里的行为——弹出层有没有出现、切主题会不会丢 undo、点搜索结果有没有滚到位、
  剪贴板里到底是什么——单测看不见，只能驱动真的 Electron 应用。CDP 通道用 `--user-data-dir` 指向临时目录，
  因此检查永远不会碰到开发者自己的 prefs.json / 崩溃草稿。当前 31 项
  （含三项需要多次启动的：窗口几何、命令行参数打开文件、第二实例交接）。
  值得记下的两个坑：Electron **不实现** CDP 的 `Browser` 域（改不了窗口尺寸，只能点应用自己的按钮）；
  vditor 在文档挂载后 800ms 才记下初始 undo 快照，在这个窗口里打字会让第一步编辑并进基线（上游行为）。
- [x] eslint + prettier（`npm run lint` / `npm run format`）；GitHub Actions 待办。
  顺手把 `npm run lint` 从 2153 个错误降到 0：`.claude/worktrees/**`（仓库内的 git worktree 副本）加进 ignores、
  `scripts/**` 补上 Node globals、`scanText` 的 `var`（要被 stringify 后丢进 vm，故意如此）就地标注。
  期间 eslint 抓出一个真 bug：`closePane()` 调了不存在的 `loadIntoVditor`，关闭分栏必抛 ReferenceError，
  后面的大纲 / 状态栏 / 文件树刷新全被跳过。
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
| — | 剩余未完成 | 大文件保护、应用图标、GBK 检测、本地历史快照、app.js 拆模块、electron-log、electron-updater、CI |
| v2.0 | 工程与内核 | 测试/CI/拆模块，评估编辑内核升级 |
