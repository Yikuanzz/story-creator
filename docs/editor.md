# 扉页编辑器使用与验收

## 从空稿开始

打开扉页后直接在草稿纸上输入。书名可以留空。点击左上方的作品名可以新建、改名或切换作品。同名作品各自保存，作品列表中的时间可帮助区分。切书前会等待当前保存完成。

输入、粘贴和中文输入法选词都不会触发模型。停止输入约 650 毫秒后启动本地保存。顶部依次显示等待保存、保存中和已保存。输入过程中保存状态的变化不会替换编辑框。专注按钮可以隐藏导航。使用系统的撤销与重做快捷键即可恢复编辑。

## 手工分章

将光标放在草稿中间，点击「在光标处分章」。章节页可以命名、手改和查看版本。章界只引用草稿位置，分章不会改动原文。点击「移动」后，在原稿中点击或用方向键放置光标，核对前后文字再确认。点击「合并」会移除相邻章界。

「撤销章界调整」恢复上一次调整前的章界。调整后写下的手改和快照仍会保留，受影响的旧章可在章节页查看。草稿已经变化时，旧章界不能直接恢复，请重新选择位置。来源位置被删除后，章界进入「待定位章界」，可根据原来的相邻文字手工重连。重连前不会擅自指向重复句。

## 手改、正文与导出

1. 在章节页点击「手改」，从章节原稿开始编辑。编辑自动保存。
2. 点击「保存快照」给当前文字命名。版本页可以从空白、原稿或旧快照另起手改，另起前的手改会保留为快照。
3. 点击「对比版本」选择改前和改后。变化处显示两侧文字和词语标记。可以讨论某一处差异，也可以在「手动配对」中分别选取两侧文字。单侧新增或删除时允许另一侧为空。
4. 在版本页对所需快照点击「指定正文」。继续编辑不会更改已指定的快照。再次点击「撤回正文」可取消指定。
5. 在章节页点击「连续阅读」或「导出正文」。导出预览列出跳过的章节。没有选定正文时不能导出。纯文本和 Markdown 均使用 UTF-8，只包含章名和已选正文。

Windows 桌面使用系统保存对话框。浏览器模式使用浏览器下载。正文导出不包含草稿、未选版本、边注或模型信息。

## 保存失败与恢复

保存失败时编辑框仍可使用。顶部提示可重试、另存文本或另存作品副本。版本冲突不会覆盖服务器里的更新。先另存副本，再打开原书核对。另存文本包含草稿、手改和快照，方便在其他位置找回文字。它不包含完整作品的所有结构。

正常关闭桌面窗口时，程序等待保存。浏览器关闭前若仍有未保存内容，会提示保留窗口。编辑器还会将待保存内容缓存在当前本机浏览器配置中。重开同一地址且服务器版本未变化时会恢复缓冲。若服务器版本已变化，可在作品管理中将缓冲恢复为独立副本。缓冲空间不足时会提示保持窗口打开，直到显示已保存。

默认数据目录为 `%LOCALAPPDATA%\Feiye\Workspace`，数据库文件为 `workspace.sqlite`。自定义 `-data` 时以指定目录为准。需要复制数据库时先正常退出程序，再复制整个数据目录。不要在程序运行时只复制数据库主文件。

## 可重复验收

运行本地模型与保存队列测试。

```powershell
node --test tests/editor-model.test.mjs tests/editor-store.test.mjs
```

浏览器验收需要 Node.js、Go，以及本机 Chrome 或 Edge。先在一个终端启动独立测试服务。

```powershell
go run . -browser -dev -data .tmp/editor-e2e -listen 127.0.0.1:18743
```

在另一个终端运行验收。脚本使用独立的无头浏览器配置，通过 DevTools 管道操作页面，无需安装前端依赖。未自动找到浏览器时，先设置 `CHROME_PATH` 为可执行文件路径。

```powershell
node tests/editor-browser.cjs http://127.0.0.1:18743
```

脚本会在指定服务中创建测试作品，并将截图及导出文件写到 `.tmp/editor-e2e-results`。请始终使用独立测试目录。验收覆盖中文组合输入跨保存、撤销重做、长文粘贴与焦点、章界移动和撤销、待定位重连、撤销后找回新手改、快照比较与选正文、实际导出、两书光标恢复、模拟保存失败另存和重试。组合输入由浏览器协议模拟，真实输入法候选窗口仍可在 Windows 上人工检查。

2026 年 12 月 29 日的 Windows 验收中，10 项模型与保存队列测试通过，独立 Chrome 流程通过。1366×768 空稿截图见 [editor-empty-1366.png](../tests/editor-empty-1366.png)。空稿在该尺寸下无页面滚动，分章栏位于纵向 701 至 750 像素。无头浏览器在重开后偶发截图超时，正文与游标断言仍会执行。

<details>
<summary>空稿插画的生成记录</summary>

使用内置 imagegen，透明底。图片保存于 `web/empty-crane.png`，仅在空稿右下角显示，输入后隐藏。已检查 PNG 含透明通道。

生成提示词

```text
Use case: illustration-story. Asset type: small decorative spot illustration for a Chinese literary writing desktop app. An original delicate watercolor and colored-pencil illustration of a vermilion folded origami paper crane just taking flight from the nib of a dark ink-green fountain pen, two tiny ink droplets nearby. Restrained hand-painted watercolor washes, subtle paper grain within the painted shapes, elegant fine contours, literary bookplate feel. Compact diagonal composition, pen lower left and crane upper right, isolated on genuinely transparent background, crisp edges and generous transparent margin. Deep teal, warm vermilion, muted sepia. No text, no lettering, no border, no watermark, no additional objects.
```

</details>
