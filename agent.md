# Agent 开发规则

所有自动化开发代理和贡献者在修改 MarkdownEdit 时必须遵守以下规则。

## 分支与版本

1. 严格遵守 [`docs/GITFLOW.md`](docs/GITFLOW.md)。
2. 禁止直接提交到 `main` 或 `dev`。
3. 新功能从 `dev` 创建 `feature/*`；未发布缺陷使用 `bugfix/*`；线上修复从 `main` 创建 `hotfix/*`。
4. 版本号遵循 SemVer。只有 release 或 hotfix 流程可以修改正式版本号。
5. 发布标签必须为 `vMAJOR.MINOR.PATCH`，且指向 `main`。

## 代码质量

1. 前端使用 React、TypeScript 和函数组件；避免 `any`，异步调用必须处理失败状态。
2. Rust 命令必须返回可展示的错误信息，不得 panic 处理用户文件或网络输入。
3. 文件路径必须兼容 Windows 分隔符，同时接受 `/`。
4. 打开二进制文件前必须先分类，禁止把图片、视频或未知二进制直接当作 UTF-8 文本写回。
5. 创建的 Blob URL 必须在关闭标签或卸载时释放。
6. UI 变更沿用设置页的间距、边框、圆角和暗色变量，不引入孤立样式。
7. 不提交私钥、令牌、密码、`.env`、构建产物或依赖目录。

## 更新系统

1. 在线更新必须使用签名验证；不得绕过或禁用 Tauri Updater 签名。
2. 私钥只允许存在于 GitHub Actions Secrets 或可信的本地密钥存储。
3. 公钥通过 `MARKDOWNEDIT_UPDATER_PUBLIC_KEY` 在构建期注入。
4. 更新流程或发布配置变更必须同步更新 [`docs/UPDATER.md`](docs/UPDATER.md)。

## 验证清单

提交 PR 前至少执行：

```bash
npm ci
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```

涉及文件交互时，手工验证：单文件打开、文件夹打开、拖放、保存、会话恢复、图片预览、视频错误回退和大文件限制。

涉及更新时，手工验证：无公钥提示、无新版本、发现新版本、下载进度、安装失败提示和重启入口。
