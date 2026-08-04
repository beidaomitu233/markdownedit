# GitHub 在线更新配置

MarkdownEdit 使用 Tauri Updater 和 GitHub Releases。应用在“设置 → 更新”中检查 `latest.json`，下载签名更新包并显示进度。

更新签名不能关闭。私钥必须长期安全保存；丢失私钥后，已安装版本将无法验证由新密钥签名的更新。

## 1. 生成签名密钥

在可信的本地环境执行：

```bash
npm run tauri signer generate -- -w ~/.tauri/markdownedit.key
```

该命令会生成：

- 私钥：`~/.tauri/markdownedit.key`，严禁提交到仓库。
- 公钥：命令输出或对应公钥文件，可安全放入 GitHub Repository Variables。

## 2. 配置 GitHub Actions

进入仓库 **Settings → Secrets and variables → Actions**。

创建 Repository secrets：

- `TAURI_SIGNING_PRIVATE_KEY`：私钥文件的完整内容。
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：生成密钥时设置的密码；无密码时使用空字符串。

创建 Repository variable：

- `MARKDOWNEDIT_UPDATER_PUBLIC_KEY`：公钥的完整内容。

`.github/workflows/release.yml` 会将公钥作为编译期变量嵌入应用，并使用私钥签名发布产物。

## 3. 发布新版本

1. 从 `dev` 创建 `release/x.y.z`。
2. 更新 `src-tauri/tauri.conf.json` 和 `src-tauri/Cargo.toml` 的版本。
3. 更新 `CHANGELOG.md`。
4. 将 release 分支合并到 `main`。
5. 创建并推送标签：

```bash
git tag v1.2.0
git push origin v1.2.0
```

GitHub Actions 将构建 Windows 安装包、更新签名和 `latest.json`，并上传到同一个 GitHub Release。

应用使用以下固定地址检查最新版本：

```text
https://github.com/beidaomitu233/markdownedit/releases/latest/download/latest.json
```

## 4. 本地验证

没有配置 `MARKDOWNEDIT_UPDATER_PUBLIC_KEY` 的本地构建可以正常启动，但“检查更新”会显示配置提示。要验证完整更新流程，请在构建前设置：

PowerShell：

```powershell
$env:MARKDOWNEDIT_UPDATER_PUBLIC_KEY = "公钥完整内容"
$env:TAURI_SIGNING_PRIVATE_KEY = "私钥路径或完整内容"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "密码"
npm run tauri build
```

更新测试必须使用比当前应用版本更高的 SemVer，并确保 Release 中存在有效的 `latest.json` 和签名产物。
