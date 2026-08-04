# MarkdownEdit GitFlow 工作流

本仓库使用精简 GitFlow。目标是让 `main` 始终可发布、`dev` 始终可集成，并确保所有功能和修复都经过分支与 Pull Request。

## 长期分支

| 分支 | 用途 | 合并来源 | 直接提交 |
| --- | --- | --- | --- |
| `main` | 生产稳定版本；每次合并应可打标签发布 | `release/*`、`hotfix/*` | 禁止 |
| `dev` | 下一版本的集成分支 | `feature/*`、`bugfix/*`、`release/*` 回合并 | 禁止 |

建议在 GitHub Branch protection 中为 `main` 和 `dev` 开启：必须通过 Pull Request、至少一次审查、必须通过 CI、禁止 force push、禁止删除分支。

## 临时分支

### 功能：`feature/*`

从 `dev` 创建，用于新功能或较完整的重构。

```bash
git switch dev
git pull --ff-only origin dev
git switch -c feature/drag-drop-files
```

完成后推送并创建 `feature/* -> dev` 的 Pull Request。通过 CI 与审查后使用 **Squash merge**。

### 普通缺陷：`bugfix/*`

从 `dev` 创建，用于尚未发布版本中的缺陷。

```bash
git switch dev
git switch -c bugfix/fix-tab-state
```

合并目标为 `dev`。

### 发布准备：`release/*`

当 `dev` 达到发布条件时，从 `dev` 创建。发布分支只允许版本号、变更日志、文档和发布阻断缺陷，不再加入新功能。

```bash
git switch dev
git pull --ff-only origin dev
git switch -c release/1.2.0
```

发布步骤：

1. 同步 `src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 与 `CHANGELOG.md`。
2. 执行 `npm ci && npm run build`。
3. 执行 `cargo check --manifest-path src-tauri/Cargo.toml`。
4. 创建 `release/1.2.0 -> main` 的 Pull Request。
5. 合并后在 `main` 创建标签 `v1.2.0`，触发 GitHub Release 构建。
6. 将 `main` 回合并到 `dev`，避免版本号和发布修复丢失。

### 线上热修复：`hotfix/*`

只处理已经发布版本中的高优先级问题，必须从 `main` 创建。

```bash
git switch main
git pull --ff-only origin main
git switch -c hotfix/1.1.1-update-crash
```

修复后：

1. 更新补丁版本号，例如 `1.1.0 -> 1.1.1`。
2. 创建 `hotfix/* -> main` 的 Pull Request。
3. 合并并创建标签 `v1.1.1`。
4. 将同一个 hotfix 分支或 `main` 回合并到 `dev`。
5. 删除远端临时分支。

Hotfix 不得夹带新功能或无关重构。

## 提交规范

使用 Conventional Commits：

```text
feat: add file drag and drop
fix: handle unsupported image codecs
docs: document updater signing
refactor: simplify tab state
chore: bump app version to 1.2.0
ci: add release workflow
```

每个提交只处理一个逻辑主题。禁止提交构建产物、私钥、令牌、`.env`、`target/`、`dist/` 或 `node_modules/`。

## Pull Request 规则

PR 描述至少包含：

- 变更目的与范围。
- 手工验证步骤。
- 涉及 UI 时的截图或录屏。
- 风险、兼容性和回滚方式。
- 对应 Issue（如有）。

合并策略：

- `feature/* -> dev`：Squash merge。
- `bugfix/* -> dev`：Squash merge。
- `release/* -> main`：Merge commit，保留发布边界。
- `hotfix/* -> main`：Merge commit，保留热修复边界。

## 版本规范

遵循 SemVer：

- `MAJOR`：不兼容变更。
- `MINOR`：向后兼容的新功能。
- `PATCH`：向后兼容的缺陷修复。

Git 标签统一使用 `vMAJOR.MINOR.PATCH`。标签必须指向 `main` 上的提交。

## CI 与发布

- `.github/workflows/ci.yml`：验证前端构建与 Rust 检查。
- `.github/workflows/release.yml`：在 `v*` 标签上构建 Windows 安装包、签名更新包并发布 GitHub Release。
- 在线更新配置见 [`docs/UPDATER.md`](UPDATER.md)。

## 当前分支拓扑

```text
main
  └── dev
       └── feature/desktop-file-workflow

main ── hotfix/* ──> main ──> dev
 dev ── release/* ──> main ──> dev
```
