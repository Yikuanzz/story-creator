# 扉页 · 故事工作台

> 为长篇故事写作打造的 Windows 本地工作台，让草稿、章节与修改过程留在同一个地方。

[![CI](https://github.com/Yikuanzz/story-creator/actions/workflows/ci.yml/badge.svg)](https://github.com/Yikuanzz/story-creator/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/Yikuanzz/story-creator)](https://github.com/Yikuanzz/story-creator/releases/latest)

[下载最新版](https://github.com/Yikuanzz/story-creator/releases/latest) · [更新记录](CHANGELOG.md) · [编辑器指南](docs/editor.md) · [模型指南](docs/ai.md)

## 功能亮点

- **连续写作**　按作品保存草稿和落笔位置，自动保存并保留恢复副本。
- **章节管理**　手工分章、调整章界，保存和比较修订版本。
- **主动对稿**　配置兼容模型后，可自行触发整理、试写和版本讨论，发送前核对内容。
- **正文导出**　选定当前正文版本后，导出 UTF-8 文本或 Markdown。
- **本地优先**　作品保存在本机 SQLite，模型密钥由 Windows 凭据管理器保存。

## 快速开始

从 [Releases](https://github.com/Yikuanzz/story-creator/releases/latest) 下载 Windows x64 可执行文件，或下载 `feiye-windows-amd64.zip` 后解压运行「扉页故事工作台.exe」。可用 `sha256.txt` 校验文件。需要 Microsoft Edge WebView2 Runtime。首次使用无需配置模型。

## 从源码构建

Windows 本地写作工作台。第一阶段支持连续草稿、手工分章、手改与正文导出，以及主动整理、试写和对稿。未配置模型时，写作和手工工作仍可离线使用。

## 构建与启动

需要 Windows 10 或 11、Go 1.27.2 或更新版本，以及 Microsoft Edge WebView2 Runtime。构建脚本使用 PowerShell 7。Go 模块固定在 `go.mod` 和 `go.sum`。首次构建需要下载公开依赖，下载完成后可以离线构建。前端使用本地静态 ES 模块，无需安装前端框架或 Bun。

在项目根目录的 PowerShell 中运行

```powershell
go version
go mod download
.\scripts\build.ps1
.\dist\扉页故事工作台.exe
```

构建产物包含前端文件。双击 `dist\扉页故事工作台.exe` 也可启动。默认监听 `127.0.0.1:18740`，仅本机可访问。若端口被占用，先关闭已运行的扉页。开发时可指定其他回环端口，恢复浏览器缓冲时应保持同一端口。

```powershell
go run . -browser -dev -data .tmp/dev-workspace -listen 127.0.0.1:18741
```

浏览器模式只启动服务，访问终端显示的地址即可。此例使用隔离目录。修改前端文件后刷新页面，修改 Go 文件后重新启动服务。正式使用时直接打开桌面程序。

## 写作与保存

新书可不填标题，直接在稿纸输入。点击左上作品名可新建、改名和切换。每本书独立保存草稿与落笔位置。输入时不会调用模型，停止输入后自动保存。顶部显示等待保存、保存中、已保存或保存失败。切书和正常关闭时会先处理待保存内容。

在草稿中将光标放到章界位置，使用分章操作。可在章节页命名、移动或合并章界。打开章节的手改页可直接编辑，保存命名快照，查看和比较版本。指定版本为当前正文后，才会进入正文预览与导出。导出可选 UTF-8 纯文本或 Markdown，并在预览中查看跳过的未定稿章节。

详细操作与浏览器验收见 [编辑器使用说明](docs/editor.md)。

保存失败时不要直接结束进程。先重试，也可使用失败提示中的另存文本或另存作品副本。发生版本冲突时，原来的服务器版本不会被旧内容覆盖。关闭窗口时若保存失败，选择返回工作台继续处理。强制结束后重开会读取最后成功落盘的内容，浏览器本地缓冲可用时也会提示恢复。

## 模型与对稿

在「模型设置」中添加 OpenAI 兼容的文本服务。选择 Ollama 或 LM Studio 预设会自动读取模型。自定义地址可点击「获取列表」，搜索后选择，或直接输入模型 ID。「测试连接」只发送固定测试文字。保存后可按整理、试写和对稿分别指定服务。详见[模型配置与发送范围](docs/ai.md)。

无密钥的本机服务可留空密钥，远程服务按服务要求填写。密钥保存在当前 Windows 用户的凭据管理器中，普通配置文件和作品库不保存密钥。

整理、试写与对稿均由作者主动触发。发送前核对目标和实际文本，远程连接会提示内容将离开本机。可以删减预览内容或取消。服务失败后可主动重试，工作台不会自动改发其他服务。

对稿时选定两版和差异，说明意图后展开对话。选择「只聊到这」不会保存经验。若要保留，逐条勾选并修改措辞、适用情境和例外。新经验默认仅参考，启用本书试写后，可在下一次发送预览中检查并跳过。停用后不会继续引用。

模型连接、发送边界与排错详见 [模型使用说明](docs/ai.md)。

## 数据位置与找回

桌面版的 WebView2 资料保存在数据目录下的 `WebViewHost\Feiye\WebView2`，用于本地缓冲等浏览器状态。使用 `-data` 时，该资料随对应目录隔离。缓冲可能包含尚未保存的稿件，备份时应像正文一样保管。WebView2 缓存可能较大，备份前请先正常退出桌面程序。

每次保存会保留整书自动恢复副本。新建作品仅保留最近八次自动副本，迁移前已存在的作品不清理旧副本。命名快照、AI 样稿和手改版本属于作品内容，均随当前作品保存，不受自动副本数量限制。

默认目录为 `%LOCALAPPDATA%\Feiye\Workspace`。其中 `workspace.sqlite` 保存作品与修订，`ai-profiles.json` 保存不含密钥的连接配置。SQLite 运行时可能同时存在 `workspace.sqlite-wal` 和 `workspace.sqlite-shm`。可用 `-data <目录>` 选择独立数据位置。

备份数据库时先正常关闭所有使用该目录的扉页进程，再复制整个目录。恢复时将备份复制到新的目录，用 `-data` 打开副本，保留原目录。Windows 凭据不会随目录复制，需要在新账户或新电脑重新配置。正文导出只包含选定正文，无法代替完整数据库备份。

如提示目录不可写或空间不足，先保留当前窗口并另存恢复文本。确认磁盘空间和目录权限后重试，或将作品副本保存到可写目录。若应用无法启动，可先用 `-data` 指向新的可写测试目录排查，避免覆盖原库。

## 离线测试

```powershell
.\scripts\test.ps1
go test ./...
```

Go 测试使用临时数据库，覆盖首次创建、重开、版本冲突和迁移失败回滚。若本机安装 Node，脚本也运行前端测试。模型测试使用本机模拟服务。

可选的 Windows 原生验收需要 Node 24 和 PowerShell 7，会打开测试窗口并强制终止它自己启动的测试进程。脚本还会操作该进程的保存对话框。它只使用新建的 `.tmp/native-acceptance-*` 目录，记录结果于该目录的 `results.txt`。

```powershell
New-Item -ItemType Directory -Force .tmp/bin | Out-Null
go build -o .tmp/bin/workbench-dev.exe .
node scripts/native-check.mjs .tmp/bin/workbench-dev.exe
```

如需验证已打包资源，可对构建产物追加 `--bundled`。

```powershell
node scripts/native-check.mjs .\dist\扉页故事工作台.exe --bundled
```

隐藏窗口启动检查也可单独运行

```powershell
.\.tmp\bin\workbench-dev.exe -smoke-desktop -data .tmp/desktop-smoke
```
