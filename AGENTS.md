# AGENTS.md — ObPlugin 交接说明

给接手这个仓库的 AI/开发者看：怎么改、怎么验证、怎么发版。**改完代码必须按第 2 节发版**，否则用户端 BRAT / 面板更新拿不到新版本。

> **维护约定（每个 AI / 开发者都要遵守）**：**每次改完代码，顺手更新本文件**，保持「简洁但足够新」。以下变化必须反映进来：增删/重命名模块（第 4 节代码地图）、设置结构或卡片变化（第 3 节）、构建/发版流程变化（第 2 节）、新增或失效的硬性约束（第 3 节）。只记接手者需要知道的现状与约束，不要堆流水账；过时的条目直接改掉或删除，不要留着误导后人。

## 0. 开工第一件事：同步远端（教训）

**动手改代码前，先确认远端有没有新提交。** 仓库虽然是私有的、只有一人在改，但同一个人会在**公司电脑白天写、家里电脑晚上写**，隔一天或多半天空档后再动，很容易忘记先同步。

```bash
git fetch --all --prune
git log --oneline HEAD..origin/main    # 有输出 = 远端领先，必须先同步
git pull --rebase origin main          # 远端领先时
```

- **什么时候要查**：隔了半天以上没动过这个仓库、换了机器 / 换了工作目录、或新开一个 AI 会话接手时。**一次会话里查过一次就够了**，不用每步都查（仓库私有、单人维护）。
- **为什么要查**：曾经发生过——本会话从 v1.31.13 起改 lint，实际远端已被另一次会话（公司电脑）发布到 v1.33.5（新增 `/explore`、斜杠命令管理）。结果本地重复实现、发版被拒、误升版本号和误建 tag，最后只能删 tag、rebase、手工合并 `AGENTS.md` / `llm-chat-view.ts` / `main.js` 再重发。
- **同步后必须**：`npm run build && npm test`，改到别人的功能就保留其行为、重新构建 `main.js`，然后按**新版本号**发版，不要回退版本号。
- 发版脚本的预检（第 2 节）也会在升版本前拦一次远端领先，但那只能救「发版那一刻」，救不了「已经重复写了一整天」。

## 1. 项目概况

- Obsidian 插件，`manifest.json` 的 `id = obplugin`，显示名 `★ ObPlugin`，`minAppVersion = 1.7.0`（PDF 书签需 Chromium 126+ / Obsidian 1.7+）
- 双仓库：Gitee `goodzs/ObPlugin`（origin，主）、GitHub `2628716354/ObPlugin`（github，供 BRAT 安装）
- 功能：**导出**（命令「导出当前笔记…」是唯一入口，弹窗里选格式与范围 + 预览 + 排版参数）：**DOCX**（图片内嵌、Word 真编号列表）/ **PDF**（Chromium printToPDF + h1~h6 原生书签；纸张尺寸、页边距、打印背景、页眉页脚可在设置里调，单篇可用 front matter 覆盖；导出前可预览排版，front matter 的 author / subject / keywords 写进 PDF 文档属性；可把链接到的子笔记合并成一本 PDF，也能整文件夹批量导出（带进度））/ **EPUB**（递归收录 `[[笔记]]`、`![[笔记]]`、`[文字](笔记.md)` 指向的子笔记合并成一本书，图片内嵌、全标题目录）；**LLM 对话**（右侧边栏，OpenAI 兼容 / Anthropic 直连流式输出，会话管理、上下文预算、@笔记引用、回复状态条（吞吐 / 缓存命中率 / 上下文占比）、会话归档（总结精华写入 `wikiRoot/raw/` 并新开会话）；可切换到 **ACP 代理**（仅桌面端）：读写文件、终端命令、权限确认、diff 预览、审计日志、计划同步待办）；**LLM Wiki**（对话面板内 `/ingest`（不带参数批量整理 raw，处理完移到 legacy）、`/query`、`/lint`（本地检查 + AI 全局整理，自动清理 author 等属性里的 wiki 链接以免污染关系图谱）、`/explore [主题]`（写短篇到 drafts，随机时不指定主题则从已有 Wiki 页面延伸选题，右键消息 ask 提问 → grill me 拷打（每轮 ≤3 题）→ 写回短篇，形成吸收-验证-内化-迭代闭环）、`/init` 斜杠命令，页面/索引/标签索引/日志/待办落在 `wikiRoot`（raw/wiki/drafts/legacy 四个子目录固定），ingest 可自动生成标签写入 frontmatter；ACP 后端走代理直写（代理自己读 raw、读写 wiki 页面，不传正文要 JSON），直连保持 JSON；Vault 是 Git 仓库时 ingest / lint / init 执行前后都自动快照，支持命令回滚最近一次 Wiki 指令）；**样式设置**（全自研：解析主题/片段里的 CSS `@settings` 注释块，颜色（含 8 种格式 / alt-format / 双主题 / color-gradient）、字体、尺寸、开关与 body class 一处分组调整，面板内搜索、折叠、单项还原、导入导出 JSON，可把当前整套设置存成**自定义整体配色方案**（自动作为主题「整体配色」下拉的额外选项）；弹窗为**单列配置**：顶部「管理」栏（配色入口与配置列数各一行，默认 1 列），按作用范围分成「界面 / 内容预览」两大块、列数可调的紧凑参数网格、描述收进 ⓘ 图标悬浮提示；「预览」按钮另开真实 Markdown 预览弹窗，改任意值预览与主窗口同步刷新）；设置面板内检查更新与一键自更新（只重载本插件）；渲染层支持 GFM 任务列表 / 脚注 / 引用式链接、Obsidian 的 `==高亮==` 与 `%%注释%%`、块级 HTML 保留文字，不静默丢文本；**文件操作**（仅桌面端：文件列表里 Ctrl+C / Ctrl+X 写入**内部剪贴板**并尽力写系统剪贴板（可直接粘到资源管理器 / 聊天窗口），点过文件夹后 Ctrl+V 把剪贴板里的文件搬进该文件夹（同名自动加 (1)、(2)，Vault 内移动走 renameFile 会更新双链）；拖拽**原生优先**——直接拖完全交给 Obsidian（拖进文件夹移动、拖到编辑器插入链接），只有按住 Ctrl / Cmd 拖才转成系统级拖拽把文件拖出到其它程序）；**AnyToMd**（仅桌面端：右键 Word / PPT / Excel / ODF / RTF / EPUB / CSV / PDF →「AnyToMd：转换为 Markdown」，输出同目录同名 .md、不覆盖已有（加 (1)、(2)）；转换器可选：anydoc（firecrawl/anydoc 的**单文件 N-API 模块**，进程内 `require`）与 docling（docling.rs 的**命令行程序**，解压后 `spawn`），设置面板里按需下载到运行时根目录的 `anydoc` / `docling`，不依赖 npm / 系统 Node；本地无 OCR，扫描版 PDF 会明确报错）；**清理附件**（复刻 oz-clear-unused-images：命令「清理未引用的图片 / 清理未引用的附件」按 `metadataCache.resolvedLinks` 与全库文件做差集，支持排除目录（可含子目录）与 Obsidian 回收站 / 系统回收站 / 永久删除三种去向，永久删除前二次确认，删完按设置弹清单）- **暂缓功能（不要重启，除非用户明确要求）**：**代码块美化**（参照 Obsidian-Code-Styler）——阅读视图包一层 DOM 不难，但实时预览里代码块没有现成 widget 可挂，只能用 CM6 `Decoration.replace` 藏围栏、插行号 / 标题栏 widget，并自己处理光标、输入法、搜索高亮、折叠冲突，维护成本过高；**表格增强**已实现但默认停用（schema 26）。两者都等 Obsidian 提供原生能力或需求明显变强后再评估，不要因为「看起来像」就顺手实现。
- 参考环境：Obsidian 1.15.1 / Electron 43.8.9 / Chromium 150

## 2. 开发与发版流程（核心）

```powershell
npm run build                              # tsc strict 类型检查 + esbuild 打包，产出 main.js
npm test                                   # vitest 单元测试（tests/）
npm run test:watch                         # 测试监听模式
npm run dev                                # 开发监听模式（不产出发布物）
npm run deploy -- --vault "<库路径>"        # 本地安装到指定 Vault 用于调试
npm run release                              # 发版：按提交类型自动判定版本位（默认）
npm run release -- --bump patch              # 强制 patch（修 bug / 文案 / 重构 / 测试）
npm run release -- --bump minor              # 强制 minor（用户可见的新功能）
npm run release -- --bump major              # 强制 major（配置结构不兼容、命令 id 改名）
npm run release -- --no-bump                 # 重发当前版本（补传附件）
```

**版本位判定**（`scripts/version-policy.mjs`，纯函数有单测）：自上个 tag 以来有 `!:` 或 `BREAKING CHANGE` → major；有 `feat:` / `feat(scope):` → minor；其余 → patch。判定理由会打进发布日志。发版前务必让提交信息如实反映类型，否则 auto 会判错；确实要偏离时用 `--bump` 显式覆盖。

`scripts/release.mjs` 依次：检查 token / 工作区干净 → **预检双远端可达且远端 main 不领先本地** → 构建 → 升版本（`package.json` / `manifest.json` / `versions.json`）→ commit → 打 tag → 推 Gitee → 推 GitHub（代理 + token）→ 创建 Release 并同步三个附件 → **刷新 jsDelivr 缓存**。任一步失败会打印已完成阶段，可用 `--no-bump` 续跑（不升版本、补推补传）。

- **发版前必须确认远端没有领先**：多个会话 / 多台机器可能同时开发同一个仓库。脚本预检会 `git fetch` 并比较远端 main 与本地 HEAD，远端领先或有分叉时**在升版本号之前就失败**（否则会留下「版本已升、tag 已建、push 被拒」的半成品）。手动开发时也要先 `git fetch --all` 再动手，避免重复实现别人已发布的功能

- `styles.css` 是**手写源文件**，`npm run build` 只产出 `main.js`；两者都必须进 git（Release 附件依赖仓库根文件）
- `npm run deploy` 只复制文件到 Vault，**Obsidian 需执行「Reload app without saving」或关开一次插件**才会加载新 `main.js`；`--skip-build` 只用于刚发版后，避免把旧产物复制过去
- Release 附件用「`.uploading` 暂存名上传 → 删旧 → 重命名」的准原子流程，避免上传失败留下缺 `main.js` 的 Release；重命名失败会自动直接补传
- 发版后不要手工再改版本号，也不要单独 `git push` tag，版本一致性由脚本保证

### 凭证与网络

- GitHub 推送 token：仓库根 `.gh-token`（已 gitignore）或环境变量 `GITHUB_TOKEN`
- token **必须带 workflow 权限**（fine-grained → Repository permissions → Workflows: Read and write；classic 需勾 `workflow`），否则推送 `.github/workflows/` 下的改动会被拒（`refusing to allow a Personal Access Token to create or update workflow`）。只改普通文件不受影响，但一旦动 CI 配置就会卡在推 main 这一步
- **网络 / Release 附件**：API 先直连通、失败再走 git config 代理回退，两条通道都要保留；附件重命名后必须回读校验，否则会出现「日志成功但 Release 里没有 main.js」。详见 `docs/release-notes.md`。

## 3. 硬性约束（摘要）

> 本节只保留**一句话级**约束。完整理由、踩坑链与禁止事项按领域放在 `docs/`；
> **修改任一功能前必须先读对应文档**，改完在同一提交里同步更新文档，否则视为未完成。

| 领域 | 改代码前必读 |
| --- | --- |
| 通用约定 / UI / 测试 / 第三方插件冲突 | `docs/conventions-notes.md` |
| 发版 / 网络 / Release 附件 | `docs/release-notes.md` |
| 工具链 / AI 操作（Git Bash、编码、行号改动） | `docs/tooling-notes.md` |
| 样式设置 | `docs/style-settings-notes.md` |
| LLM 对话 / ACP UI / 长任务 | `docs/llm-chat-notes.md` |
| Wiki / ingest / 斜杠命令 / lint / Git 快照 | `docs/wiki-notes.md` |
| 仓库快速切换 | `docs/vault-switch-notes.md` |

**不读文档也必须守住的红线**
- `manifest.id` 固定 `obplugin`，不改（改了等于新插件，用户设置失效）。
- 桌面端专有 API 一律经 `getNodeRequire()` 守卫；移动端不 patch。
- 不迁移 `getSettingDefinitions()`（会把 minAppVersion 抬到 1.13，砍掉 1.7~1.12 用户）。
- 读文件区分「不存在」与「读取失败」：失败必须抛错，不能当空内容覆盖。
- 未支持的语法走 `fallbackText` 兜底，**绝不丢文本**。
- 所有悬浮提示统一走 `src/core/ui/tooltip.ts` 的 `data-tip`，不要加 `aria-label`。
- 往右键菜单加项一律走 `core/host/menu.ts` 的 `contributeFileMenuItem`（id 去重 + `scope` 回收）；**不要靠 `menu.items` 里的标题去重**，Obsidian 内部结构取不到 item 标题，等于没去重。功能里的 `workspace.on` / `document.addEventListener` / 定时器一律挂 `host.scope`，`main.ts` 的 `onunload` 会统一 dispose（Obsidian 只自动回收 `registerEvent` 登记的监听；弹窗内部自己挂的 document 监听仍要在 `onClose` 里摘）。
- 图标名 / 宿主类名不要猜：从 `obsidian.asar` 的 `app.js` 里查（`npx asar extract-file`），`setIcon` 写错名字会静默渲染成空白。
- 所有会改动 Wiki 的指令执行前后都要 Git 快照；**取消 ≠ 回滚**。
- LLM 协议层不依赖 obsidian / DOM；ACP 只做协议，桌面端子进程走守卫。
- 发版前确认远端没领先；**发版后如有后续提交，必须单独推送两个远端**（v1.40.37 后漏推过一次）。
- 仓库切换：隐藏窗口只能自己 show 自己；几何只做差量；show 失败绝不 hide 当前窗口。
- 文件拖拽**原生优先**：直接拖必须留给 Obsidian，只有按住 Ctrl / Cmd 才转成系统级拖拽；「全部接管 + 按落点分派」实测会废掉原生拖放并造成拖拽状态残留，不要再试。
- 双仓库必须保持公开：检查更新 / 自更新全部走匿名 jsDelivr、Gitee raw、GitHub contents，改私有后统一 404；要私有源码就另建公开分发仓库，不要把 token 打进 `main.js`。
- 功能的命令 / 功能区图标只能经 `FeatureHost` 注册（`main.createHost()` → `CapabilityRegistry`），不要直接 `this.addCommand` / `this.addRibbonIcon`：否则卡片齿轮里改不了，用户中途隐藏又显示后，功能的 `dispose()` 也撤不掉那一次重挂的元素。另注意 `Plugin.addCommand` 会**就地**给命令 id / name 加前缀，`removeCommand` 只接受未加前缀的 id —— 撤销用原始 id、重挂传副本（细节见 `docs/conventions-notes.md`）。

## 4. 代码地图

| 路径 | 职责 |
|---|---|
| `src/main.ts` | 入口：加载设置、按 `disabledFeatures` 注册已启用功能、`setFeatureEnabled` 运行时启停、设置面板与 `checkForUpdates`（不含具体业务） |
| `src/core/feature.ts` | 功能契约：`FeatureModule`（register 返回 `FeatureRegistration.dispose` + settingsCard）与 `FeatureHost`（插件暴露给功能的能力，含 `scope` 生命周期作用域与 `removeCommand`）；`SettingsHost` 是「只读写设置」的窄类型，设置面板里的弹窗用它 |
| `src/core/host/scope.ts` | 功能级生命周期作用域：`onWorkspace` / `onDom` / `interval` / `cleanup` 全登记在 scope 上，功能停用或插件卸载时统一回收（`main.ts` 每个功能一份，`tab.ts` 每次 `display()` 换一份）。**功能里不要写裸 `workspace.on` / `document.addEventListener`** —— 忘了 `off` 就会跨热重载残留，右键菜单叠出多条就是这么来的 |
| `src/core/host/menu.ts` | 右键菜单贡献点：`contributeFileMenuItem(scope, {id,title,icon,match,run})` 一处处理「是否显示 / 去重 / 随功能回收」；去重标记打在 `Menu` 对象上（`claimMenuItem`），跨插件实例共享 |
| `src/core/host/plugin-settings.ts` | `openPluginSettings(host)`：打开本插件设置页并定位页签（未公开接口 + 降级 try/catch），不要在功能里各写一遍 |
| `src/core/ui/popover.ts` | 通用浮层组件 `renderPopover({id,icon,label,content})` → `{toggle,panel}`：原生 Popover API（点外部 / Esc 由浏览器收起）+ CSS anchor positioning，样式在 styles.css 的 `.obplugin-popover` |
| `src/core/capabilities.ts` | 功能能力偏好纯逻辑：`capabilityKey` / `normalizeCapabilities` / `resolveCapabilityLabel` / `capabilitySummary`（不依赖 obsidian，可单测） |
| `src/core/capability-registry.ts` | 能力登记表：`createHost()` 交给功能的 addCommand / addRibbonIcon 都经这里，按 `settings.capabilities` 决定挂不挂、叫什么、用哪个图标；支持 `apply` / `reset` / `removeCommand` / `clearFeature`，隐藏时给功能区返回脱管占位元素 |
| `src/core/ui/tooltip.ts` | 全局悬浮提示基层组件：`attachTooltip` / `addInfoIcon` / `enhanceTooltips` / `hideTooltip`；每文档共用一个提示节点，悬停 60ms 即出、多行、越界翻转，`display` 同步显隐；支持**惰性内容** `() => string`（数量 / 状态类文案在显示那一刻才求值）；自动弹出有两道闸：指针触发要求「元素挂上之后指针真的动过」，focus 触发只认 Tab 键盘导航（点击 / 弹窗开关导致的焦点归还不弹） |
| `src/core/ui/clipboard.ts` | 剪贴板基层组件：`readClipboardText()`（不可用返回 `null`，与「空剪贴板」区分）、`pasteIntoTextarea()`（整段替换 + 归零滚动 + 光标回开头，空白文本不覆盖）、`addPasteButton()`（`clipboard-paste` 图标 + `attachTooltip`，成功 / 失败都有 Notice）；配色方案编辑、从 JSON 新建方案、样式导入三处共用 |
| `src/core/ui/sortable-list.ts` | 通用拖拽排序组件：Pointer Events + transform 预览、键盘 ↑/↓ 排序、`data-sort-key` 行 + `onReorder` 回调；**监听器委托到 `document` 捕获阶段**（`capture:true`，不在手柄上逐个绑、也不用 MutationObserver，行重建无需补绑），`pointerdown` 用 `closest(handleSelector)` 认手柄、`ignoreSelector` 先排除；拖动期间只要指针在文档里就一直跟手，`setPointerCapture` 失败不能卡住 `drag`，新的 `pointerdown` 会重置没收到 `pointerup` 的陈旧状态；斜杠命令弹窗与齿轮功能菜单共用 |
| `src/core/settings/config.ts` | 设置结构、默认值、`schemaVersion`（当前 27；24 = `any-to-md` 一次性加入默认停用，25 = 新增 `tablePlus` 全局默认，26 = `table-plus` 改为默认停用，27 = 新增 `cleanImages`）、迁移与深合并、`normalizeDisabledFeatures` / `isFeatureEnabled` / `capabilities` 规整、`llm.slashCommands` 规整 |
| `src/core/ui/confirm-modal.ts` | 通用二次确认弹窗 `confirmAction(app, {title, message, cta, onConfirm})`：卸载运行时这类不可撤销动作统一走它，默认焦点在「取消」；不要用点两次或 `window.confirm` |
| `src/features/table-plus/` | 表格增强（**默认停用**：`disabledFeatures` 默认含 `table-plus`，schema 26 迁移补一次；停用时卡片、阅读视图增强、编辑器扩展、清除命令都不注册，在「功能管理」里手动开启后才生效。阅读视图 / 实时预览 / PDF / EPUB 导出都增强，但**实时预览不接管表格编辑**）：配置以一行 `%% obplugin-table: {json} %%` 存在表格下方（Obsidian 原生注释：实时预览与阅读视图都不渲染，只有源码模式可见；不要改回 HTML 注释，编辑模式会把原文暴露出来；v1.54.0 写下的 `<!-- obplugin-table -->` 仍兼容读取、写回时自动换成 `%%`），表格正文始终是标准 GFM。`core/meta` 负责注释校验/序列化/未知键保留/越界列裁剪，`core/source` 负责全文表格定位与**只改注释行**的写回（CRLF 安全、写前校验表格原文），`core/style` 合并全局默认与单表覆盖；`view.ts` 用 `ctx.sourcePath` + `vault.cachedRead` 定位（不要用 activeFile），拖宽/双击还原/右键着色对齐/悬浮工具条都经 `host.scope` 委托，`save.ts` 串行队列内重读最新 meta，避免连续点击互相覆盖；`export-meta.ts` 按 mdast 表格顺序提供视图，**数量对不上就整体不增强**；`dom.ts` 是阅读视图与实时预览共用的套样式 / 还原实现（工具条与拖宽手柄只在阅读视图挂），`live-preview.ts` 用 `ViewPlugin` 在 Obsidian 已渲染的 `.cm-table-widget > .table-wrapper > table` 部件上补 colgroup / 颜色 / 对齐（`update` 后合并到一帧重扫、按配置签名跳过重画；光标进入表格时 Obsidian 换回 Markdown 源码、增强消失属预期），`core/match.ts` 负责 DOM 表 → 源码表的匹配（表头文本 + `posAtDOM` / `posAtCoords` 给出的行号两路证据，歧义就放弃而不是猜）；导出的 `markdown/parse.ts` 会先 `stripObsidianComments` 剥掉 `%%` 注释（含本功能的配置行），否则 remark 会把注释原文印进 PDF/EPUB/DOCX。样式全部限定 `.obplugin-table-plus`，导出 CSS 另见 `pdf/render.ts` / `epub/package.ts` |
| `src/features/any-to-md/` | AnyToMd（**默认停用**：`disabledFeatures` 默认含 `any-to-md`，schema 24 迁移补一次；停用时设置卡片与右键菜单都不出现，在「功能管理」里手动开启后才注册）：`converters.ts`（转换器抽象 + `run`/`test` + `normalizeConverterIds` / `selectedConverters`：去重并按 anydoc → docling 固定顺序，勾选先后不影响尝试顺序）、`platform.ts`（平台→资产名/下载源，纯逻辑）、`runtime.ts`（安装/状态/检查更新/自检/卸载/打开目录，`version.txt` 两行记版本 + 实际文件名）、`docling-models.ts`（docling 的 PDF ONNX 模型清单/路径映射/下载计划，纯逻辑）、`convert.ts`（`prepareConversion` / `convertToMarkdown` 只负责转；`writeConversionMarkdown` 写出时加 `<!-- anytomd · 源文件：xxx -->` 头标记，同名文件带标记就原地更新、否则按 (1)(2) 避让 —— 同一份源文件始终只有一份 md，避免用户打开旧文件误判「没变化」）、`diagnose.ts`（每次模型请求追加一行 JSON 到 `%TEMP%\obplugin-anytomd.log`，只记阶段/段号/字符数/耗时/错误、不记正文）、`local-format.ts`（**本地确定性排版**，不花 token：删页码/打印时间/「复制代码」残渣、重复页眉只留一次、`一、`→`##`、`（一）`/`1.1`→`###`、被硬换行拆碎的正文合并成段、连续代码行按语言猜 `ts/css/html` 包围栏；已有围栏原样保留。它是"模型原样返回 / 报错"时的兜底，保证磁盘上至少有一份结构能看的稿子）、`pipeline.ts`（**纯编排，本地校验优先**：勾选的转换器逐个转 → `inspectMarkdown` 判结构 → 结构干净才让 AI 复核语义、有硬伤**不打分**直接换下一个 → 全都不干净就把问题最少的那份交给 AI 修复；修复前先经 `onRawReady` 把原文落盘、修好后原地覆盖同一份（AI 失败也不丢结果），打分解析失败不再阻断修复 —— 这正是「AI 打分结果无法解析 → 直接用原稿、看起来经手了还是一坨」的根因；修复 3 段并行（`REWRITE_CONCURRENCY`，串行要等 100 秒），跑完比较每段是否真有改动，全都没改就提示「原样返回、建议换模型」）、`ai.ts`（打分提示词按**硬性缺陷封顶**：代码没 ``` / 页码页脚残留 / 段落被硬换行拆碎 / 标题没 # 分级 / 表格拍散 → 分别封到 4~6 分，否则 PDF 稿永远拿 8 分、走不到修复；`sampleForScore` 取开头 8000 + 结尾 2000 字，页脚页码在文末；`parseScore` 容错解析；`splitForRewrite` 每段 6000 字、`MAX_REWRITE_TOTAL` 12 万字封顶、`unwrapFence` 剥掉模型包住整段的 ```markdown）、`quality.ts`（**本地结构校验**：围栏外代码样行 / 页码与打印时间戳 / 「复制代码」残留 / 无 # 却有一、编号标题 / 正文行大多没有句末标点 → 判为硬换行；围栏数为奇数说明切在半截代码上、跳过代码与硬换行判定避免误报；判出不达标由调用方带问题清单重试一次）、`index.ts` 右键入口把 `convertToMarkdown` + `wiki/llm/complete.ts` 接进流水线，**进度走右上角常驻 Notice**（`new Notice(text, 0)` + 每秒 `setMessage`，文案保持短如 `AnyToMd · AI 修复 2/3 · 34s`；状态栏在底部太不起眼，长文案还会被 Notice 宽度裁掉），AI 用 Wiki 模块的服务商与密钥、没配 Key 时自动跳过打分。右键菜单走 `core/host/menu.ts` 贡献点。docling 无 `layout_heron.onnx` 时 PDF 自动走 `--text-layer-only`（数字版可用），扫描件由用户点「下载 PDF 模型」（约 200~300MB，并发 3、断点续传、重装保留 `.models`） |
| `src/core/settings/template.ts` | 面板模板壳：hero（名称 + 功能齿轮浮层）+ `buildTemplate()` 拼接各 feature 卡片并绑定启用状态 |
| `src/core/settings/tab.ts` | `ObPluginSettingTab` 面板壳：拼模板、齿轮浮层透明背板 + `window` 捕获关闭（监听挂 `FeatureScope`，每次 `display()` 换新、`hide()` 释放）、卡片标题齿轮的 `refreshCapabilityTips`「命令 N · 图标 M（隐藏 K）」；Alpine 状态由 `settings/state/` 拼装 |
| `src/core/settings/state/` | Alpine 状态分片（一卡片一文件）：`types`（`SettingsContext` / `AlpineScope`）、`update`（版本检查与自更新）、`export`（目录与同名处理）、`llm`（服务商 / 密钥 / 采样 / 高级设置 / 斜杠命令摘要 / Wiki 根目录与标签）、`runtime`（ACP 运行时安装 / 检查更新 / 测试连接 / 卸载与进度）、`table-plus`（表格增强六个全局开关，保存后重绘阅读视图）、`clean-images`（清理附件的去向 / 排除目录 / 含子目录 / 删除后清单）、`features`（功能清单 / 启停 / 拖拽排序 / 齿轮弹窗 / 样式与仓库切换入口）；`index.ts` 用展开拼成 `SettingsState` 并放跨分片的 `init()`（autoCheck 监听、`SortableList` 绑定、首次刷新运行时） |
| `src/core/settings/feature-card.ts` | 功能卡片统一标题区 `featureCardHeader({featureId,title,desc,help})`：标题 + 齿轮一行，卡片级说明挂在描述行最前面的 `?` 上（四个功能卡片都走这里，标题行结构一致、高度自然对齐） |
| `src/core/settings/capability-modal.ts` | 卡片标题齿轮的二级弹窗：按功能列出命令 / 功能区图标，隐藏、改名、换图标立即生效，可一键恢复默认；`capabilityGear(featureId)` 生成齿轮按钮 HTML（齿轮的悬浮提示在 `tab.ts` 里按实际注册数改写）。行首 ⓘ 只放该行独有的命令 / 图标 id，通用规则写在顶部 |
| `src/core/icons.ts` | 图标清单纯逻辑（可单测）：`normalizeIconChoices` 按去掉 `lucide-` 的展示名去重、`filterIconChoices` 空格分词全部命中的过滤 + 240 条上限、`displayIconName` |
| `src/core/settings/icon-picker-modal.ts` | 图标选择器：`getIconIds()` 网格预览（真实图标 + 名字）、搜索、回车选第一个、当前项高亮、「恢复默认图标」；选中回传原始 id |
| `src/core/config.ts` | 仓库地址、Release 附件清单等全局常量（settings / updater 共用） |
| `src/core/node.ts` | 唯一的 `getNodeRequire()` 与桌面端 Node 能力守卫 |
| `src/core/runtime-root.ts` | 运行时数据根目录与旧数据迁移：Windows 优先 `D:\.obplugin`（C 盘紧张），没有 D 盘退回 `~/.obplugin`；`migrateDirectoryOnce` 首次解析路径时把旧目录整体搬过去（跨盘 rename 失败自动退化成复制 + 删除，搬不动就继续用旧目录）。ACP 运行时与 AnyToMd 共用 |
| `src/core/errors.ts` | 唯一的 `errorMessage()`（异常文案提取），别再内联 `error instanceof Error ? …` |
| `src/core/time.ts` | 唯一的日期格式化：`formatDateTime` / `formatDate` / `formatMonth` / `formatCompactDate` / `formatStamp`（输出格式被文件名与测试断言依赖，改动前先看测试） |
| `src/core/vault-fs.ts` | 逐级建目录：`folderChain` / `parentFolderChain`（纯函数）+ `ensureVaultFolder` / `ensureParentFolder`（含 `adapter.mkdir` 补齐） |
| `src/core/settings/runtime-block.ts` | 「运行时管理」通用块（ACP 运行时与 AnyToMd 共用）：`runtimeSection`（分区标题 + 行列表 + 进度条）、`runtimeRow`（名称 / 说明 / 状态胶囊 / 可选单选 `radio` 或多选 `checkbox`（`x-model` 绑数组）/ 行内动作，`statusLiteral` 用于「即将支持」这类死文案）、`runtimeIconButton`、`runtimeMoreButton`（浮层里的「图标 + 文字」项）、`runtimeProgress` 与唯一的 `RUNTIME_ICONS`（`folder` / `test` / `trash` / `download` / `update` / `models` / `expand`）；只拼 DOM，不掺业务逻辑，新卡片要挂运行时就直接复用。行尾固定「打开所在位置 / 更新或下载 / 展开」，其余动作收进 `more`；`id` 必填（`more` 用它生成唯一 popover id，同一卡片内不能重复）。浮层走原生 Popover API（`popovertarget` + `popover`，点外部 / Esc 由浏览器收起）+ CSS anchor positioning 定位，**红线：不要给 `[popover]` 无条件写 `display`，否则会盖掉浏览器关闭态的 `display:none` 导致浮层常显**，只能用 `.obplugin-runtime-more-menu[popover]:popover-open` 打开 |
| `src/core/settings/setting-row.ts` | 设置行模板 `settingRow({title,tip,control,inline,note})` 与 `escapeAttr`：四张卡片的字段行统一从这里生成，`tip` 用数组即自动逐行并加 `1. / 2. / 3.` 序号（`tipText` 是全插件唯一的编号入口，功能卡片的 `help` 也复用它） |
| `src/core/settings/llm-fields.ts` | LLM 数值夹紧（主面板与高级弹窗共用，空串保持原值） |
| `src/features/style-settings/` | 「样式设置」功能（全自研）：`index.ts`（FeatureModule、命令、独立插件数据迁移、值落盘去抖）、`runtime.ts`（扫 styleSheets、去抖重解析、注册命令/视图）、`core/`（`parse`（YAML 用宿主 `parseYaml`，不打包 js-yaml）/ `validate` / `color` 自研颜色解析与 sRGB 插值（对齐 chroma-js 输出）/ `colors` / `fuzzy` 自研模糊搜索 / `indent` 自研缩进检测 / `manager` / `numbers` / `locale` / `scope` 作用范围分类 / `schemes` 用户配色快照纯逻辑 / `scheme-files` 方案文件存储 / `palettes` 主题内置配色 + 我的方案归一 / `keys` 当前主题可配置键清单文本）、`ui/`（`panel` 三大块（管理 / 界面 / 内容预览）+列数可调紧凑网格+搜索、`palette-block` 管理卡片（「配置列数」下拉与「管理配色方案」按钮分两行；tab 行右侧钥匙按钮进 Key 清单）、`palette-modal` 二级弹窗（固定尺寸、「我的方案 / 主题配色」双 tab、顶部冻结、图标按钮存为我的 / 应用 / 修改 / 删除；关闭时撤销 store 订阅）、`scheme-edit-modal` 方案 JSON 编辑弹窗（说明行右侧带一键粘贴图标，整段替换快照）、`keys-modal` 当前主题 Key 清单弹窗（整段复制给 AI 生成配色）、`scheme-json-modal` 从 AI 返回的 JSON 新建方案（设置行右侧一键粘贴，按当前主题键清单过滤失效 key 并提示忽略数量）、`controls` 全部控件（描述收 ⓘ 图标、色块懒加载、还原按钮与控件同一行、整体配色下拉注入方案）、`color-picker`（自研取色面板，挂 body）、`import-export`（导出带复制 / 下载图标、导入带一键粘贴）、`preview` + `core/preview-samples` 按内容分组标题（含主题自带序号）生成带编号用例的真实 Markdown 预览、`view`、`style-settings-modal`（单列配置，无最大化按钮）、`preview-modal`（独立预览弹窗）；弹窗用 flex 竖排、`.modal-content` 用 `flex:1 1 auto;min-height:0` 而非 `height:100%`）、`settings-card.ts`（卡片入口） |
| `src/features/vault-switch/` | 「仓库快速切换」功能（仅桌面端，隐藏/唤回窗口方案）：`index.ts`（FeatureModule；非桌面端/无 Electron 能力时只注册提示命令，不 patch；含「复制诊断信息」命令）、`bridge.ts`（拿 `window.electron` / `@electron/remote`，成对安装/恢复 `ipcRenderer.sendSync` 与 `window.close` 补丁）、`channel.ts`（BroadcastChannel 跨窗口消息 + `parseMessage` 形状校验）、`controller.ts`（拦截 `vault-open` → 调原生 → 通道/登记表/新窗口/唯一隐藏窗口多源定位 → 目标窗口自己 `show` → hide 当前；show 失败回滚、hide 后无可见窗口兜底、连带关闭）、`core.ts`（纯逻辑：路径归一化、根窗口判定、`VaultWindowRegistry`、`hiddenRootWindowIds`、`bringToFront`、几何动作生成，全部可单测）、`types.ts`（Electron 最小接口）、`picker-modal`（SuggestModal 仓库选择器）、`settings-card.ts`（运行状态 + 手动切换入口） |
| `src/features/file-ops/` | 「文件操作」功能（仅桌面端）：`index.ts`（FeatureModule；`getNodeRequire()` 拿不到就只留卡片、不挂监听；document 捕获阶段监听 `mousedown`（记点中的条目，见 selection.ts）、`keydown` 的 Ctrl+C/X/V 与 `paste`，**文件列表上下文** = 焦点在列表里或列表里有选中项 / 刚点过的条目，且焦点不在编辑器/输入框/弹窗、也没有选中文字；复制同时写**内部剪贴板**（`{paths, move, at}`，10 分钟内有效，系统剪贴板写失败也能在 Obsidian 内粘贴）与系统剪贴板；`pasteFiles` 带 300ms 去抖防止 keydown 与 paste 事件双触发；**不注册任何命令**——只用经典 Ctrl+C/X/V 与拖拽）、`paths.ts`（纯逻辑：文件名拆分、重名 `(1)(2)`、Vault 路径拼接、`FileNameW` 与 `CF_HDROP`（DROPFILES）解码、`file://` / `text/uri-list` 解析、路径包含判断，可单测）、`os-clipboard.ts`（读取走 Electron `clipboard`：把 FileNameW / CF_HDROP / public.file-url / text/uri-list 全部试一遍（不同 Electron 版本 availableFormats 口径不一致），纯文本兜底要 `existsSync` 校验；**写入 Windows 必须走 PowerShell `Set-Clipboard -LiteralPath`** —— Electron 的 `clipboard.writeBuffer` 写进去的是同名自定义格式而不是系统 CF_HDROP，而且**每调一次就清空一次剪贴板**（先写 CF_HDROP 再写 FileNameW 会把前者冲掉，资源管理器里 Ctrl+V 什么都出不来）；PowerShell 失败就**不碰剪贴板**（别拿坏格式把用户原剪贴板冲掉）。每次写入都会把退出码 / stderr / 剪贴板格式追加到 `%TEMP%\obplugin-clipboard.log`（800ms 后再记一次，用于判断是否被别的程序冲掉），排查「外面粘不出文件」先看这个日志、`selection.ts`（粘贴目标只有两级：`mousedown` 记下的最近点击 —— 点文件夹用它本身、点文件用其父目录、点根目录标题 / 列表空白 / 侧栏标题栏用 Vault 根；**从没点过就落根目录**。刻意**不读 DOM 的 `.is-active`、也不回退活动笔记目录**：`is-active` 会一直留在上一次点过的条目上，点根目录 / 空白都不清，正是「想粘根目录却进了某个文件夹」的原因；活动笔记目录对用户不可见，同样像乱粘）、`transfer.ts`（Vault 内复制/移动走 `vault.copy` / `fileManager.renameFile`（移动会更新双链），Vault 外读字节 `createBinary`，同名自动加序号；移动到 Vault 内后删除源文件）、`drag-out.ts`（**原生优先**：`dragstart` 里不带修饰键直接 return，把拖拽完整交给 Obsidian；只有 Ctrl / Cmd 拖才 `webContents.startDrag` 发起系统拖拽拖出窗口，此时必须同时 `preventDefault` + `stopPropagation` + `stopImmediatePropagation` —— 少按住事件的话 Obsidian 的 `dragManager` 会在 dragstart 记下被拖文件、却因为我们取消了浏览器拖拽而永远收不到 `dragend`，状态卡死（条目上留着 `is-being-dragged`、颜色变淡，拖拽结束后要主动摘掉），**下一次从系统拖文件进 Vault 会先把上一次的文件挪一次**（用户看到「移动的是老文件」）；两次原生拖拽间隔 < 400ms 跳过、`dragend` / `drop` 解锁。**禁止再改成「全部接管 + 按落点分派」**——实测会破坏 Obsidian 原生拖放：文件拖不进文件夹、拖进编辑器变禁止光标）、`settings-card.ts`（行为说明与修饰键约定） |
| `src/features/any-to-md/` | 「AnyToMd」（仅桌面端）：`index.ts`（FeatureModule，id `any-to-md`；**只注册 `file-menu`**，`TFile` 且**当前选中转换器**的扩展名受支持才加「AnyToMd：转换为 Markdown」，未装运行时提示并自动打开设置页；不注册命令 / 功能区图标）、`converters.ts`（转换器层：`id` / 名称 / 说明 / 扩展名 / 安装目录 / 平台→资产 / 下载地址 / 版本查询 + `run` / `test`；anydoc = 单文件 N-API 模块进程内 `require`，docling = `spawn` 解压出来的命令行程序 `docling-rs(.exe)`（`windowsHide`、120 秒超时 kill、非零退出码拼 stderr 尾部）；markitdown-rs 上游没有 Windows 包，暂不接入）、`platform.ts`（纯逻辑：平台 + 架构 → Release 资产名、兜底版本 `0.2.5`、21 种受支持扩展名、`名字 (1).md` 避让；**下载源顺序 jsDelivr → unpkg → GitHub**——同一份二进制也在 npm 平台包里，GitHub 直连在国内实测只有 30KB/s 级，jsDelivr 能到 1.4MB/s），可单测）、`runtime.ts`（按 id 分别下载到运行时根目录 `<root>/anydoc` 与 `<root>/docling`（Windows 为 `D:\.obplugin\...`，旧版 `<插件>/bin/<转换器>` 自动迁移；docling 每次装进新的版本目录，zip 走 fflate / tar.gz 走系统 tar，解压后递归找 `docling-rs`），复用 wiki 的分块下载器（带重定向 / 进度）；**文件名带版本号**（`anydoc.win32-x64-msvc-v0.2.5.node`）—— Windows 会锁住已加载的 `.node`，覆盖同名文件必然失败，升级只能换文件名；`version.txt` 两行记「版本号 + 实际文件名」，重装一律换带时间戳的新文件名（旧 .node 被 Windows 锁着，覆盖必 EBUSY），卸载删不掉被占用文件就只删标记；`latestAnyDocVersion`（查 GitHub Release 最新 tag）、`checkAnyDocUpdate`（marker 版本 vs 最新版本）与 `testAnyDoc`（`toMarkdownBytes` 试转一小段 CSV））、`convert.ts`（懒加载并缓存 `require` 的模块，按 mtime + size 判断是否被替换；`toMarkdown(绝对路径)` 后 `adapter.write` 写到同目录同名 `.md`，同一条 Notice 从「正在转换」更新到结果；扫描件报错带「本地无 OCR」）、`settings-card.ts`（照 ACP「运行时管理」块：两个转换器各一行 + 左侧单选（持久化 `anyToMd.converter`）+ 打开目录 / 检查更新 / 测试 / 移除 / 下载 + 两行共用进度条）与 `src/core/settings/state/any-to-md.ts`（Alpine 分片，进度 120ms 节流，含检查更新 / 自检） |
| `src/features/clean-images/` | 「清理附件」（复刻 oz-clear-unused-images）：`core.ts` 是纯逻辑（`extensionOf` / `isImagePath` / `isAttachmentPath`（除 `md` 外都算附件）/ `parseExcludedFolders`（逗号、分号、换行分隔，统一斜杠）/ `isExcluded`（不勾子目录只排除直接文件，路径比较不区分大小写）/ `collectReferencedPaths`（`metadataCache.resolvedLinks` 汇总被引用目标）/ `computeUnused`（差集）/ `normalizeDeleteOption` / `formatBytes`）；`index.ts` 注册两条命令 + 一个功能区图标（`trash-2`），扫描后一次算清再删，去向按设置走 `vault.trash(file, false)` / `vault.trash(file, true)` / `vault.delete(file)`，永久删除先走 `confirmAction`，删完 Notice 汇总（失败项另报）并按 `logsModal` 弹清单；`settings-card.ts` 是卡片（删除去向 / 排除目录 / 含子目录 / 删除后清单），Alpine 分片在 `core/settings/state/clean-images.ts`。**不要改成边扫边删**，也不要用正则扫全文找引用（resolvedLinks 已解析好双链、嵌入与 md 链接） |
| `src/features/export/index.ts` | 注册三条导出命令（DOCX / PDF / EPUB，ID 沿用历史值），**都进同一个导出弹窗**、只是默认选中对应格式（`openExportDialog(plugin, file, format)`）；导出流水线 `prepareExport` 定位置 → `renderAndWrite` 渲染写入，`exportWithNotices` 返回 `boolean`（true=真导出、弹窗关闭；false=用户取消或失败、弹窗保持打开）；合并与文件夹批量是可被弹窗调用的函数 |
| `src/features/export/settings-card.ts` | 「导出」设置卡片：只保留全局落盘选项（默认目录、同名文件处理）；PDF 排版参数收在导出弹窗里，不在这里重复 |
| `src/features/export/ui/pdf-export-modal.ts` | 导出弹窗：左侧「纸」是实时预览（正文渲染进 **Shadow DOM** —— 打印 CSS 是裸选择器，普通 div 会被 Obsidian 样式污染、也会反向污染面板），右侧按**导出格式（PDF / DOCX / EPUB）**动态重建参数区：PDF 有范围 / 纸张 / 页边距 / 打印背景 / 页眉页脚，DOCX 与 EPUB 只给打包行为说明；切格式时左侧预览同步换样式（`FORMAT_PREVIEW_CSS`：Word 衬线深蓝标题 / 阅读器流式无纸感 / PDF 打印排版）并改几何（EPUB 自适应 760px、DOCX 固定 A4+25.4mm、PDF 按设置毫米）；右侧集中放导出范围、纸张、页边距、打印背景、页眉页脚与中性的「导出 PDF」；参数改动即写回设置并立刻按毫米重画纸面，范围切到「合并」时异步收集链接笔记并预览各章；**重置是参数栏标题行右上角的图标按钮**（`RESET_ICON` 手写 SVG，`data-tip` 走 enhanceTooltips；不要挂 Obsidian 的 `.modal-header`——宿主 header 的创建时机与类名随版本变，挂过去会悄悄不出现）；底部导出按钮是强调色（`mod-cta`）、文字「导出」；预览渲染用 `setTimeout(…, 0)` 推迟到首帧之后，弹窗先出现再填内容；注意两栏容器必须是 `contentEl` 的子节点（直接给 contentEl 加类会被 `.modal-content{flex-direction:column}` 压成上下排列），且 `.modal-content` 要 `box-sizing:border-box` + `overflow:hidden`（否则 padding 撑出内容区，最右边会多出一条整高滚动条）；点「导出」后**只在真的导出成功时**才 `close()`（`onExport` 返回 Promise<boolean>），用户在系统「另存为」里取消时弹窗保持打开 |
| `src/features/export/ui/folder-picker-modal.ts` | 批量导出用的文件夹选择器（`FuzzySuggestModal`，根目录「全库」排最前） |
| `src/features/export/notes.ts` | **多笔记遍历层**（EPUB 与合并 PDF 共用）：`walkLinkedNotes` 从起始笔记沿 `[[笔记]]` / `![[]]` / `[文字](笔记.md)` 深度优先、按路径去重防环，逐篇回传 `{file, markdown}`；每篇怎么渲染由调用方决定 |
| `src/features/export/pdf/merge.ts` | 合并导出：`collectMergedChapters`（逐篇 `renderBlocks`，预览与导出共用收集逻辑）、`mergedSections` / `buildMergedHtml`（各章包成 `section.pdf-chapter`，只在原文不以 h1 开头时补章标题，避免标题重复又保证书签有这一章）、`buildMergedPdf`（→ `printHtmlDocument`）；章间分页靠 `PDF_CSS` 里的 `.pdf-chapter + .pdf-chapter` |
| `src/features/export/markdown/` | remark + gfm 解析；wiki 图片 `![[...]]` 转自定义节点 |
| `src/features/export/images/` | 图片链接解析（全库兜底按文件名索引，一次导出只扫一遍）、格式与尺寸识别（png/jpg/gif/bmp/webp/svg） |
| `src/features/export/render/` | **共享遍历层**：`types` 节点类型与小工具（HTML→文本、`%%注释%%` 剥离、`==高亮==` 切分，行内格式含 `highlight`）、`image` 图片解析、`walk` 块/行内遍历 + `Renderer` 接口、`html` PDF/EPUB 共用的 HTML 渲染器；任务列表 / 脚注 / 引用式链接 / 高亮分派集中在此，脚注定义文末统一渲染 |
| `src/features/export/docx/builder.ts` | DOCX 后端（实现 `Renderer` → 自定义文档模型；标题写 `outlineLevel` 供 Word 导航窗格；**不依赖 docx 库**，产物见 serialize.ts） |
| `src/features/export/docx/list.ts` | Word 真列表编号的纯数据定义：有序/无序各一套（0~8 级）；`listNumbering()` 把 `ListItemMarker` 映射成段落编号，`start≠1` 时内联单独定义 |
| `src/features/export/docx/numbering.ts` | `NumberingBuilder`：按「引用 + instance」分配 numId（相邻列表不续编号），最后生成 `numbering.xml` |
| `src/features/export/docx/serialize.ts` | 自研 OOXML 序列化 + fflate 打包：document / styles / numbering / 图片 / docProps；**元素顺序必须符合 ECMA-376**（pPr、rPr、tcPr 里子元素顺序错 Word 直接报「无法读取的内容」）；zip 用固定 mtime 保证产物可复现 |
| `src/features/export/pdf/metadata.ts` | PDF 文档属性：front matter（title / author / subject / keywords / tags）→ `/Info`，用**最小增量更新**（末尾追加对象 + 只含该对象的 xref + 带 `/Prev` 的 trailer，原字节不动）；压缩交叉引用流 / 加密 / 缺 `/Root` 等看不懂的结构一律原样返回（宁缺元数据也不交付打不开的 PDF） |
| `src/features/export/pdf/render.ts` | PDF 后端（实现 `Renderer` → 打印 HTML，图片转 data URI，回传 `missing` 列表；`@page` 由 `pdf/options` 的 `buildPageCss` 生成） |
| `src/features/export/pdf/options.ts` | PDF 排版参数纯逻辑（可单测）：`normalizePdfSettings`（纸张尺寸 / 页边距夹紧 / 打印背景 / 页眉页脚）、`resolvePdfSettings`（front matter `pdf-page-size` / `pdf-margin` / `pdf-header` / `pdf-footer` / `pdf-print-background` 逐篇覆盖）、`buildPageCss`、`toPrintMargins`（毫米→英寸）、`buildHeaderFooterTemplate`（`{title}` `{page}` `{total}` `{date}` → Chromium 认得的 span） |
| `src/features/export/pdf/export.ts` | 隐藏 BrowserWindow + `printToPDF`（`generateDocumentOutline`；纸张 / 页边距 / 页眉页脚由 `printOptions()` 显式下发，**不开 `preferCSSPageSize`**，否则 margins 被忽略会让页眉页脚没位置）；`loadFile` 超时 / `did-fail-load` 保护，临时目录纳入 `finally` 清理 |
| `src/features/export/epub/render.ts` | EPUB 章节后端（实现 `Renderer` → XHTML；图片引用 `OEBPS/images` 相对路径，`EPUB_IMAGE_FORMATS` 声明支持格式） |
| `src/features/export/epub/links.ts` | 提取 `[[笔记]]` / `![[笔记]]` / `[文字](笔记.md)` 链接；`removeNoteEmbeds()` 剔除笔记嵌入节点 |
| `src/features/export/epub/package.ts` | EPUB 3 打包：mimetype / container.xml / content.opf / nav.xhtml / toc.ncx / style.css（fflate，纯函数） |
| `src/features/export/epub/build.ts` | EPUB 导出流水线：用共享的 `notes.ts` 递归收集子笔记（去重防环）→ 逐章渲染 → 打包 |
| `src/core/save.ts` | 保存拆两步：`prepareSaveExport` 先定位置（会弹系统另存为；返回 `SavePlan` 或 null=取消），`writeSavePlan` 再写字节（Vault 相对 / 本地绝对；目录逐级创建、同名覆盖或加序号、本地异步写入）。**顺序是先弹对话框再渲染** —— 否则大笔记渲染几秒，用户会以为点了没反应；本地写盘要 `existsSync` 判断后再 mkdir（对盘符根目录 `E:\` 调 mkdir 会 EPERM，被误读成"没权限"） |
| `src/features/wiki/index.ts` | 注册对话视图、`open-llm-chat` / 「回滚最近一次 Wiki 指令」（id 仍为 `rollback-last-ingest`）命令与功能区图标；回滚时额外用 `restoreArchivedNotes()` 把 `moved` 里的素材从 legacy 搬回 raw |
| `src/features/wiki/settings-card.ts` | 「Wiki 维护」主设置卡片（服务商 + API Key + 全局设置（含 Wiki 根目录/标签/斜杠命令入口）+ ACP 运行时）；运行时列表由 `RUNTIMES` 数据生成，命令统一 `installRuntime(id)` / `testRuntime(id)` / `uninstallRuntime(id)` / `openRuntimeFolder(id)`，新增运行时只改数据 |
| `src/features/wiki/ui/advanced-settings-modal.ts` | 高级设置二级弹窗（协议/地址/模型/采样/系统提示词） |
| `src/features/wiki/ui/slash-command-modal.ts` | 全局设置里的斜杠命令二级弹窗：排序复用 `SortableList`（不再自带 dragover/FLIP；手柄选择器是 `".obplugin-slash-drag, .obplugin-slash-pref-row"`，**整行都能起拖**——只有 18px 的握把在弹窗里常收不到后续 pointer 事件，用户反馈「拖不动」；眼睛按钮用 `ignoreSelector` 排除），行上 `cursor:grab`，右侧眼睛切换显示/隐藏、全部显示/恢复默认；`onClose()` 里 `destroy()`；**只固定外框**（`.obplugin-slash-modal` 设 width/height，列表不要改成 `flex:1` 撑满滚动），**关闭即保存**（`onClose` → `persist()` 静默写入 `llm.slashCommands`，无取消/保存按钮，不在 `save()` 里再 `close()` 以免递归） |
| `src/features/wiki/runtime/agent.ts` | ACP 运行时纯逻辑：运行时目录、平台资源、镜像地址、Node/dsh 配置、环境变量构建 |
| `src/features/wiki/runtime/download.ts` | 分块下载器：重定向、镜像回退、进度回调、取消 |
| `src/features/wiki/runtime/` | 运行时管理：`node` Node 抽象 / 路径助手 / 解压校验，`detect` 三来源状态检测（官方 dsh.cmd → 系统 PATH → 自装）与 `checkRuntimeUpdate`（已装版本 vs 插件期望版本，返回 `{current, latest, hasUpdate, reason?}`），`install` 下载与镜像回退 / npm 安装 / 卸载，`launch` 启动参数与握手测试；`runtime.ts` 只 re-export 保持旧 import 路径 |
| `src/features/wiki/llm/cli/stream.ts` | CLI stream-json 解析（JSONL 拆行、Claude/Codex 文本提取），供后续非 ACP 运行时 |
| `src/features/wiki/llm/presets.ts` | 服务商预设（默认 DeepSeek `deepseek-flash`）与旧配置推断 |
| `src/features/wiki/llm/health.ts` | 设置面板「保存并测试」的最小连接测试 |
| `src/features/wiki/llm/complete.ts` | 一次性取文本 `completeText(llm, prompt, {system,temperature,maxTokens,timeoutMs})`：把流式事件收成整串（`{ok,text,message}`，不抛错），供打分 / 改写这类「只要结果、不上屏」的内部任务使用；复用 `resolveApiBackend` + `providers/`，不新造 HTTP 层 |
| `src/features/wiki/llm/types.ts` | LLM 共享类型、各协议默认地址/模型、流式事件定义 |
| `src/features/wiki/llm/sse.ts` | 增量 SSE 解析（跨 chunk、CRLF、多行 data、flush） |
| `src/features/wiki/llm/http.ts` | baseUrl 拼接（兼容 `/v1`）、错误信息提取 |
| `src/features/wiki/llm/providers/` | `openai.ts`（/v1/chat/completions）与 `anthropic.ts`（/v1/messages）流式实现；`provider.ts` 是工厂 |
| `src/features/wiki/llm/context.ts` | token 估算与上下文预算裁剪（系统消息保留、最新消息必留、首条 user） |
| `src/features/wiki/llm/stats.ts` | 对话状态条纯计算：吞吐（tok/s）、缓存命中率、上下文占用比例 |
| `src/features/wiki/llm/backend.ts` | 会话级后端 id（`api:<preset>` / `acp:<runtimeId>`）解析、标签、直连可用性与请求参数解析（纯逻辑） |
| `src/features/wiki/llm/sessions.ts` | 会话增删改、分支、后端记忆、快照序列化（纯内存，持久化由视图负责） |
| `src/features/wiki/llm/diff.ts` | 行级 LCS diff（unified hunk、diffStat、文本格式化），权限弹窗与审计共用 |
| `src/features/wiki/llm/audit.ts` | 审计事件 JSONL 序列化（writer 注入） |
| `src/features/wiki/llm/acp/types.ts` | ACP 协议类型、JSON-RPC 错误码、终端/权限/宿主接口 |
| `src/features/wiki/llm/acp/launch.ts` | 启动配置解析（引号参数拆分、KEY=VALUE 环境变量） |
| `src/features/wiki/llm/acp/transport.ts` | JSON-RPC 2.0 over NDJSON、超时/关闭、`createSpawnChannel`（桌面端子进程） |
| `src/features/wiki/llm/acp/client.ts` | ACP 客户端：initialize、session/new、流式 prompt、cancel、代理 → 客户端请求分发 |
| `src/features/wiki/ui/acp-controller.ts` | ACP 与 Obsidian 接线：写文件（直接执行 + 审计）、权限弹窗、ingest 写入前缀标注、终端宿主（直接执行 + 审计）、todo 同步、`beginTextOnly()` / `endTextOnly()`（一次性取文本任务禁止代理动文件与终端） |
| `src/features/wiki/ui/acp-terminal.ts` | 桌面端终端宿主（child_process），执行前走授权回调 |
| `src/features/wiki/ui/vault-git.ts` | Wiki 指令 Git 快照存储：检测仓库、按路径提交、`git diff` / `git show` 取历史改动与改前改后内容、`git checkout` 回滚并删除新建页面、`last-ingest.json` / `ingest-history.json` 读写（仅桌面端；记录结构保留 ingest 字段以兼容旧数据） |
| `src/features/wiki/logic/paths.ts` | Wiki 路径规整、归属校验、`wiki/` 前缀处理、slug、legacy 按月归档路径、Wiki 指令快照路径、回滚搬回 raw 的挑选（`selectMovesBack`） |
| `src/features/wiki/logic/scaffold.ts` | `/init`：固定创建 raw/wiki/drafts/legacy 四个目录 + index.md + log.md（幂等） |
| `src/features/wiki/logic/indexgen.ts` | 由页面列表生成分组索引（按目录，支持 baseDir） |
| `src/features/wiki/logic/log.ts` | 操作日志格式化与追加 |
| `src/features/wiki/logic/ingest.ts` | 解析 AI JSON（含 `action: create/update/append`）、页面路径校验（越界/重复拒绝）、标签规范化；长文分段（`splitIngestContent`）与同路径合并（`mergeIngestPages`）；解析失败附带原文片段与截断提示；`buildAgentIngestPrompt`（ACP 直写提示词）与 `diffPageSnapshots`（前后快照对比） |
| `src/features/wiki/logic/archive.ts` | 会话归档：总结提示词、归档文件名、归档笔记正文、对话记录整理 |
| `src/features/wiki/logic/explore.ts` | `/explore` 纯逻辑：选题提示词（随机时从已有 Wiki 页面延伸并避重 drafts 标题，`formatWikiTopics` 去重/截断候选清单）、正文/问答解析（每轮 ≤3 题）、复盘段落渲染与幂等写回（锚点 `<!-- obplugin:explore-review -->`）、会话元数据校验与克隆 |
| `src/features/wiki/logic/lint.ts` | 断链 / 缺标题 / 重复标题 / 空页面 / 标签非法与重复 / frontmatter 属性链接检查与报告 |
| `src/features/wiki/logic/lint-agent.ts` | `/lint` 全局体检：阶段一计划提示词（全量目录 + 问题页优先的正文节选，每页 700 字 / 合计 2.4 万字 / 索引 8000 字，`MAX_OUTLINE_*`）与阶段二改写提示词（本批全文，每页 1.2 万字，省略索引、只带本批问题）、`planRewriteBatches()` 预算分批、JSON 解析（outline 的 rewrite/delete、plan 的 pages/delete）、路径与删除目标校验（纯函数） |
| `src/features/wiki/logic/query.ts` | 按查询词与标签打分、字符预算内拼上下文 |
| `src/features/wiki/commands/` | 斜杠命令**一文件一命令**：`ingest.ts` / `explore.ts` / `query.ts` / `lint.ts` / `init.ts` 各自持有提示词、执行流程与结果渲染，`index.ts` 的 `COMMAND_RUNNERS` 负责分派；`task.ts` 是任务骨架 `runWikiTask()`（并发守卫 / `beginTask`+`endTask` / 进度消息 / 取消与失败文案 / `beginSnapshot`+`finishWikiSnapshot` / 收尾重绘保存），`ingest` `explore` `lint` 都走它，命令只写业务流程；命令通过 `host: LlmChatView` 使用 store/wiki/渲染/状态行/保存等宿主能力，view 只做会话准备与调用。新增命令：在 `commands/` 加文件 → `index.ts` 注册 runner → `logic/slash.ts` 补元数据，不要再往 view 里堆 `if (command.name === ...)` |
| `src/features/wiki/logic/slash.ts` | `/ingest` `/explore` `/query` `/lint` `/init` 解析与提示（默认顺序即此序，旧默认顺序会自动迁移、用户自定义排序不动；`/ingest` 不带参数 = 批量 raw，`/explore` 不带参数 = 随机选题，`/init` 排在最后）；`SLASH_COMMANDS` 是元数据基准，`visibleSlashCommands` / `normalizeSlashCommandPrefs` / `slashCommandSummary` 负责按用户偏好过滤排序，`prefsFromRows` 把弹窗行（顺序+显隐）组装成偏好供关闭即保存复用 |
| `src/features/wiki/logic/tags.ts` | 标签规范化、frontmatter tags 解析/写入/重命名/删除、frontmatter 属性链接识别与按属性名删除（`findFrontmatterLinks` / `removeFrontmatterKeys` / `stripAuthorLinks`）、tags.md 索引（纯函数） |
| `src/features/wiki/logic/todo.ts` | ACP plan → `todo.md`，保留手动段落 |
| `src/features/wiki/ui/wiki-service.ts` | Wiki 的 Vault adapter 实现：目录、页面列表（frontmatter + 正文 + 标签）、页面快照、raw 素材列表、写页面、移到 legacy、索引与 tags.md、标签批量改写、日志、待办；`lint(pages?)` 一次读盘返回 issues + pages，`cleanAuthorLinks(pages?)` 扫 wiki/raw/legacy 清掉作者属性链接并返回清理后的页面 |
| `src/features/wiki/ui/llm-chat-view.ts` | 右侧栏对话视图：流式输出与会话编排（`send` / 重新生成 / 停止 / 归档 / 会话增删改与落盘 / 斜杠命令分派 / 前后快照）、后端下拉、@笔记上下文；消息区渲染转交 `ui/chat-render.ts`，只保留 `renderMessages()` 等转发方法；`/explore` 消息的右键菜单由 `commands/explore.ts` 提供；`ChatMessage.explore` 随会话落盘、ingest/lint/init 通用前后快照与确定性清理 author 属性链接 |
| `src/features/wiki/ui/chat-render.ts` | 消息区渲染器 `ChatRenderer`：增量重绘（`patchMessages` 只重建状态变化的行，新增行插在状态行之前；会话切换 / 消息变少 / DOM 失效才全量）、执行中状态行（合帧 + 秒数）、流式节点抓取与 ~20fps 合帧写入、滚动跟随（`pinnedToBottom`）、ingest「查看改动」按钮；数据与动作全部经 `ChatRenderHost` 惰性取（`app()` / `store()` / `isStreaming()` / `onCopy()` …），比较规则仍在 `ui/message-row.ts` |
| `src/features/wiki/ui/chat-utils.ts` | 对话视图抽出的纯函数（噪声过滤、diff 统计、会话快照、改动标记、消息时间标签 `formatMessageTime`、取消哨兵 `TaskCancelledError` / `isTaskCancelled`），不依赖 obsidian，可单测 |
| `src/features/wiki/ui/message-row.ts` | 消息行增量渲染的纯逻辑 `messageRowState()` / `sameRowState()`：决定重绘时哪一行要重建（内容、探索徽标、用户消息的下一条助手消息、生成状态与快照历史），不依赖 obsidian，可单测 |
| `src/features/wiki/ui/modals.ts` | 文本输入 / 二次确认 / 笔记选择 / 危险操作确认（`ApprovalModal`）/ 差异查看（`DiffModal`：逐行红绿高亮）/ `QuestionsModal`（ask 提问与 grill me 作答的多行输入）弹窗 |
| `src/core/settings/config.ts` | 设置结构、默认值、`schemaVersion`、迁移与深合并 |
| `src/core/settings/template.ts` | 面板模板壳：hero + 拼接各 feature 的 `settingsCard()` |
| `src/core/settings/update.ts` | 版本检查网络层（4 源并发、8s 超时、取最大值、版本比较含预发布） |
| `src/core/settings/tab.ts` | `ObPluginSettingTab` 面板壳（模板、浮层关闭、齿轮提示），状态见 `settings/state/` |
| `src/core/settings/index.ts` | re-export 设置模块，统一对外入口 |
| `src/core/updater.ts` | 下载 + 校验 + 原子写入/回滚（回滚失败会在错误里提示可能处于混合状态）+ 插件级热重载 |
| `scripts/release.mjs` | 发版全流程（双远端预检、分步进度、失败续跑提示、CDN purge） |
| `scripts/deploy.mjs` | 本地部署到 Vault |
| `tests/` | vitest 单元测试：设置迁移、版本检查、图片元信息/解析、共享遍历层（含高亮/注释/HTML）、DOCX 列表编号与行内格式（解包产物断言）、EPUB 章节渲染/目录嵌套/链接递归与 zip 结构、LLM（SSE / 上下文 / 会话 / 协议）、ACP（启动参数、JSON-RPC 传输、客户端流式与反向请求）、diff、Wiki（路径/初始化/ingest/lint/索引/检索/日志/待办/斜杠命令/标签与 frontmatter/explore 短篇与问答复盘）、保存路径工具、纯函数（LLM 数值夹紧/对话工具/直连 ingest 提示词）、Zip Slip 条目校验；`tests/mocks/obsidian.ts` 是运行时替身，`tests/pack-docx.ts` 负责解包 DOCX 产物 |
| `vitest.config.ts` | 测试配置（`obsidian` alias 指向替身，Node 环境） |
| `.github/workflows/ci.yml` | CI：`npm ci` → `npm run build` → `npm test` |

## 5. 验证方式

- `npm test` 覆盖纯逻辑：core 小工具（异常文案 / 时间格式 / 目录链 / 设置行模板）、设置迁移（含服务商预设推断、功能停用列表与 `isFeatureEnabled`）、版本比较与多源取最大、`versionUpdateState` 的三种检查更新结论、图片头部解析、共享遍历层（列表/表格/脚注/缺失图片/高亮/注释/HTML）、DOCX 列表编号与行内格式（用 `fflate` 解包产物断言 `numbering.xml`、`numPr`、`w:highlight`）、EPUB（章节 XHTML、目录嵌套、链接递归去重、mimetype 顺序与不压缩、opf/nav/ncx 结构）、LLM（SSE 增量解析、上下文裁剪、会话快照与分支、两种协议的请求体/流式事件/usage 与 HTTP 错误、状态条统计）、ACP（启动参数、JSON-RPC 请求/通知/超时/关闭、客户端流式与 fs/权限反向请求）、行级 diff、Wiki（路径安全、初始化幂等、ingest JSON 校验、Wiki 指令快照对比与 ACP 直写提示词、快照路径、lint（含 frontmatter 属性链接）、索引分组、检索预算、日志、待办、斜杠命令与显示偏好规整/过滤/排序、会话归档、标签规范化与 frontmatter 读写、explore 选题/解析/问答上限/复盘幂等写回与会话元数据往返、样式设置校验层（缺字段补默认、slider 范围纠正、class-select allowEmpty、未知类型宽容保留）、整体配色方案（「整体配色」下拉识别、快照全等回显、方案选项前缀往返、坏数据 / 重复 id 过滤、方案文件存储（list / write / remove / 一次性迁移、坏文件与非法 id 跳过、id 以文件名为准）；渲染与变量下发靠实机验收））、AnyToMd（打分回复容错解析与 1024 token 重试、硬性缺陷封顶提示词、开头+结尾取样、分段切分/单行硬切、```markdown 剥围栏、本地结构校验（拍平代码/页码/复制按钮/纯文本标题/硬换行、奇数围栏不误报）、**流水线本地校验优先**（脏稿不打分直接修、干净稿才复核、问题数最少者胜、修复前先交出原文）、勾选列表迁移与规整）、保存路径工具、LLM 数值夹紧、对话纯函数与直连 ingest 提示词、压缩包路径校验；渲染视觉与 Electron 打印仍需实机验证- 改完必须 `npm run build` + `npm test` 通过，再在 Obsidian 里实际导出 DOCX / PDF / EPUB 验证（重点：WebP/SVG、任务列表、脚注、表格、多级目录自动创建、EPUB 在阅读器中的目录跳转）；AnyToMd 必须实机验证：设置里分别下载两个运行时（anydoc 约 8MB / docling.rs 约 25MB）→ 两个转换器的勾选框可同时勾上（取消到只剩一个也正常）→ 右键 docx / xlsx / pdf 各转一次（docling 还能转 html / csv；勾选的转换器里只要有一个支持该格式，菜单就出现）→ 同名文件加 (1) → 扫描版 PDF 提示「本地无 OCR」，装完可在离线状态复用；AI 打分路径要分别验证「开 / 关」两种情况：关掉时只跑第一个成功的转换器、Notice 里不出现打分步骤，配好 API Key 打开后 Notice 依次显示「正在用 xxx 转换… → 正在让 AI 打分… → 得分 N/10」、达标即写盘（提示里带转换器名）、不达标时换下一个转换器、全不达标写盘且提示带「AI 修复」、没配 Key 时提示「AI 打分不可用」并直接用转换结果；**长文修复必须分段验证**：拿一份上万字的网页打印版 PDF（代码被拍平、每行一段、带「1 / 14」页码），确认打分落在 4~6 分、进度条出现「AI 正在修复 i/N 段」、写出来的 md 有 # 分级标题、段落已合并、代码在 ``` 围栏里且没有「复制代码」残留，并且全文（不只前 6000 字）都被修过；单段失败时该段保留原样、其余段照修；**本地校验重试必须验证**：模型第一次漏了代码围栏 / 还留着页码时，进度条出现「第 i/N 段有 K 处没修干净，正在重试…」，第二次结果比第一次问题少才采用；两次都没修干净时，写盘后弹出「AI 修复后仍有 N 处结构问题：…」而不是静默交付；**打分失败也要能修**：把 API 停掉或让打分返回乱码，结构不合格的稿子仍应进入 AI 修复（不能只弹一句「打分结果无法解析」就直接落盘原稿）；**原文先落盘要验证**：转换中先出现「原文已落盘 · docling.rs」，修好后同一份文件被原地更新而不是另存 `(1)`；AI 全部失败时该文件仍是原文，并提示 `%TEMP%\obplugin-anytomd.log` 路径；**兜底排版要验证**：关掉 AI 或让模型全部失败，那份 PDF 稿也应出现 `## 一、…` 分级标题和 ``` 代码围栏（由 `formatLocally` 保证），而不是原样逐行堆叠；**同一份 PDF 连转两次**，磁盘上只应有一份 md（带 `<!-- anytomd` 头标记的会被原地覆盖），不会越堆越多 `(1)(2)`；**进度必须看得见**：右上角常驻 Notice 每秒走动（`AnyToMd · ... · 12s`），不要放底部状态栏；**PDF 顺序错乱要先归因**：docling 未装 `layout_heron.onnx` 时 PDF 只读文字层，表格/代码顺序会被打散（转 PDF 时应先弹提示让用户下载模型），别把这类顺序问题当成排版规则没写好；**docling 走 `--strict --compact-tables`**（前者输出更干净、后者避免表格被空格撑爆），装了模型后单次超时放宽到 300s；ONNX 偶尔会因内存被掐死（`bad allocation` / 退出码 3221226505 / 0xC0000409）：先原样重试一次，仍崩就按 4 页一批 `--pages A-B` 兜底、单批还崩则逐页拼回（顺序天然正确），这条路径不要删，用户机器内存比开发机紧张
- **改 DOCX 序列化（`docx/serialize.ts`）必须用 Word 实开一次产物**（临时脚本 `buildDocument` 写出 .docx → Word 打开看段落/表格/图片/编号）。单测只断言字符串存在，判别不了 ECMA-376 的元素顺序错误 —— 顺序错了 Word 会直接弹「无法读取的内容」
- 导出弹窗（三条命令共用）需实机验证：命令面板「导出当前笔记为 PDF / DOCX / EPUB」三条都能打开**同一个**弹窗，只是「导出格式」预设不同；弹窗**立刻**出现（先显示「正在生成预览…」再填内容），最右侧只有参数列自己的滚动条（不应再多出一条整高的）；左侧按当前纸张/页边距显示一张带阴影的「纸」（标题/列表/表格/代码块/高亮样式与导出结果一致，图片正常显示，缺图时侧栏出现「N 张图片未能嵌入」）；右侧第一项是「导出格式」，**刚打开时任何控件都不该顶着一圈蓝色焦点框**（弹窗会自动聚焦第一个控件，`onOpen` 里延时 `blur()` 掉）；切到 DOCX / EPUB 时下方 PDF 参数整块消失、换成对应说明，左侧预览换成对应观感（DOCX 衬线深蓝标题、EPUB 去白底去投影的流式排版），状态行显示「DOCX 近似预览」，切回 PDF 参数与纸张尺寸原样回来；右侧是独立一列参数、可滚动，标题行「排版参数」右侧的重置图标按钮**不能一打开就带着焦点框**（`tabindex=-1` + 延时 blur），悬浮有提示、点击把纸张/页边距/背景/页眉页脚一起还原；底部只有一个强调色的「导出」（**按 Enter 等价于点它**：监听挂在 **document** 而不是 modalEl —— 打开时已 blur 掉控件，按键目标是 body，事件不经过弹窗；下拉展开时不抢 Enter、`isTopmost()` 防止盖在别的弹窗上时误触发、`exporting` 防连按；`onClose` 里摘监听）；标题是 `导出 - E:\ · 同名覆盖`（未配目录则 `导出 - 每次询问保存位置 · 同名覆盖`，来自 `options.target`，长路径由 `.modal-title` 省略号截断）；在右侧换纸张（A4/A5/A3/Letter/Legal）与页边距，纸的宽度与留白立刻变化且参数立即落盘（重开弹窗沿用）；点「导出 PDF」时系统「另存为」对话框**先出现**（渲染放到对话框之后，大笔记也不该让人干等），选好路径后才有「正在导出 PDF…」进度，导出成功后弹窗才关闭；在「另存为」里点取消时弹窗**保持打开**、参数与预览都还在（可以先改纸张再导）；导出目录填成盘符根目录（如 `E:\`）时能正常写出（不能因为对根目录 mkdir 报 EPERM 就说没权限）；`打印背景` 关掉后代码块底色消失，页脚默认 `{page} / {total}` 打印出「1 / 3」这类页码，页眉 `{title} · {date}` 打印出标题与日期，两项清空后不出现空白页边条，页边距改成 0 时页眉页脚不压住正文（若压住说明 margins 未生效，检查 `printOptions` 是否又被加了 `preferCSSPageSize`），「恢复默认」把五项一起还原；范围「当前笔记」点导出直接落盘；范围「当前笔记 + 链接子笔记」时左侧先把「正在收集链接到的笔记…」换成各章预览，导出得到 A→B→C 顺序的合集 PDF、每章从新页开始、书签三层都在、链接环不重复收录（原文以 h1 开头时不重复插入章标题）；范围「文件夹内全部笔记」点导出弹文件夹选择器，Notice 逐步显示「正在批量导出 i/N：笔记名」，结束后汇总成功 / 失败（未配默认导出目录时应先提示去设置）；在笔记 front matter 写 `pdf-page-size: A5`、`pdf-margin: 10mm`、`author` / `subject` / `keywords`（或 `tags`）后导出，页面尺寸被单篇覆盖、PDF 阅读器的「文档属性」能看到作者 / 主题 / 关键词，正文与书签不受影响（注入失败时只少属性，文件必须仍能打开）；弹窗打开期间设置面板样式互不影响（Shadow DOM 隔离），关闭后无残留
- 表格增强需实机验证（改 `view.ts` / `source.ts` / `dom.ts` / `live-preview.ts` 后必做）：**完全重启 Obsidian**（插件只在启用时读一次 `main.js`）后打开一篇含 GFM 表格的笔记，**实时预览下光标不在表格内时列宽 / 颜色 / 对齐 / 斑马纹都要生效**（光标点进表格后换回 Markdown 源码、增强消失属预期，编辑与增删行列必须完全正常），滚动或改别处的字后样式不丢，多个表格（尤其表头相同）不能互相串配置；切到阅读视图：表头右缘拖动可改列宽、双击恢复自动；右键单元格可设底色 / 文字色 / 水平垂直对齐，再点同一颜色取消；表格右上角工具条的斑/线/紧/吸/冻/× 都能立即生效；源码里只在表格下方多出一行 `%% obplugin-table: {...} %%`（编辑模式与阅读视图都看不到，切到源码模式才可见）；连续快速点两次工具条、拖完宽度立刻改色，最终注释应包含两次修改（串行队列 + 队首重读）；在分屏 / 悬浮预览里渲染另一篇笔记时不能把配置写到当前 activeFile；CRLF 笔记（Windows 常见）保存后文件不能出现 `\r\r\n`；改完表格正文后再点增强应提示拒绝写入而不是覆盖；命令「清除当前笔记的表格增强」只删注释行、表格内容保留；设置卡片六个开关即时生效，关闭总开关后已增强表格恢复原生外观；PDF 导出（含导出弹窗预览、合并 PDF、文件夹批量）与 EPUB 导出应带上列宽 / 颜色 / 对齐 / 斑马纹 / 三线表 / 紧凑，PDF 长表格跨页时表头每页重复，EPUB 不支持的粘性 / 冻结退化为普通表格；DOCX 不套用这些样式属预期；移动端只显示已有样式、不出现拖动手柄与工具条
- LLM 面板需实机验证：主设置卡片选 DeepSeek、粘贴 Key、点「保存并测试」能连通；高级设置弹窗改参数后主卡片同步；填写 Key / Base URL 后能流式输出（滚动到旧消息时不再被强制拉回底部，滚回底部后恢复跟随）、停止按钮生效、重新生成/复制/插入可用、`@[[笔记]]` 能带入内容、会话在重开面板后仍在；状态条在直连下能显示 tok/s、缓存命中率与上下文百分比，ACP 下中间项显示「耗时 Ns」；点归档图标能生成 `<wikiRoot>/raw/会话总结-*.md`、删除旧会话并新建带归档附件的会话，总结失败时旧会话保留；`/ingest` 结果里的 `[[Wiki 页面]]` 可点击并在主窗口打开；`/explore` 生成短篇后自动在主窗口打开 drafts 文件（文件名只有日期，如 `20261209-潮汐.md`），生成过程中状态行显示「已收到 N 字」且秒数不归零，**对话里只显示一行短篇链接 + 右键提示、不显示全文**（旧会话重开后也自动压缩）、后续追问从文件读正文、不带参数时选题落在已有 Wiki 页面范围内（Wiki 全空时才自由随机）、消息显示「问答 N 轮」徽标，右键 ask 输入疑问能得到逐题解答，右键 grill me 得到 ≤3 道题并作答后有点评，右键写回短篇后复盘段落出现在文件末尾且重复写回不会重复，重开面板后右键菜单仍可用；设置卡片「全局设置 → 斜杠命令 → 管理」能打开二级弹窗，拖拽左侧手柄时目标行提前让位并平滑过渡、点右侧眼睛隐藏后保存，主卡片摘要随之更新，对话输入 `/` 的补全菜单按新顺序显示且隐藏项不出现，手动输入被隐藏的命令仍可执行
- ACP 需桌面端实机验证：运行时列表能分别安装 Claude Code（约 239MB，带百分比进度）与 DeepSeek Harness（便携 Node + npm）；「测试」能完成握手（dsh 会发最小真实请求）；启用后对话能流式输出，发送后立刻出现「正在启动 ACP 代理（Ns）」状态行并随工具调用更新；`fs/write_text_file` 与终端命令直接执行、不再弹窗；`llm-audit.jsonl` 有写入与命令记录；plan 更新写入 `<wikiRoot>/todo.md`；代理异常时错误里能看到 stderr 尾部；ACP 后端下 `/explore`、`/lint`、归档这类一次性取文本任务不出现工具调用、不弹权限弹窗、代理不会自己写文件（纯文本任务），状态行只随字数增长
- 消息区增量重绘需实机验证：在几十轮的会话里发送新消息、停止生成、删除/分支会话、执行 `/ingest`，消息区不应整体闪烁或跳回顶部，已渲染的 Markdown 不重排；流式输出期间状态行始终在最底部，结束后用户消息右上角出现复制 / 插入 / 重新生成；ingest 结果的「查看改动」按钮仍然出现且能打开 diff
- Wiki 需实机验证：`/init` 创建 raw/wiki/drafts/legacy 与索引、把素材放进 raw 后 `/ingest` 能批量写入页面并更新 index/log/tags.md、长笔记在状态行显示「整理片段 i/N」且不再因输出截断失败、已有页面会被 `update/append` 而不是重复创建、成功后源文件移到 `legacy/YYYY-MM/`、失败保留在 raw 且对话里能看到原文片段与失败原因、`/query` 能引用 Wiki 内容、`/lint` 先输出本地断链/空页/标签/属性链接问题，再由 AI 从整体结构出发更新页面，author 属性里的 `[[wiki 链接]]` 被自动删除、关系图谱不再出现孤立作者节点；AI 计划删除页面时会弹出清单二次确认，确认后页面被删除并重建索引；指令执行中点停止按钮能立即中断（状态行显示「正在取消…」，结果记为「已停止」并保留快照可回滚）；回滚一次带归档的 ingest 后，页面恢复且素材从 legacy 搬回 raw；关闭自动打标签后 `/ingest` 不再写 tags；改 `wikiRoot`（留空 = Vault 根目录）后路径跟着变化
- ACP 直写 ingest 需实机验证：切到 ACP 后端后 `/ingest` 不再把笔记正文塞进提示词，状态行能看到代理读取 / 写入工具；写文件与终端命令都直接执行、不再弹窗（审计里 ingest 期间的写入标注「ingest 自动允许」）；完成后按实际文件变化列出页面，未写入任何页面时报错且源笔记留在 raw；Vault 是 Git 仓库时 ingest / lint / init 执行前后各生成一次快照，命令「回滚最近一次 Wiki 指令」能恢复页面并删除新建页面（不做 hard reset），非 Git 仓库时指令正常执行但无快照记录
- 样式设置需实机验证：设置卡片「管理样式设置」与命令面板「打开样式设置」都能打开弹窗，「在侧边栏打开样式设置」能常驻侧栏且与弹窗同步；启用带 `@settings` 的主题 / CSS 片段后能列出分组与控件，搜索与标题折叠生效；改颜色（含 8 种格式 / alt-format / 双主题 / color-gradient）、文本、数字与滑块后主窗口立即变化、**拖动滑块期间 Obsidian 不卡顿**，重启后仍保留；`addCommand: true` 的 class-toggle 在命令面板可切换；导入 JSON / 导出 JSON 可用，导出弹窗输入框可编辑、右上角两个图标「复制 / 下载」操作的是输入框当前内容（改过的 JSON 也要能被复制 / 下载），「导出 · 分类」只在弹窗标题栏出现一次、正文不重复；「管理样式设置」打开的弹窗为单列配置（无最大化按钮）、点开时窗口立刻出现、列表随后一帧填满（不应有几百毫秒空白或整体卡顿）、颜色色块首次点击才弹出取色器（面板出现在色块下方、完整可见、即时显形，不会被弹窗裁掉；拖动饱和度 / 色相 / 透明度跟手，hex 可输入，点「确定」落盘；透明 / 非法默认色的色块也能点开）（「界面 / 内容预览」两大块默认展开、两列紧凑参数网格、双主题色明暗左右并排、描述为 ⓘ 悬浮提示（悬停立刻出、多行、不残留；下拉框右侧的 ↺ 与下拉框同一行）、搜索时平铺结果且输入框不失焦）；首页第一块「管理」显示「配置列数」下拉（默认 1 列，选 2/3/4 后下方所有配置项跟着变且重启后保持）与「管理配色方案」按钮，点开二级弹窗后分「我的方案 / 主题配色」两个 tab（各带数量，默认「我的方案」），滚动列表时顶部输入框与 tab 栏始终冻结不动、第一行完整可见不被遮住、切 tab 时输入框内容保留且弹窗宽高完全不变、条目多时正常滚动且行不挤压；行尾按钮是图标（悬浮出提示），我的方案点「修改」可改名字和 JSON 快照、保存后立刻生效（正在用的方案重新套用）；输入名字点右上角 ＋（保存当前配色）能存成我的方案、行尾出现「当前」✓，主题某一行点「应用」只切「整体配色」这一个开关、点「存为我的」把当前整套存成 JSON 方案、我的方案点「删除」需点两次确认，在别处改任一设置后「当前」标记立刻消失（不需要重开面板），主题「整体配色」下拉末尾出现「🎨 名称」、选中后整套外观（文件夹颜色 / 开关 / body class）一起还原、动任意一项后下拉回落主题选项；保存的方案落成 `<vault>/.obsidian/plugins/obplugin/style-schemes/<id>.json`（不是 data.json），在两台机器各自保存不同方案、同步后两边都能看到（这是方案换文件存储的原因）；主题下拉里 `value: null` 的分组标题行不可选中；「内容预览」卡片头部的「预览」按钮打开独立预览弹窗（只有一个滚动容器、连续滚动不卡顿，真实 Markdown 渲染，主题原生样式含标题/高亮/callout/任务/代码/表格；示例按左侧分组的原标题与序号逐条列出，点按钮不会折叠卡片），改任意颜色项后预览与主窗口同步更新，关掉主弹窗时预览弹窗一并关闭，导出的 JSON 可被重新导入；停用功能后 body 上的 `css-settings-manager`、`#css-settings-manager` style 标签与 `.style-settings-ref` 探针被清理、页面恢复原样
- 清理附件需实机验证：准备一库含「被引用的图片 / 未被引用的图片 / 未被引用的 PDF」，命令面板「清理未引用的图片」只删图片、「清理未引用的附件」连 PDF 一起删；被 `![[图.png]]`、`[[笔记]]`、`[文字](笔记.md)`、canvas 引用的文件不能进清单；设置里填排除目录后该目录（勾「含子目录」时含子孙目录）里的文件不再被删，路径大小写写错也能排除；去向为 Obsidian 回收站时文件进 `.trash` 可找回，系统回收站进系统回收站，永久删除会先弹确认框并列出文件名（取消则一个都不删）；没有可删文件时只提示「都在使用中」、不弹确认框；删完按设置弹清单或只出 Notice，失败项会单独提示（控制台有完整列表）；功能区图标点击等于「清理未引用的图片」
- 卡片齿轮（命令 / 功能区图标管理）需实机验证：每张功能卡片标题旁有齿轮，点开列出该功能注册的命令与功能区图标；隐藏后命令面板 / 功能区立即消失，重新显示后原快捷键仍有效；改名与换图标立即生效（图标会排到功能区末尾），填了不存在的图标名会提示且不落盘；「恢复默认」清掉该功能全部覆盖；重启 Obsidian 后状态保持；停用功能再启用，命令与图标按偏好恢复且没有重复项
- 文件操作需实机验证（桌面端）：文件列表里选中文件 Ctrl+C，到资源管理器 / 聊天窗口 Ctrl+V 能粘出真实文件；在资源管理器复制 PDF/Word → 先在 Obsidian 里**点一下目标文件夹**再 Ctrl+V，能落进该文件夹（不能掉到 Vault 根目录）且同名自动加 `(1)`；点文件后 Ctrl+V 落进它所在目录；点根目录标题 / 列表空白 / 侧栏标题栏后再 Ctrl+V 落在 Vault 根目录（不能沿用上次点的子文件夹）；完全没点过文件列表时也落根目录；Ctrl+X 再粘贴表现为移动（Vault 内双链跟着更新，Vault 外的源文件被删除）；编辑器 / 属性输入框里 Ctrl+C / Ctrl+V 仍是正常文本复制粘贴（不能被抢）；**直接拖**保持 Obsidian 原生效果：拖笔记到文件列表的文件夹上能移动进去、拖到打开的笔记编辑器里在光标处插入链接（光标不能是禁止符号）；**按住 Ctrl 拖**才拖出成系统文件（落到资源管理器 / 聊天窗口）；先拖出一个文件、紧接着再拖另一个，提示里的文件名必须是当前这个；连续拖出多次不卡住
- 需要端到端验证渲染链路时，可写临时脚本用 esbuild 打包后 node 运行（mock `ImageResolver` 即可，`--external:obsidian`），**用完删除，不要留在仓库**
