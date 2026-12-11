# 工具链与 AI 操作：踩坑记录

> 2026-12-11 会话中真实踩到并当场修掉的坑。这些不是插件代码逻辑，而是**本机环境 / 工具用法**，
> 换任何 AI 接手都会再遇到，所以单独记一份。
> 维护规则：以后再踩到同类工具坑，同一提交里追加到这里。

## Git Bash / MSYS 下内联脚本的反斜杠会被改写

**现象**：用 Bash 工具跑 `python - <<'PY'` 内联脚本写正则时，`\s` 被改成 `/s`、`\.` 被改成 `.`、`\{` 被吃掉，直接 `SyntaxError: invalid syntax`。加了引号的 heredoc（`<<'PY'`）也一样会发生，不是 shell 变量展开的问题。

**坑在哪**：这会让「明明写对了正则却报语法错」，很容易误判成 Python 版本或编码问题。

**正确做法**：需要内联脚本时，先用 Write 工具把脚本写到临时文件（例如 `C:/Users/godzs/AppData/Local/Temp/fix.py`），再 `python <绝对路径>` 执行；用完删掉临时文件。脚本里尽量不用正则，用 `str.index()` / `str.replace()` 更稳。

## bash `grep` 读 UTF-8 中文文件会输出 mojibake

**现象**：`grep -n "关键词" AGENTS.md` 在中国区 Git Bash 下经常输出乱码（`浠撳簱...`），而 `sed -n '117,127p'` 和 Python `io.open(..., encoding="utf-8")` 显示正常。

**坑在哪**：拿乱码输出去判断"文档里有没有这条内容"会得出错误结论，甚至据此改错文件。

**正确做法**：核对中文文件内容用 Read 工具、Python 按 UTF-8 读，或 `sed`；不要用 bash `grep` 的输出下结论。Grep 工具（IDE 侧）正常。

## Write 工具覆盖已有文件前必须先 Read

同一会话里多次遇到：直接 Write 一个已存在的文件会被拒绝，提示先 Read。改已有文件优先用 Edit；确需整文件覆盖时先 Read 一次。

## 用行号批量改文件时，先 assert 锚点行

**现象**：本次压缩 `AGENTS.md` 时，之前刚插入了一行文档索引，导致后续行号整体 +1；直接按旧行号切片会把错误的段落替换掉。

**正确做法**：脚本里先断言锚点内容再替换，例如
```python
assert lines[55].startswith("## 3."), lines[55]
assert lines[144].startswith("- **"), lines[144]
```
断言失败时文件不会被写，这次正是靠它拦住了错误替换。拆完之后再做一次覆盖校验（原 72 条里 71 条逐字保留）。

## 查 CI 结果：本机 `gh` 不可用

`gh run list` 在这台机器上不可用（走 Git Bash 时找不到命令）。查询发版后的 CI：

```bash
TOKEN=$(cat .gh-token)
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.github.com/repos/2628716354/ObPlugin/actions/runs?per_page=1" \
  | python -c "import json,sys; d=json.load(sys.stdin)['workflow_runs'][0]; print(d['head_sha'][:7], d['status'], d['conclusion'])"
```

轮询到 `conclusion` 为 `success` / `failure` 即可，不要按固定秒数 sleep 等待。

## PowerShell 5 传 JSON 不要用 `curl.exe -d '{"..."}'`

**现象**：在 PowerShell 5 里 `curl.exe -d '{"description":"","homepage":""}'` 会被原生参数传递剥掉引号，GitHub API 返回 `Problems parsing JSON`；`Set-Content -Encoding utf8NoBOM` 也不可用（那是 PowerShell 7 的枚举，PS5 只有 `UTF8` 且带 BOM）。

**正确做法**：调 GitHub API 优先用 `Invoke-RestMethod`，把 JSON 作为 `-Body` 字符串、认证放 `-Headers`：

```powershell
$headers = @{ Authorization = "Bearer $token"; Accept = "application/vnd.github+json"; "User-Agent" = "obplugin" }
Invoke-RestMethod -Method Patch -Uri 'https://api.github.com/repos/...' -Headers $headers -Body '{"description":"","homepage":""}' -ContentType 'application/json'
```

确需 `curl.exe` 时把 JSON 写到临时文件（用 .NET `[IO.File]::WriteAllText(..., New-Object Text.UTF8Encoding($false))` 写无 BOM），再 `--data-binary "@文件"`。

## 发版前先 commit，发版后若有改动要手动补推

- `scripts/release.mjs` 预检要求**工作区干净**，所以改完代码必须先 `git add && git commit`，再 `npm run release -- --bump patch`；直接发版会被拒。
- 发版脚本只在发版那一刻推送两个远端。**发版之后再做文档 / 小改动，要手动 `git push origin main && git push github main`** —— v1.40.37 之后就漏推过一次，用户在 Gitee 上找不到新文档。这条也已写进 AGENTS.md 红线。

## UI 布局问题用「无头 Edge + 临时 harness」验证，别只靠推理

这几轮的配色弹窗、拖拽、粘贴图标都是这么定论的：

1. 需要现成组件时先用 esbuild 打一份单模块 IIFE：`npx esbuild src/core/ui/sortable-list.ts --bundle --format=iife --global-name=ObSortable --outfile=D:/tmp/sortable.js`。
2. harness 放 `D:/tmp`（Git Bash 的 `/tmp` 就是它；给浏览器的路径要 `cygpath -w` 转成 `D:\tmp\...`，别把 `/tmp/x.html` 直接拼进 `file://`）。
3. 抓数值：页面把 `getBoundingClientRect()` / `getComputedStyle()` 的结果写进 `<pre id="out">`，再用
   `msedge --headless=new --disable-gpu --allow-file-access-from-files --virtual-time-budget=1200 --dump-dom`
   取 DOM，`sed -n '/<pre id="out"/,/<\/pre>/p'` 提取（**不要用 bash grep 中文**，见上一条）。
4. 看观感：`--screenshot=D:/tmp/x.png --window-size=760,260` 再 ViewImage 读图；要看图标 / 1px 边框细节加 `--force-device-scale-factor=2`。
5. 断言里必须放**主题反向用例**（`.setting-item{padding:0!important;border-radius:0!important;border:0!important}`），否则「样式生效」只是假象。
6. harness 里没有 Obsidian 的 DOM 便捷方法（`createDiv` / `empty` / `addClass`），用原生 `document.createElement` 或静态 HTML；外链同目录 CSS 时必须带 `--allow-file-access-from-files`，否则 CSS 404，页面「看起来没坏」其实完全没样式。
7. Edge 的 `vbs_encoder.cc ... LoadEnclaveImageW failed` 是它自己的噪音，退出码 0、截图正常就忽略；临时文件用完删掉，别在 `D:/tmp` 里越堆越多。

## 不要猜图标名 / 宿主类名：直接查 `obsidian.asar`

**现象**：`setIcon(el, "某个 lucide 名")` 名字写错会**静默不渲染**，按钮变成一个空白方块，从截图很难分辨是「没样式」还是「图标不存在」。

**做法**：从 Obsidian 安装目录的 `resources/` 解出渲染进程代码再查：

```bash
cd "/c/Users/<user>/AppData/Local/Obsidian/resources"
npx --yes asar extract-file obsidian.asar app.js   # 约 3.3MB，查完删掉
grep -c "clipboard-paste" app.js                   # 图标名是否真的存在
```

图标定义就在 `app.js` 里（`6` = path 的 `d`，`5` = rect 的 `[x,y,w,h,rx]`），同一个文件还能核对真实类名与 `.modal` 结构；查完 `rm app.js`，别把解包产物留在仓库。

## Obsidian 1.15 官方 CLI：评估结论是不接入

CLI 是「命名管道 + 在渲染进程里执行 JS」，115 条命令覆盖搜索、未解析链接、daily append / prepend、导出 PDF；需要 1.12.7+ 安装包、设置里打开「命令行界面」、注册 PATH，且 Obsidian 必须正在运行。

**对插件本身价值不大**：我们就跑在进程内，`app.vault` / 元数据缓存这些 API 比 CLI 全；CLI 的写入面只有 `append` / `prepend`（外加按标题插入），做不了整页重写，`/lint` 这类活它干不了。它的定位是「**外部**终端里的 agent 操作 vault」，真要用就做成可选开关，而不是现在的依赖。
