# 富组件的落盘语法（飞书式块 × Markdown 兼容）

目标：编辑器内像飞书云文档一样有图片、代码框、网页预览卡片等组件，**同时磁盘上仍是纯 `.md`**，
用 Typora / Obsidian / VS Code / GitHub 打开不烂、不丢内容。

这份文档记录的是**决定**，不是设想。所有结论都来自把候选语法喂给本项目实际使用的 lute 引擎
（`node_modules/vditor/dist/js/lute/lute.min.js`，按 `public/js/app.js` 里同一套 `preview.markdown`
配置构造）跑 `Md2VditorDOM → VditorDOM2Md` 往返 + 二次幂等验证。

---

## 一、只用两种载体

| 载体 | 说明 | 何时用 |
|---|---|---|
| **A. 自定义 info word 的围栏代码块**<br>` ```bookmark ` / ` ```columns ` | 参数写在**围栏正文**里（`key: value` 或 JSON）。往返绝对无损，CommonMark 合规，别的工具永远不会改动围栏内容。 | Markdown 生态里**根本没有对应语义**的块 |
| **B. 生态既有事实标准**<br>`> [!NOTE]` / `<details>` / `$$` / ` ```mermaid ` / GFM 表格 | 生态已有公认写法就用它，不自创。 | 只要 B 里有，一律优先 |

**判据顺序：能用 B 就用 B；B 里没有才用 A；A、B 都不行就承认这个功能做不到可移植，如实告诉用户。**

## 二、块类型对照表

| 块类型 | 落盘语法 | 编辑器内 | 在 GitHub / Typora / Obsidian 的降级表现 | 往返 |
|---|---|---|---|---|
| 网页预览 / 书签卡片 | ` ```bookmark ` + 正文 `url:` `title:` `desc:` `icon:`（图标缓存到 `assets/.md-cache/`） | 富卡片 | 纯代码块，字段全部可读，URL 不可点 | 无损·幂等 ✅ |
| 高亮块 / callout | `> [!NOTE]` 独占一行 + `>` 空行 + 正文 | 彩色提示框 | GitHub 原生彩色；Typora 1.8+ 原生；Obsidian 原生 | 无损·幂等 ✅ |
| 折叠块 toggle | `<details>` + `<summary>`，内部 markdown 前后留空行 | 可折叠块 | 三者均原生可折叠 | 无损·幂等·可嵌套 ✅ |
| 数学公式 | `$...$` / `$$...$$` | KaTeX 渲染 | 三者均原生 | 无损 ✅ |
| 图表 | ` ```mermaid ` | 图形 | GitHub/Obsidian 原生渲染 | 无损 ✅ |
| 代码框 | 标准围栏 + 语言 | 高亮 + 复制按钮 | 原生 | 无损 ✅ |
| 表格 | GFM 表格 | 表格 | 原生 | 内容无损（分隔行会被归一成 `\| - \|`）⚠️ |
| 图片（宽度 / 居中 / caption） | `<figure>` + `<img width>` + `<figcaption>` | 带排版的图片 | 原生 HTML，三者都显示 | 无损 ✅ |
| **分栏 / 看板** | ` ```columns ` | 分栏布局 | **纯代码块，无任何视觉表达** | 无损但不可移植 ❌ |

## 三、明确否决的方案（都有实测证据）

| 候选 | 否决原因 |
|---|---|
| `:::name` 指令语法（remark-directive） | lute 根本不解析，只当普通段落；且属性里的裸 URL 会被 GFM autolink 改写成 `[url](url)`，**当场损坏** |
| 围栏 info string 带元信息<br>` ```js title="app.js" {2-3} ` | lute **只保留第一个词**，其余静默丢弃（实测 43 → 23 字符） |
| 裸 HTML `<table>` 做分栏容器 | 见下方数据丢失警告 |
| 单行 `<a class data-*>` 卡片 | 用不了 vditor 的 `customRenders` 钩子（html-block 会 early return），且 GitHub 会剥掉 `class`/`data-*` |

## 四、⚠️ 已确认的两个数据丢失点（先于本需求存在）

复现脚本：`scripts/lute-roundtrip-check.js`（可重复运行）。

### 4.1 在表格单元格里输入 `|` → 右邻单元格内容永久丢失

```
在单元格里输入 a|b
  → 保存到磁盘的是   | a|b | 2   |     管道符未被转义
  → 重新打开后变成   | a   | b   |     裂成三列，表头只有两列，"2" 被丢弃
```

**这是两者中更危险的一个**：在表格里写 `a|b` 是完全正常的用法，而丢失**延迟到重新打开时才发生**，
用户不会把它和自己的编辑联系起来。

### 4.2 跨空行的裸 HTML `<table>` 被 lute 截断

```
输入 145 字符 → 往返后 106 字符，丢失 39 字符，且不幂等
<tr><td>b</td></tr></table> 被静默删除，其后的段落被吞进表格
```

不跨空行的同一张表则完全无损。**这正是从飞书 / Notion 导出的含合并单元格文档的典型形状**。

### 4.3 防护方案：保存前的幂等性检查（一招同时兜住两者）

`getValue()` 的输出**本身已经是 lute 归一化过的**，所以正常内容再跑一次往返应当完全不变。
一旦第二跳发生变化，就说明内容正在被吞——这个信号非常精确：

| 用例 | 第一跳 | 第二跳 | 检查是否触发 |
|---|---|---|---|
| 良性归一化（`\| --- \|` → `\| - \|`） | 变化 | **不变** | 否（无误报）✅ |
| 图片 `<...>` → `%20` 编码 | 变化 | **不变** | 否 ✅ |
| 单元格内 `\|` | 变化 | **变化** | 是 ✅ |
| 裸 HTML 表格 | 变化 | **变化** | 是 ✅ |

实施：保存 markdown 文档时（仅在保存时，不在每次输入时），对即将写入的内容跑一次往返；
若不幂等，则**不静默保存**，提示用户内容会被改动，并提供「仍然保存」/「改用源码模式打开」。
大文档按体积设阈值跳过（335KB 文档序列化实测约 0.9s）。

## 五、编辑器内如何渲染这些组件

vditor 3.10.9 提供 `options.customRenders` 钩子，可把 ` ```bookmark ` 渲染成任意富组件，
**且 markdown 无损**——因为 lute 的 `VditorDOM2Md` 只读隐藏的源码 `pre`，完全忽略预览面板内容。

当前被三处封死，启用前需要拆掉：

- `public/js/app.js` `codeBlockPreview: false`
- `public/js/app.js` `stripBrokenCodePreviews()`
- `public/css/app.css` 对 `.vditor-wysiwyg__preview` 的 `display: none !important`

（这三处当初是为了修「点击代码块出现重复框」，重新打开时必须实测该问题是否回归。）

**能力天花板**：lute 只有正向 JS 渲染器，自造的块级 DOM 在回写 markdown 时会被静默丢弃。
因此在不换内核的前提下，可以拿到「组件能力」而拿不到真正的「块模型」
（块级 undo、块 id、拖拽重排、合并单元格）。所有块级 UI（拖拽手柄、悬浮工具条）
只能做成 `contenteditable` 之外的 overlay，任何塞进块内的 UI 都会污染 `.md`。

## 六、内核长期路线

调研推荐中期迁移到 **Milkdown（ProseMirror + remark）**，理由是自定义块能真正进出 AST，
而 lute 是 GopherJS 编译的 Go 二进制、JS 侧无法新增块级语法。代价是需要引入 esbuild
做一次性打包（产物提交进仓库，`npm start` 仍零构建）。

迁移前必须先解决三处 Milkdown 的默认序列化问题（均已实测）：引用式链接被内联导致定义丢失、
`==高亮==` 被转义、紧凑列表被吐成松散列表。否则等于用一种静默改文件换掉另一种。

**零风险的第一步（不引入任何依赖、不改磁盘格式）**：把编辑器抽成内核适配接口
`createKernel(hostEl, opts) -> { getMarkdown, setMarkdown, insertImage, getHeadings, scrollToHeading, setTheme, focus, destroy }`，
先用现有 Vditor 实现它，把散落的 `pane.vditor` / `pane.plainEl` 直接访问收拢进去。
