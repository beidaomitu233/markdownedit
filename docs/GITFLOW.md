# GitFlow 与发布工作流

本仓库采用精简 GitFlow。`dev` 是唯一集成分支，`main` 是唯一生产分支；历史遗留的 `develop` 不再使用。

> P0 基线约束：在本地版本完成全部验证并首次发布前，远程分支只作为最终推送目标。禁止从远程 `pull`、`merge`、`rebase` 或挑选代码，避免把已知严重缺陷重新带回本地。

## 分支职责

| 分支        | 来源         | 合入目标             | 用途                                 |
| ----------- | ------------ | -------------------- | ------------------------------------ |
| `main`      | 发布版本     | —                    | 始终对应可安装、可回退的生产版本     |
| `dev`       | 最新生产版本 | `main`（经发布验证） | 已通过单元测试的集成版本             |
| `feature/*` | `dev`        | `dev`                | 单一功能或常规修复                   |
| `release/*` | `dev`        | `main` 与 `dev`      | 只允许版本号、发布说明和发布阻断修复 |
| `hotfix/*`  | `main`       | `main` 与 `dev`      | 线上 P0/P1 紧急修复                  |

禁止直接在 `main`、`dev` 提交；合并使用 `--no-ff`，保留分支边界和审计记录。

## Feature 流程

```powershell
git switch dev
git switch -c feature/media-preview
# 开发、测试、提交
git switch dev
git merge --no-ff feature/media-preview
```

每个 feature 应保持单一主题。合并前至少执行：

```powershell
npm run lint
npm test
```

## Release 流程

从 `dev` 建立 `release/1.3.0`，只处理版本、文档与发布阻断问题：

```powershell
git switch dev
git switch -c release/1.3.0
npm run lint
npm test
npm run check:ui
npm run pack
npm run smoke:pack
```

全部通过后合入生产分支并回灌集成分支：

```powershell
git switch main
git merge --no-ff release/1.3.0
git tag -a v1.3.0 -m "Markdown 本地编辑器 v1.3.0"
git switch dev
git merge --no-ff release/1.3.0
```

只有 `main` 上的 `v*` 标签会触发 `.github/workflows/release.yml`。流水线再次运行 lint/test，构建 NSIS 安装包与便携版，并发布到 GitHub Releases。应用设置页使用 GitHub Releases API 检查版本、展示下载进度，并在用户确认后启动安装包。

版本约束：

- `package.json` 与 `package-lock.json` 版本一致。
- 标签必须为 `vMAJOR.MINOR.PATCH`，且去掉 `v` 后与包版本一致。
- 发布说明至少包含新增功能、重要修复、兼容性/迁移提示和验证结果。
- 未签名 Windows 包可能触发 SmartScreen；正式分发前应配置代码签名证书。

## Hotfix 流程

```powershell
git switch main
git switch -c hotfix/1.3.1
# 只做紧急修复并补回归测试
npm run lint
npm test
npm run check:ui
npm run pack
npm run smoke:pack
git switch main
git merge --no-ff hotfix/1.3.1
git tag -a v1.3.1 -m "Markdown 本地编辑器 v1.3.1"
git switch dev
git merge --no-ff hotfix/1.3.1
```

Hotfix 不能只合入 `main`；回灌 `dev` 是完成条件，否则下一个正常版本会复发。

## GitHub 保护建议

- 将默认分支设为 `dev`，生产发布来源保持为 `main`。
- 保护 `main` 与 `dev`：禁止 force push、禁止删除、要求 PR、要求 CI `check` 通过。
- `main` 额外要求发布负责人批准，并限制直接 push。
- Release 资产保留至少安装包、便携版与校验值；标签不得移动或复用。

## 首次安全覆盖远程

首次推送前必须确认远程地址和 GitHub 身份。由于远程基线已知 P0 不安全，先在 GitHub 备份或标记旧分支，再以通过本地验证的 `dev`/`main` 作为新基线。任何 force push 都必须显式核对目标仓库和分支，并使用 `--force-with-lease`，不得使用裸 `--force`。

推荐顺序：推送 `dev` → 推送 `main` → 推送版本 tag → 核对 Release 资产 → 在已安装版本中验证“一键更新”。
