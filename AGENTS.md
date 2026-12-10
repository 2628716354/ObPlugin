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
- 功能：导出当前笔记为 **DOCX**（图片内嵌、Word 真编号列表）/ **PDF**（Chromium printToPDF + h1~h6 原生书签）/ **EPUB**（递归收录 `[[笔记]]`、`![[笔记]]`、`[文字](笔记.md)` 指向的子笔记合并成一本书，图片内嵌、全标题目录）；**LLM 对话**（右侧边栏，OpenAI 兼容 / Anthropic 直连流式输出，会话管理、上下文预算、@笔记引用、回复状态条（吞吐 / 缓存命中率 / 上下文占比）、会话归档（总结精华写入 `wikiRoot/raw/` 并新开会话）；可切换到 **ACP 代理**（仅桌面端）：读写文件、终端命令、权限确认、diff 预览、审计日志、计划同步待办）；**LLM Wiki**（对话面板内 `/ingest`（不带参数批量整理 raw，处理完移到 legacy）、`/query`、`/lint`（本地检查 + AI 全局整理，自动清理 author 等属性里的 wiki 链接以免污染关系图谱）、`/explore [主题]`（写短篇到 drafts，随机时不指定主题则从已有 Wiki 页面延伸选题，右键消息 ask 提问 → grill me 拷打（每轮 ≤3 题）→ 写回短篇，形成吸收-验证-内化-迭代闭环）、`/init` 斜杠命令，页面/索引/标签索引/日志/待办落在 `wikiRoot`（raw/wiki/drafts/legacy 四个子目录固定），ingest 可自动生成标签写入 frontmatter；ACP 后端走代理直写（代理自己读 raw、读写 wiki 页面，不传正文要 JSON），直连保持 JSON；Vault 是 Git 仓库时 ingest / lint / init 执行前后都自动快照，支持命令回滚最近一次 Wiki 指令）；**样式设置**（全自研：解析主题/片段里的 CSS `@settings` 注释块，颜色（含 8 种格式 / alt-format / 双主题 / color-gradient）、字体、尺寸、开关与 body class 一处分组调整，面板内搜索、折叠、单项还原、导入导出 JSON，可把当前整套设置存成**自定义整体配色方案**（自动作为主题「整体配色」下拉的额外选项）；弹窗为**单列配置**：按作用范围分成「界面 / 内容预览」两大块、两列紧凑参数网格、描述收进 ⓘ 图标悬浮提示；「预览」按钮另开真实 Markdown 预览弹窗，改任意值预览与主窗口同步刷新）；设置面板内检查更新与一键自更新（只重载本插件）；渲染层支持 GFM 任务列表 / 脚注 / 引用式链接、Obsidian 的 `==高亮==` 与 `%%注释%%`、块级 HTML 保留文字，不静默丢文本- 参考环境：Obsidian 1.15.1 / Electron 43.8.9 / Chromium 150

## 2. 开发与发版流程（核心）

```powershell
npm run build                              # tsc strict 类型检查 + esbuild 打包，产出 main.js
npm test                                   # vitest 单元测试（tests/）
npm run test:watch                         # 测试监听模式
npm run dev                                # 开发监听模式（不产出发布物）
npm run deploy -- --vault "<库路径>"        # 本地安装到指定 Vault 用于调试
npm run release -- --bump patch            # 发版：bug 修复
npm run release -- --bump minor            # 发版：新功能
npm run release -- --bump major            # 发版：不兼容变更
npm run release -- --no-bump               # 重发当前版本（补传附件）
```

`scripts/release.mjs` 依次：检查 token / 工作区干净 → **预检双远端可达且远端 main 不领先本地** → 构建 → 升版本（`package.json` / `manifest.json` / `versions.json`）→ commit → 打 tag → 推 Gitee → 推 GitHub（代理 + token）→ 创建 Release 并同步三个附件 → **刷新 jsDelivr 缓存**。任一步失败会打印已完成阶段，可用 `--no-bump` 续跑（不升版本、补推补传）。

- **发版前必须确认远端没有领先**：多个会话 / 多台机器可能同时开发同一个仓库。脚本预检会 `git fetch` 并比较远端 main 与本地 HEAD，远端领先或有分叉时**在升版本号之前就失败**（否则会留下「版本已升、tag 已建、push 被拒」的半成品）。手动开发时也要先 `git fetch --all` 再动手，避免重复实现别人已发布的功能

- `styles.css` 是**手写源文件**，`npm run build` 只产出 `main.js`；两者都必须进 git（Release 附件依赖仓库根文件）
- Release 附件用「`.uploading` 暂存名上传 → 删旧 → 重命名」的准原子流程，避免上传失败留下缺 `main.js` 的 Release；重命名失败会自动直接补传
- 发版后不要手工再改版本号，也不要单独 `git push` tag，版本一致性由脚本保证

### 凭证与网络

- GitHub 推送 token：仓库根 `.gh-token`（已 gitignore）或环境变量 `GITHUB_TOKEN`
- token **必须带 workflow 权限**（fine-grained → Repository permissions → Workflows: Read and write；classic 需勾 `workflow`），否则推送 `.github/workflows/` 下的改动会被拒（`refusing to allow a Personal Access Token to create or update workflow`）。只改普通文件不受影响，但一旦动 CI 配置就会卡在推 main 这一步
- `github.com` 直连被重置，需代理 `127.0.0.1:7897`（仓库级已配 `git config http.https://github.com.proxy`）；`api.github.com` / `cdn.jsdelivr.net` / `gitee.com` 可直连，但 **`uploads.github.com`（Release 附件上传）时通时不通**。发版脚本 `scripts/release.mjs` 顶部统一 `delete process.env.HTTPS_PROXY/…`——**WorkBuddy / CodeBuddy 会话注入的 `HTTPS_PROXY=http://127.0.0.1:58344` 是不通的服务代理，Node fetch 读它会让 GitHub API 全部 `ConnectTimeoutError`**——API 一律直连；`uploadAsset()` 直连优先、`uploadAssetViaProxy()` 回退到 git config 代理（`curl --config -` + stdin 传 token，不进进程列表）。因为 7897 代理也可能对 api 返回 403、uploads 直连又时通时断，写死任何一条都会偶发卡在「创建 Release 并同步附件」，两条通道都要保留；普通终端同样适用，不必手动 `env -u`。`syncAssets()` 第 4 步重命名附件后**必须回读附件列表确认**再决定是否补传——重命名请求可能已生效但响应超时（`fetch failed`），盲目补传会撞 422 `already_exists`（v1.40.11 踩过）

## 3. 硬性约束

- **不要改 `manifest.id`**（现在是 `obplugin`）：改了等于新插件，用户需重装、原设置失效；`id` 只能小写字母、数字、`-`
- **浏览器支持策略 / 构建目标**：参考环境是 Obsidian 1.7+ / Electron 43（Chromium 150），桌面端按 Baseline 现成 API 直接用、**不加 polyfill**。`tsconfig` 用 `target ES2022` + `lib [DOM, ES2024]`、`esbuild.config.mjs` 用 `target es2022`（原 ES2020/es2018 会在类型检查阶段挡住 `toSorted` / `Promise.withResolvers` / `Error cause`）。代码已用这些现代 API；移动端 iOS 需 17.4+ 才支持 `Promise.withResolvers`，若要兼容更老移动端需单独 feature-detect，不要为了它整体降级 target。文本输入回车提交一律先判 `event.isComposing || event.keyCode === 229` 再执行（Safari 有 `compositionend` 早于确认 `Enter` 的事件顺序 bug，只判 `isComposing` 不够），否则中文选字时按回车会误保存 / 误发送。
- **按功能分目录**：`src/core/` 放插件级共享（`config` / `save` / `updater` / `settings` / `feature` 契约），`src/features/<功能>/` 自带 `index.ts`（注册命令/视图）、`settings-card.ts` 与业务子目录。新增功能实现 `FeatureModule` 并加入 `src/main.ts` 的 `features` 数组；`register()` 必须返回 `FeatureRegistration`，在 `dispose()` 里撤销命令/功能区图标并关闭自己的视图，这样设置面板的齿轮才能运行时启停；业务代码不要堆回 `main.ts`，卡片也不要加回 `core/settings/template.ts`
- **版本检查必须并发读全部源、取最大版本号**，不能「第一个源成功就返回」：jsDelivr 对 `@main/manifest.json` 有约 12 小时 CDN 缓存（带 `?t=` 也绕不过）。发版脚本每次发布后 purge 三路径：文件 + `@main/` 目录 + 当前 commit
- 设置面板用 **@alpinejs/csp**：模板表达式只支持属性访问 / 方法调用 / 简单比较与三元，复杂逻辑写成 state 方法
- 设置结构：`ObPluginSettings` 顶层只放插件级配置，**每个工具模块一个命名空间**（如 `exportModule`）。新增字段必须走 `src/core/settings/config.ts` 的 `normalizeSettings`（深合并 + 旧 `data.json` 迁移），结构变更时 `SETTINGS_SCHEMA_VERSION` +1（当前 17：`featureOrder`；`styleSettings.lab` 已移除）
- **LLM 快速配置**：主卡片只展示服务商预设与 API Key，默认 DeepSeek（`deepseek-flash`，OpenAI 兼容协议）。密钥按预设独立存在 `llm.keys`，`openai.apiKey` / `anthropic.apiKey` 只是当前生效密钥的同步副本。Wiki 根目录与自动打标签属于**全局配置**，常驻主卡片，不要塞回高级弹窗；协议 / 地址 / 模型 / 采样参数才进 `AdvancedSettingsModal`。旧配置没有 `preset` 时用 `inferPreset()` 按 baseUrl 推断，没有 `keys` 时把旧密钥迁到当前预设
- **样式设置是全自研实现，不再有 vendor**：`features/style-settings/core/` 放纯逻辑（`parse` 提块 + YAML、`validate` 宽容修正、`colors` 颜色/渐变变量、`manager` 状态与 style 标签、`scope` 作用范围分类），`ui/` 放面板、控件、导入导出、真实 Markdown 预览与视图；第三方库只剩 `js-yaml`（取色面板、颜色转换/渐变、模糊搜索、缩进检测均已自研，不再依赖 `@simonwep/pickr` / `chroma-js` / `fuzzysort` / `detect-indent`），不再包含上游 GPL 源码，插件许可回到 MIT
- **样式设置运行时只保留 `js-yaml`**：`core/color.ts` 自研解析 hex / rgb() / hsl() / 命名色与渐变插值（输出刻意对齐 chroma-js 3.3，测试里锁了 css/css("hsl") 基准），`core/fuzzy.ts` 只做「有没有匹配」的子序列判断，`core/indent.ts` 复刻 detect-indent 的双遍统计；不要用 `@settings` 里根本用不到的完整 color/science 库换回它们，也别把 CSS `var(...)` 当颜色强行解析（解析失败必须返回空/不写变量）。颜色行为改动要先跑 `tests/style-settings-colors.test.ts` 的基准断言
- **样式设置的性能红线**：输入 / 滑块一律 `debounce(250ms, true)` 后才 `store.set()`；一次改动只改一个 `<style id="css-settings-manager">` 的文本并派发 `css-change`，**禁止**每次输入重新扫描 styleSheets、写 `document.body.style` 或整面板重建；`css-change` 监听必须忽略 `source: 'style-settings'`；值落盘在 `index.ts` 里再套 400ms 去抖。打开弹窗这条路径同样不能重活：`runtime.refreshIfNeeded()` 用 `cssDirty` 标记，样式表没变就**直接返回**（旧实现每次点开都全量重扫 + 重注册命令 + 重写 style 标签，主题大时要卡几百毫秒）；`runtime.getCSSVar()` 带 `cssVarCache`（解析 / 值变化时清空），避免一次渲染里成百上千次 `getComputedStyle`；`StyleSettingsPanel` 的渲染统一走 `scheduleRender()`（一帧只重排一次，外壳与预览先上屏），结果区先在离屏 `div` 里拼好再一次性 append；**颜色控件必须懒加载**（`createSwatch()` 只画一个 `.obplugin-swatch` 色块，首次点击才 `openColorPicker()` 建面板）——主题上百个颜色项如果每个都预建取色面板 DOM，弹窗会卡住一两秒；`locale.currentLang()` 有缓存，别在渲染循环里反复读 `localStorage`。**折叠与滚动不要引入按视口的惰性挂载**：`renderGroup()` 一次性建好当前页的控件。v1.40.2 / v1.40.3 试过 `GroupWindow` + `IntersectionObserver`（滚远拆掉 / 只挂不拆），无头 Edge 复现页面里一切正常，但用户真实 Obsidian + Blue Topaz 下**折叠失效、滚动时控件闪烁**，已整层删除，不要再恢复。**不要给配置列表加 UI 分页或结果截断**：v1.40.5 做过「每块 5 组 + 翻页条」、搜索限 160 行，后来发现那只是为了绕开下面的重排循环；根因修好后 v1.40.7 已全部撤掉，恢复完整列表。去掉循环后一次建 520 行是可以接受的，不要再拿交互换性能。**真正的大坑（v1.40.0 起卡顿 / 闪烁 / 折叠失效的根因）**：整体配色卡片每次面板渲染都会调 `runtime.reloadSchemes()`，而它原先无条件 `rerenderPanels()`，形成「渲染 → 重排 → 渲染」的逐帧循环（实测 300ms 内重排 15 次）。现在 `reloadSchemes()` 先用 `schemesSignature()` 比较列表指纹，**没变化就直接返回**，只有别的设备真的新增 / 改了方案才重排一次（改完实测同样窗口只重排 1 次）。任何时候都不要把这个变化检测去掉。`.obplugin-scope-block` 不要写 `overflow: hidden`，收起状态由 `.is-collapsed` class 驱动；`content-visibility` 也不要加（占位高度导致滚动条跳动）。滚动容器 `.obplugin-style-settings-controls` 用 `scrollbar-gutter: stable` 预留滚动条宽度，卡片展开 / 收起时内容不横向跳（代价是没内容时也留一条空槽），不要为了消掉这条空槽改回 `overflow` 或加 `content-visibility`。
- **样式设置弹窗是「单列配置 + 独立预览弹窗」**：主弹窗 `ui/style-settings-modal.ts` 只放 `StyleSettingsPanel`（`.obplugin-style-settings-controls`，整窗宽、独立滚动），**没有左右分栏、也没有最大化按钮**（历史上有过 `.is-maximized` + 内联 `!important` + `requestFullscreen()` 那一整套，用户明确要求去掉，不要再加回来）。预览拆成 `ui/preview-modal.ts`（`StyleSettingsPreviewModal`），由列表顶部工具栏的「预览」链接（`.style-settings-preview-link`，eye 图标 + 文字）打开；入口统一是 `PanelHost.openPreview(sections)`（弹窗与侧边栏视图 `view.ts` 都走它），主弹窗关闭时一并关闭预览弹窗，避免留孤儿窗口。尺寸写 `.modal-container .modal.obplugin-style-settings-modal`（`min(980px,92vw) × min(880px,92vh)`）与 `.obplugin-style-preview-modal`（`min(1040px,90vw) × min(860px,90vh)`）；两个弹窗都必须 `.modal{display:flex;flex-direction:column}` + `.modal-content{display:flex;flex-direction:column;flex:1 1 auto;min-height:0}`，**漏掉 `.modal-content` 的 `display:flex` 就会让内部 `overflow-y:auto` 的列表被内容撑高（滚动失效、底部被裁）**；**不要**写 `height:100%`（会连标题栏一起超出）。**所有 `requestAnimationFrame` 用 `el.ownerDocument.defaultView`**：弹窗开在 popout 窗口时，挂在主窗口上的 rAF 回调可能永远不跑（表现为整个面板空白，只能靠重开一次碰运气），面板首次渲染也必须同步完成、不能等下一帧。左侧由 `core/scope.ts` 的 `groupSettingsByScope()` 分成**「界面」（背景/文字/侧栏等影响整个 Obsidian）与「内容预览」（标题/高亮/callout/代码等预览可见）两大卡片**：按主题 + heading 链拆组、组内叶子项投票决定归属、只依据 id/标题保守词表（content 词优先，无法判断归界面），**纯显示分类、绝不改值**（历史上按角色猜颜色并写回曾把主题改乱，禁止重演）；搜索时忽略分类平铺全部结果，且只重渲染结果区不销毁搜索框。每块内按来源主题+heading 折叠分组（默认展开、`collapsedState` 记用户折叠），配置项排成**两列参数网格**，只有滑块 / 说明文字占整行；**明暗双主题色左右并排**（`.obplugin-color-slot` ×2，各带「浅色 / 深色」小标签 + 独立还原按钮），一项只占一列 —— 上下堆叠时一项要占近 100px 高，并排后 70px 且两列能放两项，主题几十个双主题色时差别很大。每项的说明与默认值由 `controls.ts` 的 `applyDescription(compact)` 收进标题旁 **ⓘ 图标**，悬停提示统一走基层组件 `src/core/ui/tooltip.ts` 的 `addInfoIcon` / `attachTooltip`（**事件委托**：每文档固定 5 个监听，绝不回到「每个图标 5 个监听」）（见第 3 节的悬浮提示约束）。**还原按钮与控件同一行**：不能用 `Setting.addExtraButton`（它追加在 `width:100%` 的下拉框 / 输入框后面，紧凑网格里会被挤到下一行只剩一个孤零零的 ↺），而是 `addInlineReset()` 在 `controlEl` 里包一层 `.obplugin-control-row`（flex 行），把控件移进去再追加 `.obplugin-reset-btn`。**取色面板是自研的 `ui/color-picker.ts`**（已移除 Pickr）：面板每次新建、挂 `anchor.ownerDocument.body`、`position:fixed` + `display` 同步切换（不用 opacity 过渡），拖动走文档级 `pointermove`（不依赖 setPointerCapture），打开即聚焦 hex，点别处 / 滚动 / Esc 关闭；弹窗 `onClose()` 与侧边栏 `onunload()` 都要调 `closeColorPickers(doc)` 兜底清理，否则会留下幽灵面板预览必须**真实**：用 Obsidian `MarkdownRenderer` 渲染示例笔记，容器带原生 `.markdown-preview-view`，颜色/字体/行高/callout/代码块样式全部来自当前主题 CSS 变量，**禁止 chroma 派生、禁止伪造文件树/标签页**；预览不重建弹窗也不重渲染（改值后 CSS 变量全局生效，天然同步），只在打开时把主题名写进标题条。历史上做过独立的配色实验室（基础色推导 + 锁定/自动 + 从主题取色），已整体移除（含 `open-palette-lab` 命令、`styleSettings.lab`、`core/palette.ts`），不要再恢复
- **整体配色方案是用户快照，不是内置预设**：主题的「整体配色」下拉（Blue Topaz 的 `color-scheme-options`，`class-select`）只有作者内置的几套，用户自己调好的整套外观没有地方复用。`core/schemes.ts` 定义 `StyleScheme`（`id / name / values / createdAt`，`values` 是**全部设置值的快照**而不是差分，缺项会被主题默认值盖掉），`normalizeSchemes()` 丢掉坏条目、重复 id 与非标量值。**方案存文件不存 data.json**：一个方案一个 `<vault>/.obsidian/plugins/obplugin/style-schemes/<id>.json`（`core/scheme-files.ts` 的 `SchemeFileStore`，id 以文件名为准，坏文件跳过）。原因：`saveData()` 是整文件覆盖，插件改任意设置 / 启动检查更新都会重写 data.json，两台机器同步同一 vault 时后写的一方会把另一台刚同步进来的方案数组整个抹掉（真实事故：A 机存了配色，B 机同步后完全没有）。`settings.styleSettings.schemes` 现在只用于**一次性迁移**（v1.39.9 起启动时搬成文件并清空），不要再往里存新方案。**整体配色是首页的一块独立卡片（第一块，放「界面 / 内容预览」之上）**：`core/palettes.ts` 把主题内置下拉选项与我的方案归一成同一个 `PaletteEntry`，同一份列表、只靠行上「主题 / 我的」标签区分（我的在前、主题在后）——**不要再拆成两个弹窗 / 两块卡片**。主题项只写「整体配色」这一个键（`kind: class` 写 body class、`variable` 写变量值），「存为我的」= 应用后再整体快照成 JSON（这一步才落盘）；我的方案整批覆盖。**主题项不抄成 JSON 文件**：它派生自当前样式表，主题一升级就过期，抄下来只会留一堆陈旧副本。原来单独的「配色方案」弹窗 `ui/scheme-modal.ts` 与工具栏「配色」链接都已删除。打开卡片时先 `reloadSchemes()` 重读目录，别的设备新同步过来的方案不用重启就能看到。行上的「当前」标记用 `store.subscribe()` 轻量更新（只切 `.is-active`），**不能为此重排整个面板**；订阅在 `StyleSettingsPanel.renderBody()` / `render()` / `dispose()` 里经 `disposers` 统一撤销，否则每搜一次就积一层监听。**注入下拉靠 `isSchemeSelector()`**：只认 `class-select` / `variable-select`，id 命中 `scheme` / `palette` 段或标题含「整体配色 / Color palette」，纯显示判断、绝不改值。`controls.ts` 的 `wireSelect()` 把方案以 `__obplugin_scheme__:<id>` 作为额外 option 追加在主题选项之后（label `🎨 名称`）；主题可以用 **`value: null` 的选项当分组小标题**（Blue Topaz 的 `=↓😺 Created by Topaz Community 🐵↓=`），这类选项必须渲染成 `disabled` 且不能写值，否则会把字符串 `null` 当成 body class（判断统一用 `core/palettes.ts` 的 `isDividerOption` / `usableOptions`，`controls.ts` 也从那里取，别再各写一份）；当前值**完全等于**某方案时回显方案名（`findSchemeForValues` / `sameValues`），用户动任意一项就自动回落成主题选项（等于自定义状态）。选中方案时**不能把带前缀的值写进设置**（它会变成一个不存在的 body class），必须走 `runtime.applyScheme()` → `store.replaceAll(方案快照)` → `rerenderPanels()`；`saveScheme` / `deleteScheme` 统一经 `persistSchemes()` 落盘。方案里保存的是哪种整体配色也会一起还原，所以切回后下拉显示的是方案名而不是主题原选项。
- **样式设置不能吃掉用户已有外观**：独立 Style Settings 插件可能还装着且 data.json 里有值，而我们的 `store.removeClasses()` 会先按配置清 class 再重加。首次启动必须调用 `importStandaloneValues()` 把 `.obsidian/plugins/obsidian-style-settings/data.json` 里 `section@@setting` 的值搬进来（`migratedFromStandalone` 标记只搬一次），否则用户之前调过的 class（文件夹颜色等）会被重置
- **样式设置不注册原生设置标签**：入口是设置卡片按钮 + `open-style-settings` 命令打开弹窗（`ui/style-settings-modal.ts`），另有 `open-style-settings-view` 在侧边栏打开 `ui/view.ts`（viewType 为 `obplugin-style-settings`，避免和独立插件撞车）。运行时给 body 加 `css-settings-manager` 类，停用 / dispose 时 `stop()` 必须移除 class、`<style id="css-settings-manager">`、两个 `.style-settings-ref` 探针 div 与动态 class-toggle 命令；检测到独立 Style Settings 插件同时启用时打 Notice 提示变量可能互相覆盖
- **ACP 运行时走独立目录**：`~/.obplugin/runtime/<id>`，不依赖系统 Node、不写进 Vault。`claude-code` 下载官方独立二进制（GitHub release + 国内镜像回退）；`deepseek-harness` 下载便携 Node 后 npm 安装 `@deepseek-ai/dsh`（`--profile acp`），npm 源优先 npmmirror。启动时自动注入当前服务商密钥（Claude 走 `ANTHROPIC_BASE_URL`，DeepSeek 走 `https://api.deepseek.com/anthropic`；dsh 用 `DEEPSEEK_API_KEY`），界面不暴露 command/args/env
- **运行时下载必须可观测**：用 Node `https` 分块下载并显示百分比/已下载 MB，支持取消；不要退回 `requestUrl`（拿不到进度）。镜像列表在 `src/features/wiki/runtime/agent.ts`，下载器在 `download.ts`
- **双传输**：ACP 走 `src/features/wiki/llm/acp/`；CLI stream-json 解析在 `src/features/wiki/llm/cli/stream.ts`（供后续 Codex/Gemini/Qwen）。对话层只应依赖统一的启动配置，不要把传输细节写回 UI
- 面板结构：**顶部 hero 只放插件级信息**；每个工具模块一张卡片 = 标题 + 该模块说明（`.obplugin-card-header` / `.obplugin-card-desc`）+ 专属配置。新增工具只需在 `src/features/<功能>/settings-card.ts` 导出卡片并实现 `FeatureModule`，`settings/template.ts` 的 `buildTemplate()` 会自动包上启用状态；hero 名称后的齿轮浮层列出全部功能与开关，停用后整张卡片隐藏
- **拖拽排序统一用 `src/core/ui/sortable-list.ts`**（斜杠命令弹窗 + 功能管理齿轮菜单都复用）：Pointer Events + 纯 `transform` 预览，松手才重排一次 DOM。禁止在 `dragover` / `pointermove` 高频回调里 `insertBefore`、`getBoundingClientRect` 或跑 FLIP DOM 动画——历史上 HTML5 DnD + FLIP 让弹窗拖拽严重卡顿；列表容器也不要改成 `flex:1` 撑满滚动。新列表只需给行加 `data-sort-key` + `.obplugin-sort-row`、手柄加 `.obplugin-sort-handle`。拖拽手柄**不要写 `aria-label`**：Obsidian 会据此生成悬浮提示，指针捕获后 tooltip 会钉在原地；无障碍名称改用 `.obplugin-sr-only` 隐藏文本
- **功能顺序是插件级设置** `featureOrder: string[]`（schema 16）：齿轮菜单与设置卡片共用 `orderFeatures()` 排序，未知 id 追加在末尾；新增功能不用迁移。拖动牙齿轮菜单时**立即重排** `data-feature-id` 对应的卡片 DOM（只移动节点、不重建，保留 Alpine 绑定与开关状态），下次打开也按该顺序生成。它只影响显示顺序，不改命令注册 / 功能区图标顺序
- **功能启停**：`disabledFeatures: string[]`（schema 11）记录停用 id，不在列表即启用，新增功能默认开启；`main.setFeatureEnabled(id, enabled)` 保存后立即注册/`dispose()`，无需重载插件。Obsidian 的 `registerView` 无法注销，视图只在首次启用时注册一次，停用时移除命令/功能区图标并 detach 已打开的面板
- 渲染：节点分派统一在 `src/features/export/render/walk.ts`，DOCX / PDF / EPUB 只实现 `Renderer`；PDF/EPUB 共用 `render/html.ts`。**图片格式能力由各后端声明**（`DOCX_IMAGE_FORMATS`、`EPUB_IMAGE_FORMATS`），公共 `images/` 层只做识别，不要把后端限制写进公共解析层
- **宁可不渲染效果，也绝不丢文本**：未支持的语法必须走 `fallbackText` / 原文兜底，不能因为「渲染不出来」就整块跳过节点。`==**粗**==` 这类跨行内节点的写法宁可不加高亮也要保留文字（`splitHighlight` 的行为已被测试锁住）
- 列表：共享层只产出语义标记 `ListItemMarker`（kind / level / start / index / listId），**不要在共享层拼 `•` / `1.` 文本**。DOCX 走 Word 真编号（`src/features/export/docx/list.ts`，靠 `instance` 区分相邻列表），PDF 用 `ul` / `ol`；任务列表两边都用 ☑/☐ 前缀（Word 无对应编号格式）
- **所有悬浮提示统一走基层组件 `src/core/ui/tooltip.ts`**：静态模板（`buildTemplate()`、各功能 `settingsCard()`）写 `data-tip`，渲染后由 `enhanceTooltips(root)` 统一接管；JS 创建的控件用 `attachTooltip(el, text | string[])`（重复调用只更新文案，动态状态条直接再调一次即可）；ⓘ 图标用 `addInfoIcon()`。**禁止**再用 `setTooltip` / 原生 `title` / 用 `aria-label` 充当提示（它们要悬停约 1 秒才出，`aria-label` 还会让 Obsidian 再叠一层会残留的提示）；图标按钮的无障碍名称用 `.obplugin-sr-only` 隐藏文本，提示节点自带 `aria-describedby`。提示节点挂在 `document.body`、每窗口共用一个，`display` 同步显隐，弹窗 / 视图关闭时 `hideTooltip(doc)`。**提示必须可 hover（WCAG 1.4.13）**：`styles.css` 里 `.obplugin-tooltip` 用 `position:fixed` + `z-index:10050`（place() 写的是视口坐标，没有 fixed 会堆在 body 末尾），且**不要写 `pointer-events:none`**；`tooltip.ts` 的 `pointerout` 委托在鼠标从锚点移进提示本身（及在提示内部移动）时不收起，只有真正离开才 hide——放大工具用户要能把鼠标移上去读完文字，别为了「不挡点击」把它改回穿透。
- **折叠头必须键盘可达**：`panel.ts` 的 scope / group 折叠头是 `div`，`wireCollapseHead()` 统一补 `role="button"` + `tabIndex=0` + `aria-expanded` + `aria-controls`（指向 body 的稳定唯一 id）和 Enter/Space 键处理，`apply()` 里同步 `aria-expanded`；CSS 给 `.obplugin-scope-head:focus-visible` / `.obplugin-scope-group-head:focus-visible` 加焦点轮廓。折叠机制本身仍是 `.is-collapsed` class，不要改成 `<details>` / `hidden="until-found"`（会牵动已修好的性能与滚动条行为）。
- 样式一律用 Obsidian 主题变量，选择器限定 `.obplugin-root`；不要引入 Tailwind 或会重置全局样式的 CSS。滚动容器（`.obplugin-style-settings-controls`）用 `scrollbar-color: var(--scrollbar-thumb-bg, …) var(--scrollbar-bg, transparent)` 跟随主题，配合 `scrollbar-gutter: stable` 防横向跳；不要写 `scrollbar-width: thin`（拇指太小，WCAG 2.5.8 不达标）。
- **UI 美化走「克制精修」，不要套 `frontend-design` 技能的大胆视觉**：插件嵌在 Obsidian 里必须融入宿主主题，不能自带字体 / 渐变网格 / 噪点纹理 / 大色块 / 非对称布局（换主题就崩，且重动效会踩性能坑）。允许且已做的精修：全局焦点语言（`.obplugin-btn` / `.obplugin-icon-btn` / `.obplugin-gear` / `.obplugin-help` / `.obplugin-dropdown-*` / `.obplugin-sort-handle` / 开关滑块统一 `:focus-visible` 的 2px accent 轮廓，鼠标点击不显示）、按压手感（`:active` 用 `transform: translateY(1px)` 合成层，不触发重排）、下拉菜单 120ms 淡入（带 `prefers-reduced-motion` 兜底）、ⓘ 图标 `cursor:help`。这些都是纯 CSS + 主题变量、零 JS 开销；别为了"更酷"改成重型动画或引入字体资源。v1.40.12 把这套语言推广到全插件：卡片 hover 提亮边框、对话面板所有图标/列表项统一 `:focus-visible` + `:active`（圆形按钮 `scale(0.92)`、列表项背景）、消息 160ms 淡入（带 `prefers-reduced-motion`）、composer 输入框 `:focus-within` 强调整卡边框、空状态（chat/scope/palette）统一留白与文字层级、palette 行 hover、色块/还原按钮焦点与按压、取色面板淡入。动画一律 ≤160ms + `translate/scale/opacity`（合成层，不触发重排），且都要 `prefers-reduced-motion` 兜底。
- **设置面板不迁移 `getSettingDefinitions()`**（`@since 1.13.0`）：用它要把 `minAppVersion` 提到 1.13、直接拒绝 1.7~1.12 用户，且原生控件不支持现有卡片布局。除非用户明确要求，不要重做设置 UI
- **桌面端专有 API 一律走 `getNodeRequire()` 守卫**：统一从 `src/core/node.ts` 导入，不要在各模块重写；拿不到 Node 就抛「仅桌面端支持 / 可用」，不要裸 `require("fs")` 在移动端直接崩
- **落盘必须区分「文件不存在」与「读取失败」**：读失败要抛错而不是当空内容覆盖（`log.md` / `todo.md` 曾被静默清空）；会话写入走串行队列且失败要提示用户
- **ACP 写入与运行时解压必须校验路径**：代理写文件拒绝含 `..` 的目标；压缩包条目名经 `isSafeArchiveEntry()` 校验，防 Zip Slip 写到 Vault
- **共用实现只留一份**：PDF / EPUB 的 HTML 渲染走 `features/export/render/html.ts`（只注入图片 src 与 class），LLM 数值夹紧走 `core/settings/llm-fields.ts`（空串不算 0），运行时实现按 `runtime/{node,detect,install,launch}.ts` 分层、`runtime.ts` 仅作门面 re-export
- `tsconfig` 开了 `strict` + `noEmit`，`include` 同时覆盖 `src` 与 `tests`；改完必须 `npm run build` + `npm test` 通过
- **测试链固定为 `vitest@^3.2.7` + `vite@^6`**：本机默认 Node 22.20（nvm 管理，可切回 18/20），CI 用 Node 20（不要为了单个 API 升到 22）。**`Promise.withResolvers` 只有 Node 22+ / iOS 17.4+ 才有**：`src/features/wiki/llm/acp/client.ts` 用局部 `newGate()` 做特征检测降级（不改全局原型、不降构建目标），`tests/acp-client.test.ts` 会临时删掉该 API 验证这条路径；直接写 `Promise.withResolvers()` 会让 CI 的「单元测试」步骤全红（v1.40.9~v1.40.13 期间就是这么挂的）。`vite` 必须显式写进 devDependencies 钉 `^6`，否则 npm 会把 vitest 的 vite 依赖解析到 7，在 Node 18 下 `npm test` 直接 `ERR_REQUIRE_ESM` 启动失败；钉 vite 6 可让测试在 Node 18/20/22 都能跑。vitest 4 要求 Node ≥20，vitest 5 要求 ≥22.12 且拉 vite 8 + esbuild 0.28（与构建链 `esbuild ^0.24` 冲突）。升级 vitest 前先确认所有环境 Node ≥20，并同步 CI `node-version`，再重跑构建与全部测试
- **EPUB 打包约束**：用 `fflate`（运行时依赖）在内存里组装；`mimetype` 必须是压缩包第一个条目且不压缩（level 0）；图片只接受 EPUB 核心格式 png/jpg/gif/svg（`EPUB_IMAGE_FORMATS`），WebP/BMP 按缺失提示处理；`![[某笔记]]` 在 EPUB 里作为章节收录，渲染前必须用 `removeNoteEmbeds()` 剔除对应的 wikiImage 节点，否则会误显示成图片缺失
- **LLM 协议层不依赖 obsidian / DOM**：`src/features/wiki/llm/` 只做类型、SSE 解析、上下文裁剪、会话与 HTTP 协议，单测可直接用 Node 的 `fetch` / `ReadableStream`；Obsidian API 与界面只在 `src/features/wiki/ui/` 出现
- **LLM 会话落盘位置**：`<configDir>/plugins/obplugin/llm-sessions.json`（Vault adapter，桌面/移动通用），不要写进 `data.json`；`data.json` 只存设置与 API Key（本地明文，不加密，面板已注明）
- **时间戳只标在用户消息上**：`ChatMessage.at`（epoch ms）在 `SessionStore.append()` 里用注入的时钟写入并随会话落盘，界面上 `.obplugin-chat-time` 位于用户消息头部**最右侧**；助手消息不显示时间，避免长回复刷屏。格式统一 `YYYY-MM-DD HH:mm`（`ui/chat-utils.ts` 的 `formatMessageTime`）。旧会话没有 `at` 就**不显示时间**，不要回填伪造时间；`at` 也不随请求发给模型（协议层只发 `role` / `content`）
- **会话本身是持久的**：`llm-sessions.json` 不会自动过期或按时间清理，只有手动删除会话 / 归档（把总结写进 raw 后删旧会话）/ 卸载插件才会消失；写入走串行队列，失败要提示而不是静默丢消息
- **会话级后端选择**：每个会话用 `backend` 字段记住 `api:<preset>` / `acp:<runtimeId>`，对话框下拉切换只改当前会话、下一条消息生效；直连选项仅展示已配置密钥的服务商，ACP 运行时全部列出（未安装会标注）；未设置时跟随全局 `llm.mode`
- **上下文裁剪规则**：系统消息始终保留；对话从最新往前保留，最新一条一定保留，裁剪后必须以 user 开头（见 `src/features/wiki/llm/context.ts`，行为被测试锁住）。默认 `contextTokenBudget = 1,000,000`（DeepSeek V4.1 Flash 官方 1M 上下文），schema 8 会把旧默认 32000 迁移成新值，其它自定义值保留
- **LLM 面板样式**：选择器限定 `.obplugin-chat` / `.obplugin-root`，不要引入 React / Tailwind 或全局样式；流式阶段用纯文本 + `pre-wrap`，结束后再走 MarkdownRenderer
- **对话里的内部链接必须可点**：`MarkdownRenderer` 在自定义视图里不会自动跳转，`renderMessage` 渲染完成后要给 `a.internal-link` 绑定点击，用 `mainLeaf()`（`getMostRecentLeaf(rootSplit)`，必要时 `createLeafInParent`）打开到主工作区，避免替换侧边栏对话面板。ingest 结果的页面行是扁平列表（无圆点，`align-items:flex-start`）：眼睛图标 + 页面链接（`flex:1` 可换行）+ 右侧不换行的「（新建/更新）行数」标记；图标用落盘的 Git 记录（`ingest-history.json` 里的 pre/post hash + `git show` 取改前/改后内容，重启后仍可用），非 Git 仓库退回内存快照（`ingestChanges`，最多 20 条）；`DiffModal` 只展示逐行红绿高亮差异
- **消息操作按钮挂在用户消息右上角**（作用于紧随其后的助手回复）；ingest 结果不提供复制 / 插入 / 重新生成（素材已消化并移到 legacy，重新生成没有意义）。`ChatMessage.kind = "ingest"` 会随会话持久化（`sessions.ts`），旧消息用内容前缀兜底；OpenAI 兼容请求只发送 `role` / `content`，不要把 `kind` 带给接口
- **斜杠命令补全**：输入以 `/` 开头且没有参数时，用 `visibleSlashCommands(llm.slashCommands)` 渲染补全菜单（读取全局设置里用户选的显示项与顺序）；Enter/Tab 补全、上下键选择、Esc 关闭，补全时不发送消息。`slashCommands.order` 始终包含全部命令、`hidden` 只影响补全菜单，隐藏后手动输入完整命令仍可执行；新增命令时 `normalizeSlashCommandPrefs` 会自动补到默认位置，不用迁移 `data.json`
- **过滤上游噪声**：Claude Code 经 DeepSeek 网关时可能附带 auto mode / classifier 计费提示，`stripAgentNoise()` 在落盘前按段落过滤，不要放宽成会误删正常回复的规则
- **会话分支**：工具栏分支按钮弹 `BranchModal` 选择一条消息，`store.fork(id, index + 1)` 复制该消息及之前的全部内容到新会话，原会话不受影响。ACP 下只复制面板历史，代理自身会话不会被回退。
- **对话状态条**：输入框下方展示「吞吐 / 缓存命中 / 上下文占比」，只反映当前会话最近一次回复（存内存 `statsBySession`，不写会话文件）。吞吐优先用接口返回的 `completion_tokens`，否则按 `estimateTokens` 与首 token 到结束的耗时估算；缓存命中率来自 `usage`：OpenAI 兼容请求必须带 `stream_options.include_usage`，DeepSeek 读 `prompt_cache_hit_tokens`，Anthropic 读 `cache_read_input_tokens`。ACP 运行时不回传 usage，中间项改为显示「本次耗时」（`SessionStats.durationMs`），不要伪造缓存数据；纯计算在 `llm/stats.ts`
- **ACP 执行过程必须可见**：发消息后立刻在消息区显示状态行（`setPending` → `.obplugin-chat-pending`，含秒数），依次反映「正在启动 ACP 代理 → 正在思考 → 执行工具 X → 工具状态」；首段正文到达即清除状态行。`/ingest` 与归档走 `requestText` / `collectAcpSummary`，必须把 `tool_call` / `tool_call_update` / 首段正文转成 `onProgress` 回调，否则用户只看到一个静态「正在整理」文本
- **失败必须给出原因**：`parseIngestResponse` 抛错要带原文片段（`excerpt()`）与截断提示（末尾非 `}` 视作 token 上限截断，提示调大 maxTokens 或拆分素材）；ACP 启动/请求失败由 `AcpController.withStderr()` 附带代理 stderr 最近几行。批量 ingest 的失败项要用两空格缩进续行，避免破坏 Markdown 列表
- **ACP 一次性取文本任务必须 `textOnly`**：`requestText()` 走 ACP 时先 `AcpController.beginTextOnly()`（finally 里 `endTextOnly()`），并在提示词前加 `ACP_TEXT_ONLY_NOTE`。纯文本期间 `fs/write_text_file` 与 `terminal/*` 直接抛 `TEXT_ONLY_TOOL_ERROR`、`session/request_permission` 直接回 `cancelled`（不弹 `ApprovalModal`）。原因：代理默认带全套工具，让它写一篇短篇它会去翻 Vault、甚至自己落盘，Obsidian 的文件监听随即重建索引，体感就是「整个 Obsidian 卡住」；弹窗没人点还会让请求一直挂着。**只有 ingest 直写（`ingestNoteByAgent` → `collectAcpSummary`）允许代理动文件**，那条路径不要加 `beginTextOnly()`
- **执行中状态行必须合帧**：`setPending()` 把 DOM 更新合并到约 8fps（`schedulePendingRender`），`renderPending()` 在文本未变时既不写 DOM 也不读 `scrollHeight`（读它会强制布局）。**禁止在进度回调里直接改 DOM 或滚动**——ACP 执行工具时状态一秒可能变上百次，逐条渲染会让整屏长会话明显卡顿。长时间无输出的批量任务要给逐字进度（`requestText(..., onChars)` → `updatePendingText()`，不重置秒数计时，例如「正在创作短篇 · 已收到 N 字」），否则用户会以为卡死
- **长任务必须可中断**：`/lint`、`/ingest`、`/explore` 等斜杠指令由 `beginTask()` / `endTask()` 持有 `taskAbort`（AbortController），发送按钮在 `streaming || ingesting` 时都渲染成停止图标；`requestText()` 把 `signal` 传给 `createProvider().stream()`，ACP 路径在 `collectAcpSummary()` 循环里检查 `signal.aborted` 并在取消时 `AcpController.stop()`（关连接会 reject 挂起的 `session/prompt`）。任务在文件写入前用 `assertActive()` 设检查点，取消统一抛 `TaskCancelledError`（`chat-utils`），各 catch 用 `isTaskCancelled()` 显示「已停止」而不是报错；已落盘的部分靠执行前快照回滚。新增斜杠指令必须照此实现，不要只加 `this.ingesting = true`
- **会话归档**：输入区后端下拉框右侧的归档图标 = 总结当前会话 → 写入 `<wikiRoot>/raw/会话总结-<slug>-<时间戳>.md` → 删除旧会话 → 新建会话并把归档笔记作为上下文附件。归档必须用当前会话后端生成总结（ACP 用代理、直连用 API），总结正文只留精华（主题/结论/决策/待办）；写入或总结失败时不要删除旧会话；归档完成后关闭 ACP 控制器，保证新会话是全新代理上下文。纯逻辑在 `logic/archive.ts`
- **ACP 仅桌面端**：启动子进程、终端、Vault 外文件读写都必须经 `getNodeRequire()` 守卫；`src/features/wiki/llm/acp/` 只做 JSON-RPC / 协议，不依赖 obsidian；非桌面端要抛「仅桌面端支持」的明确错误
- **DeepSeek Harness 运行时优先复用官方桌面客户端**：检测顺序为官方客户端（注册表 InstallLocation，缺失时用 DisplayIcon / UninstallString 反推）→ 系统 PATH 的 `dsh` → 插件自装。官方客户端用 `resources/runtime/cli/bin/dsh.cmd`，Windows 下必须 `cmd /d /s /c` + `windowsVerbatimArguments`（否则引号被转义成文件名）；只有自装才走便携 Node + `bin.js`。插件密钥为空时不要注入 `DEEPSEEK_API_KEY`，让 dsh 复用 `~/.dsh` 的桌面端凭证
- **ACP 写文件 / 终端默认直接执行**：不再提供「每次确认 / 自动允许」设置（schema 13 移除 `writePolicy` / `terminalPolicy`），写入与命令直接执行，但仍写 `<configDir>/plugins/obplugin/llm-audit.jsonl`（JSONL，含新增/删除行数）；`session/request_permission` 其它权限请求仍弹 `ApprovalModal`。ingest 期间的写入前缀只用于审计标注
- **ACP plan 同步**：`session/update` 的 plan 更新写入 `<wikiRoot>/todo.md`，必须保留用户手写的 `## 手动待办` 段落（`src/features/wiki/logic/todo.ts`）
- **Wiki 纯逻辑与 IO 分离**：`src/features/wiki/logic/` 只做路径、初始化、ingest 解析、lint、索引、日志、检索、斜杠命令与待办，不依赖 obsidian；Vault 读写只在 `src/features/wiki/ui/wiki-service.ts`
- **Wiki 路径安全**：ingest 页面只允许写入 `<wikiRoot>/wiki` 下且必须以 `.md` 结尾，`..` 越界、重复路径、非法 JSON 一律拒绝，且失败时不落盘
- **Wiki 目录固定**：`raw` / `wiki` / `drafts` / `legacy` 四个核心目录写死在 `logic/paths.ts` 的 `WIKI_DIRS`，不再提供设置项；`/init` 只创建这四个目录
- **Wiki 目录硬约束**：素材只从 `<wikiRoot>/raw` 读；`/ingest` 不带参数批量处理 raw 内所有 `.md`（含子目录），AI 页面只写 `<wikiRoot>/wiki`，归档只写 `raw/`；`drafts/` 原则上留给人，**唯一例外是 `/explore`**：它把生成的短篇与问答复盘写进 drafts，其余系统流程不碰该目录。处理成功的源文件移到 `legacy/YYYY-MM/`（保留原文件名，重名加 `-1`），失败保留在 raw；单篇 `/ingest [[笔记]]` 也必须位于 raw 内
- **斜杠命令实现一文件一命令**：`src/features/wiki/commands/` 下每个命令自带提示词、执行与结果渲染，`logic/slash.ts` 只管解析/元数据/显示偏好；view 里不得再出现 `if (command.name === "...")` 分派或命令实现，命令通过公开的 `LlmChatView` 宿主能力（store/wiki/渲染/状态行/快照/Git）协作
- **`/explore` 闭环约束**：短篇只写 `<wikiRoot>/drafts/`（文件名 `YYYYMMDD-slug.md`，**只到天**，一天多篇按标题区分、重名由调用方加 `-1`；生成时间写在正文的「生成于」里）；**对话消息只留入口、不留全文**：`renderExploreChatEntry()` 生成一条带 `[[短篇]]` 链接 + 右键提示的短消息，正文由主窗口阅读、ask/grill 从文件读（`readExploreBody()`），否则全文会随会话历史进入后续每一轮上下文；`SessionStore.fromSnapshot()` 读到旧版含 `LEGACY_EXPLORE_ENTRY_MARK` 的消息时自动压成入口；随机选题必须**基于已有 Wiki 内容**：`WikiService.listPageTopics()` 用 `metadataCache` 取 wiki 页的一级标题与 frontmatter 标签（不逐篇读文件），`buildExplorePrompt` 把它们作为候选清单并要求「写出页面里没有的新知识」，只有 Wiki 还空着才退回自由随机；指定主题时不带候选清单。避重仍用已有 drafts 标题；ask / grill me 每轮最多 3 题，grill 由 AI 出题、用户作答后再点评；问答轮次存在 `ChatMessage.explore.rounds` 随会话落盘（重开面板右键菜单仍可用），写回时按锚点 `<!-- obplugin:explore-review -->` 剥掉旧复盘再重建整段，保证幂等；读短篇失败要提示而不是当空内容覆盖，写入前后都走 `WikiService` 的 drafts 路径校验
- **Wiki 标签体系**（schema 10）：标签写在页面 YAML frontmatter 的 `tags` 字段，不放正文；`llm.tags = { enabled, max }` 控制 ingest 是否自动生成与每页上限（1~20，默认 5）。统一规则由 `logic/tags.ts` 负责：小写、去 `#`、空白转 `-`、只保留 Unicode 字母/数字/`_`/`-`/`/`、允许 `主题/子主题`、拒绝 `.`/`..` 段，最长 64。ingest 提示词要求模型每页 2~N 个并优先复用已有标签；写入时保留 frontmatter 其他键。`refreshIndex` 同时重建 `<wikiRoot>/tags.md`；标签只由 ingest 自动生成与 lint 检查，不提供手工改写命令；检索按标签命中加权
- **`/lint` 是全局体检**：先跑本地断链 / 空页 / 缺标题 / 标签 / **frontmatter 属性链接**检查，再把**全量页面目录（路径｜标题｜标签）+ 问题页优先的正文节选（每页 1000 字、总计 4.5 万字符）**、`index.md` 与本地问题交给当前后端做全局结构分析；输出上限放宽到至少 8192 token（普通对话仍是 `min(maxTokens, 4096)`），避免长 JSON 截断后反复重试。AI 返回 `pages`（完整正文，action 固定 update）与 `delete` 列表，路径必须在 `<wikiRoot>/wiki` 下且删除目标必须已存在；有删除时先弹清单二次确认，再写入 / 删除并重建索引。**author / authors / creator 属性里的 `[[wiki 链接]]` 是确定性修复**：`WikiService.cleanAuthorLinks()` 在体检一开始就扫 **`wiki/` + `raw/` + `legacy/`**（Web Clipper 的作者属性常只留在 legacy 归档里，只扫 wiki 会「看起来没生效」），只删含链接的作者属性、保留纯文本作者名与其它字段，不依赖 AI 是否返回该页；提示词也禁止再写入。注意该清理发生在**快照之后、体检之前**（快照仍是清理前内容），但 `wikiSnapshotPaths` 只含 `wiki/` 与索引文件，`raw/` `legacy/` 的清理不在回滚范围内。纯逻辑在 `logic/lint-agent.ts` 与 `logic/tags.ts`（`stripAuthorLinks`），删除只在 `WikiService.deletePages`
- **Wiki 根目录默认 `AWiki`**：只改默认值，不迁移已有 `data.json` 里的旧值（例如 `LLM Wiki`）；**留空表示 Vault 根目录**（`raw/wiki/drafts/legacy` 与索引文件直接建在库根，设置卡片会提示同名冲突）
- **ingest 长文自动分段**：`splitIngestContent`（默认 5000 字/段，优先按 1~6 级标题、超长单节再按段落/字符硬切）逐段请求，每段提示「只输出本段页面、最多 2 页、每页 ≤1500 字」，最后 `mergeIngestPages` 按路径合并（同路径拼正文去重一级标题、标签取并集）。目的是避免整篇一次输出 JSON 被 token 上限截断；分段进度显示在状态行（`片段 i/N`）
- **ingest 与已有 Wiki 融合**：请求前把现有页面清单（路径 | 标题 | 标签，最多 200 条）附进提示词；页面可带 `action`：`create` / `update`（返回合并后的完整正文）/ `append`（只返回新增片段）。写入前由 `applyPageActions` 处理：`update` 直接覆盖，`append` 追加到文件末尾，**路径已存在但标了 `create` 也按追加处理**，避免误删旧内容；删除 Wiki 页面不开放给模型
- **ingest 后端分流**：直连 API 保持「分段 → JSON → 校验 → 写入」；ACP 后端改为**代理直写**——提示词（`buildAgentIngestPrompt`）只给素材路径与规则，代理自己读 raw、读 index / 已有页面并写入 `<wikiRoot>/wiki`，不再把正文塞进提示词。直写期间 `AcpController.allowWritePrefix()` 临时自动放行 `<wikiRoot>/wiki` 下的写入（含 `..` 一律拒绝，仍写审计），**不开放删除**，结束后必须 `clearWritePrefixes()`。完成后用前后页面快照（`WikiService.snapshotPages` + `diffPageSnapshots`）判断新建 / 修改，无变化按失败处理，源笔记保留在 raw；单篇与批量完成后都要在对话里列出每个页面并标注「新建 / 更新」，不能只报成功篇数
- **Git 快照与回滚**：Vault 是 Git 仓库时，**所有会改动 Wiki 的指令（`/ingest` / `/lint` / `/init`）执行前后都要提交快照**，统一走 `beginWikiSnapshot` / `finishWikiSnapshot`（`wikiSnapshotPaths`：`wiki/` 与 `index/tags/log/todo.md`，**不含 raw/legacy**）；调用方已读过页面时把 before 快照传进去复用，不要为快照再扫一遍盘。两个 hash 与变更清单写入 `<configDir>/plugins/obplugin/last-ingest.json`，并追加到 `ingest-history.json`（最多 30 条，带消息内容）供重启后查看 diff；命令「回滚最近一次 Wiki 指令」（command id 保持 `rollback-last-ingest` 以兼容旧快捷键）用 `git checkout <preHash> -- <paths>` 恢复并删除新建页面，不做 hard reset。Git 操作全部 best-effort（`ui/vault-git.ts`，`getNodeRequire()` 守卫），失败只影响回滚、不影响指令本身；`/query` 只读，不需要快照
- **raw → legacy 的归档移动单独记账**：raw/legacy 不进 Git 快照（否则每次都要把整个归档目录加进提交），而是把 `{from,to}` 记进快照记录的 `moved`（`PendingWikiSnapshot.moved`，旧记录没有该字段时按空数组处理）。回滚时 `selectMovesBack()`（`logic/paths.ts`）只挑「legacy 还在、raw 已空」的条目用 `adapter.rename` 搬回，raw 已有同名文件就跳过——**绝不能删 raw 下的东西**，否则会吃掉用户回滚前新放的素材
- **取消 ≠ 回滚**：指令被停止时不自动撤销已生效的部分（批量 ingest 里已处理完的笔记是自洽的，保留更省事），只保证「每个文件都是整文件写入」（`adapter.write` 写完整内容、`adapter.rename` 做移动），所以不会出现半截文件。取消后的文案要说清「哪些生效了、哪些没生效」，并指向「回滚最近一次 Wiki 指令」；ACP 直写 ingest 被停止时代理可能已写了部分页面，必须在 catch 里 `refreshIndex()` 再抛，避免索引与实际文件不一致
- **不迁移 `getSettingDefinitions()`**（见上），ACP / Wiki 的配置仍走现有卡片 + `normalizeSettings`

## 4. 代码地图

| 路径 | 职责 |
|---|---|
| `src/main.ts` | 入口：加载设置、按 `disabledFeatures` 注册已启用功能、`setFeatureEnabled` 运行时启停、设置面板与 `checkForUpdates`（不含具体业务） |
| `src/core/feature.ts` | 功能契约：`FeatureModule`（register 返回 `FeatureRegistration.dispose` + settingsCard）与 `FeatureHost`（插件暴露给功能的能力，含 `removeCommand`） |
| `src/core/ui/tooltip.ts` | 全局悬浮提示基层组件：`attachTooltip` / `addInfoIcon` / `enhanceTooltips` / `hideTooltip`；每文档共用一个提示节点，悬停 60ms 即出、多行、越界翻转，`display` 同步显隐 |
| `src/core/ui/sortable-list.ts` | 通用拖拽排序组件：Pointer Events + transform 预览、键盘 ↑/↓ 排序、`data-sort-key` 行 + `onReorder` 回调；监听器**直接绑手柄**并用 MutationObserver 接管新增行（弹窗里容器事件委托不可靠）；斜杠命令弹窗与齿轮功能菜单共用 |
| `src/core/settings/config.ts` | 设置结构、默认值、`schemaVersion`（当前 17）、迁移与深合并、`normalizeDisabledFeatures` / `isFeatureEnabled`、`llm.slashCommands` 与 `styleSettings.lab` 规整 |
| `src/core/settings/template.ts` | 面板模板壳：hero（名称 + 功能齿轮浮层）+ `buildTemplate()` 拼接各 feature 卡片并绑定启用状态 |
| `src/core/settings/tab.ts` | Alpine state 与 `ObPluginSettingTab`（功能清单、卡片显隐、点击外部收起齿轮浮层） |
| `src/core/config.ts` | 仓库地址、Release 附件清单等全局常量（settings / updater 共用） |
| `src/core/node.ts` | 唯一的 `getNodeRequire()` 与桌面端 Node 能力守卫 |
| `src/core/settings/llm-fields.ts` | LLM 数值夹紧（主面板与高级弹窗共用，空串保持原值） |
| `src/features/style-settings/` | 「样式设置」功能（全自研）：`index.ts`（FeatureModule、命令、独立插件数据迁移、值落盘去抖）、`runtime.ts`（扫 styleSheets、去抖重解析、注册命令/视图）、`core/`（`parse` / `validate` / `color` 自研颜色解析与 sRGB 插值（对齐 chroma-js 输出）/ `colors` / `fuzzy` 自研模糊搜索 / `indent` 自研缩进检测 / `manager` / `numbers` / `locale` / `scope` 作用范围分类 / `schemes` 用户配色快照纯逻辑 / `scheme-files` 方案文件存储 / `palettes` 主题内置配色 + 我的方案归一）、`ui/`（`panel` 三大块（整体配色 / 界面 / 内容预览）+紧凑网格+搜索、`palette-block` 整体配色卡片（统一列表、存为我的、应用 / 删除）、`controls` 全部控件（描述收 ⓘ 图标、色块懒加载、还原按钮与控件同一行、整体配色下拉注入方案）、`color-picker`（自研取色面板，挂 body）、`import-export`、`preview` 真实 Markdown 预览、`view`、`style-settings-modal`（单列配置，无最大化按钮）、`preview-modal`（独立预览弹窗）；弹窗用 flex 竖排、`.modal-content` 用 `flex:1 1 auto;min-height:0` 而非 `height:100%`）、`settings-card.ts`（卡片入口） |
| `src/features/export/index.ts` | 注册 DOCX/PDF/EPUB 三个导出命令与统一导出流水线（`runExport`，差异参数注入） |
| `src/features/export/settings-card.ts` | 「导出」设置卡片（默认目录、同名文件处理） |
| `src/features/export/markdown/` | remark + gfm 解析；wiki 图片 `![[...]]` 转自定义节点 |
| `src/features/export/images/` | 图片链接解析（全库兜底按文件名索引，一次导出只扫一遍）、格式与尺寸识别（png/jpg/gif/bmp/webp/svg） |
| `src/features/export/render/` | **共享遍历层**：`types` 节点类型与小工具（HTML→文本、`%%注释%%` 剥离、`==高亮==` 切分，行内格式含 `highlight`）、`image` 图片解析、`walk` 块/行内遍历 + `Renderer` 接口、`html` PDF/EPUB 共用的 HTML 渲染器；任务列表 / 脚注 / 引用式链接 / 高亮分派集中在此，脚注定义文末统一渲染 |
| `src/features/export/docx/builder.ts` | DOCX 后端（实现 `Renderer`；标题写 `outlineLevel` 供 Word 导航窗格） |
| `src/features/export/docx/list.ts` | Word 真列表编号：有序/无序各一套 `numbering` 定义（0~8 级）；`listNumbering()` 把 `ListItemMarker` 映射成段落编号，`start≠1` 时内联单独定义 |
| `src/features/export/pdf/render.ts` | PDF 后端（实现 `Renderer` → 打印 HTML，图片转 data URI，回传 `missing` 列表） |
| `src/features/export/pdf/export.ts` | 隐藏 BrowserWindow + `printToPDF`（`generateDocumentOutline`）；`loadFile` 超时 / `did-fail-load` 保护，临时目录纳入 `finally` 清理 |
| `src/features/export/epub/render.ts` | EPUB 章节后端（实现 `Renderer` → XHTML；图片引用 `OEBPS/images` 相对路径，`EPUB_IMAGE_FORMATS` 声明支持格式） |
| `src/features/export/epub/links.ts` | 提取 `[[笔记]]` / `![[笔记]]` / `[文字](笔记.md)` 链接；`removeNoteEmbeds()` 剔除笔记嵌入节点 |
| `src/features/export/epub/package.ts` | EPUB 3 打包：mimetype / container.xml / content.opf / nav.xhtml / toc.ncx / style.css（fflate，纯函数） |
| `src/features/export/epub/build.ts` | EPUB 导出流水线：按链接顺序递归收集子笔记（visited 去重防环）→ 逐章渲染 → 打包 |
| `src/core/save.ts` | 保存：统一入口 `saveExport`（Vault 相对 / 本地绝对 / 系统另存为）；目录逐级创建、同名覆盖或加序号；本地文件异步写入 |
| `src/features/wiki/index.ts` | 注册对话视图、`open-llm-chat` / 「回滚最近一次 Wiki 指令」（id 仍为 `rollback-last-ingest`）命令与功能区图标；回滚时额外用 `restoreArchivedNotes()` 把 `moved` 里的素材从 legacy 搬回 raw |
| `src/features/wiki/settings-card.ts` | 「Wiki 维护」主设置卡片（服务商 + API Key + 全局设置（含 Wiki 根目录/标签/斜杠命令入口）+ ACP 运行时） || `src/features/wiki/ui/advanced-settings-modal.ts` | 高级设置二级弹窗（协议/地址/模型/采样/系统提示词） |
| `src/features/wiki/ui/slash-command-modal.ts` | 全局设置里的斜杠命令二级弹窗：排序复用 `SortableList`（不再自带 dragover/FLIP，整行可拖、眼睛按钮用 `ignoreSelector` 排除），右侧眼睛切换显示/隐藏、全部显示/恢复默认；**只固定外框**（`.obplugin-slash-modal` 设 width/height，列表不要改成 `flex:1` 撑满滚动），**关闭即保存**（`onClose` → `persist()` 静默写入 `llm.slashCommands`，无取消/保存按钮，不在 `save()` 里再 `close()` 以免递归） |
| `src/features/wiki/runtime/agent.ts` | ACP 运行时纯逻辑：运行时目录、平台资源、镜像地址、Node/dsh 配置、环境变量构建 |
| `src/features/wiki/runtime/download.ts` | 分块下载器：重定向、镜像回退、进度回调、取消 |
| `src/features/wiki/runtime/` | 运行时管理：`node` Node 抽象 / 路径助手 / 解压校验，`detect` 三来源状态检测（官方 dsh.cmd → 系统 PATH → 自装），`install` 下载与镜像回退 / npm 安装 / 卸载，`launch` 启动参数与握手测试；`runtime.ts` 只 re-export 保持旧 import 路径 |
| `src/features/wiki/llm/cli/stream.ts` | CLI stream-json 解析（JSONL 拆行、Claude/Codex 文本提取），供后续非 ACP 运行时 |
| `src/features/wiki/llm/presets.ts` | 服务商预设（默认 DeepSeek `deepseek-flash`）与旧配置推断 |
| `src/features/wiki/llm/health.ts` | 设置面板「保存并测试」的最小连接测试 |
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
| `src/features/wiki/logic/scaffold.ts` | `/init`：按配置目录（默认 raw/wiki/drafts/legacy）创建目录 + index.md + log.md（幂等） |
| `src/features/wiki/logic/indexgen.ts` | 由页面列表生成分组索引（按目录，支持 baseDir） |
| `src/features/wiki/logic/log.ts` | 操作日志格式化与追加 |
| `src/features/wiki/logic/ingest.ts` | 解析 AI JSON（含 `action: create/update/append`）、页面路径校验（越界/重复拒绝）、标签规范化；长文分段（`splitIngestContent`）与同路径合并（`mergeIngestPages`）；解析失败附带原文片段与截断提示；`buildAgentIngestPrompt`（ACP 直写提示词）与 `diffPageSnapshots`（前后快照对比） |
| `src/features/wiki/logic/archive.ts` | 会话归档：总结提示词、归档文件名、归档笔记正文、对话记录整理 |
| `src/features/wiki/logic/explore.ts` | `/explore` 纯逻辑：选题提示词（随机时从已有 Wiki 页面延伸并避重 drafts 标题，`formatWikiTopics` 去重/截断候选清单）、正文/问答解析（每轮 ≤3 题）、复盘段落渲染与幂等写回（锚点 `<!-- obplugin:explore-review -->`）、会话元数据校验与克隆 |
| `src/features/wiki/logic/lint.ts` | 断链 / 缺标题 / 重复标题 / 空页面 / 标签非法与重复 / frontmatter 属性链接检查与报告 |
| `src/features/wiki/logic/lint-agent.ts` | `/lint` 全局体检：提示词（全量目录 + 问题页优先的正文节选，4.5 万字符预算）、JSON 解析（pages / delete）、路径与删除目标校验（纯函数） |
| `src/features/wiki/logic/query.ts` | 按查询词与标签打分、字符预算内拼上下文 |
| `src/features/wiki/commands/` | 斜杠命令**一文件一命令**：`ingest.ts` / `explore.ts` / `query.ts` / `lint.ts` / `init.ts` 各自持有提示词、执行流程与结果渲染，`index.ts` 的 `COMMAND_RUNNERS` 负责分派；命令通过 `host: LlmChatView` 使用 store/wiki/渲染/状态行/保存等宿主能力，view 只做会话准备与调用。新增命令：在 `commands/` 加文件 → `index.ts` 注册 runner → `logic/slash.ts` 补元数据，不要再往 view 里堆 `if (command.name === ...)` |
| `src/features/wiki/logic/slash.ts` | `/ingest` `/explore` `/query` `/lint` `/init` 解析与提示（默认顺序即此序，旧默认顺序会自动迁移、用户自定义排序不动；`/ingest` 不带参数 = 批量 raw，`/explore` 不带参数 = 随机选题，`/init` 排在最后）；`SLASH_COMMANDS` 是元数据基准，`visibleSlashCommands` / `normalizeSlashCommandPrefs` / `slashCommandSummary` 负责按用户偏好过滤排序，`prefsFromRows` 把弹窗行（顺序+显隐）组装成偏好供关闭即保存复用 |
| `src/features/wiki/logic/tags.ts` | 标签规范化、frontmatter tags 解析/写入/重命名/删除、frontmatter 属性链接识别与按属性名删除（`findFrontmatterLinks` / `removeFrontmatterKeys` / `stripAuthorLinks`）、tags.md 索引（纯函数） |
| `src/features/wiki/logic/todo.ts` | ACP plan → `todo.md`，保留手动段落 |
| `src/features/wiki/ui/wiki-service.ts` | Wiki 的 Vault adapter 实现：目录、页面列表（frontmatter + 正文 + 标签）、页面快照、raw 素材列表、写页面、移到 legacy、索引与 tags.md、标签批量改写、日志、待办；`lint(pages?)` 一次读盘返回 issues + pages，`cleanAuthorLinks(pages?)` 扫 wiki/raw/legacy 清掉作者属性链接并返回清理后的页面 |
| `src/features/wiki/ui/llm-chat-view.ts` | 右侧栏对话视图：流式渲染、执行中状态行（启动代理/工具/秒数）、用户消息右上角的时间标签（`YYYY-MM-DD HH:mm`）、停止/取消（`streaming` 与 `ingesting` 共用发送按钮：流式走 `stop()`，斜杠指令走 `cancelTask()`）/重新生成/复制/插入、@笔记上下文、会话落盘、会话级后端下拉（下一条消息生效）、斜杠命令分派（实现见 `commands/`）；`/explore` 消息的右键菜单由 `commands/explore.ts` 提供；`ChatMessage.explore` 随会话落盘、ingest/lint/init 通用前后快照与确定性清理 author 属性链接 |
| `src/features/wiki/ui/chat-utils.ts` | 对话视图抽出的纯函数（噪声过滤、diff 统计、会话快照、改动标记、消息时间标签 `formatMessageTime`、取消哨兵 `TaskCancelledError` / `isTaskCancelled`），不依赖 obsidian，可单测 |
| `src/features/wiki/ui/modals.ts` | 文本输入 / 二次确认 / 笔记选择 / 危险操作确认（`ApprovalModal`）/ 差异查看（`DiffModal`：逐行红绿高亮）/ `QuestionsModal`（ask 提问与 grill me 作答的多行输入）弹窗 |
| `src/core/settings/config.ts` | 设置结构、默认值、`schemaVersion`、迁移与深合并 |
| `src/core/settings/template.ts` | 面板模板壳：hero + 拼接各 feature 的 `settingsCard()` |
| `src/core/settings/update.ts` | 版本检查网络层（4 源并发、8s 超时、取最大值、版本比较含预发布） |
| `src/core/settings/tab.ts` | Alpine state 与 `ObPluginSettingTab` |
| `src/core/settings/index.ts` | re-export 设置模块，统一对外入口 |
| `src/core/updater.ts` | 下载 + 校验 + 原子写入/回滚（回滚失败会在错误里提示可能处于混合状态）+ 插件级热重载 |
| `scripts/release.mjs` | 发版全流程（双远端预检、分步进度、失败续跑提示、CDN purge） |
| `scripts/deploy.mjs` | 本地部署到 Vault |
| `tests/` | vitest 单元测试：设置迁移、版本检查、图片元信息/解析、共享遍历层（含高亮/注释/HTML）、DOCX 列表编号与行内格式（解包产物断言）、EPUB 章节渲染/目录嵌套/链接递归与 zip 结构、LLM（SSE / 上下文 / 会话 / 协议）、ACP（启动参数、JSON-RPC 传输、客户端流式与反向请求）、diff、Wiki（路径/初始化/ingest/lint/索引/检索/日志/待办/斜杠命令/标签与 frontmatter/explore 短篇与问答复盘）、保存路径工具、纯函数（LLM 数值夹紧/对话工具/直连 ingest 提示词）、Zip Slip 条目校验；`tests/mocks/obsidian.ts` 是运行时替身，`tests/pack-docx.ts` 负责解包 DOCX 产物 |
| `vitest.config.ts` | 测试配置（`obsidian` alias 指向替身，Node 环境） |
| `.github/workflows/ci.yml` | CI：`npm ci` → `npm run build` → `npm test` |

## 5. 验证方式

- `npm test` 覆盖纯逻辑：设置迁移（含服务商预设推断、功能停用列表与 `isFeatureEnabled`）、版本比较与多源取最大、图片头部解析、共享遍历层（列表/表格/脚注/缺失图片/高亮/注释/HTML）、DOCX 列表编号与行内格式（用 `fflate` 解包产物断言 `numbering.xml`、`numPr`、`w:highlight`）、EPUB（章节 XHTML、目录嵌套、链接递归去重、mimetype 顺序与不压缩、opf/nav/ncx 结构）、LLM（SSE 增量解析、上下文裁剪、会话快照与分支、两种协议的请求体/流式事件/usage 与 HTTP 错误、状态条统计）、ACP（启动参数、JSON-RPC 请求/通知/超时/关闭、客户端流式与 fs/权限反向请求）、行级 diff、Wiki（路径安全、初始化幂等、ingest JSON 校验、Wiki 指令快照对比与 ACP 直写提示词、快照路径、lint（含 frontmatter 属性链接）、索引分组、检索预算、日志、待办、斜杠命令与显示偏好规整/过滤/排序、会话归档、标签规范化与 frontmatter 读写、explore 选题/解析/问答上限/复盘幂等写回与会话元数据往返、样式设置校验层（缺字段补默认、slider 范围纠正、class-select allowEmpty、未知类型宽容保留）、整体配色方案（「整体配色」下拉识别、快照全等回显、方案选项前缀往返、坏数据 / 重复 id 过滤、方案文件存储（list / write / remove / 一次性迁移、坏文件与非法 id 跳过、id 以文件名为准）；渲染与变量下发靠实机验收））、保存路径工具、LLM 数值夹紧、对话纯函数与直连 ingest 提示词、压缩包路径校验；渲染视觉与 Electron 打印仍需实机验证- 改完必须 `npm run build` + `npm test` 通过，再在 Obsidian 里实际导出 DOCX / PDF / EPUB 验证（重点：WebP/SVG、任务列表、脚注、表格、多级目录自动创建、EPUB 在阅读器中的目录跳转）
- LLM 面板需实机验证：主设置卡片选 DeepSeek、粘贴 Key、点「保存并测试」能连通；高级设置弹窗改参数后主卡片同步；填写 Key / Base URL 后能流式输出（滚动到旧消息时不再被强制拉回底部，滚回底部后恢复跟随）、停止按钮生效、重新生成/复制/插入可用、`@[[笔记]]` 能带入内容、会话在重开面板后仍在；状态条在直连下能显示 tok/s、缓存命中率与上下文百分比，ACP 下中间项显示「耗时 Ns」；点归档图标能生成 `<wikiRoot>/raw/会话总结-*.md`、删除旧会话并新建带归档附件的会话，总结失败时旧会话保留；`/ingest` 结果里的 `[[Wiki 页面]]` 可点击并在主窗口打开；`/explore` 生成短篇后自动在主窗口打开 drafts 文件（文件名只有日期，如 `20261209-潮汐.md`），生成过程中状态行显示「已收到 N 字」且秒数不归零，**对话里只显示一行短篇链接 + 右键提示、不显示全文**（旧会话重开后也自动压缩）、后续追问从文件读正文、不带参数时选题落在已有 Wiki 页面范围内（Wiki 全空时才自由随机）、消息显示「问答 N 轮」徽标，右键 ask 输入疑问能得到逐题解答，右键 grill me 得到 ≤3 道题并作答后有点评，右键写回短篇后复盘段落出现在文件末尾且重复写回不会重复，重开面板后右键菜单仍可用；设置卡片「全局设置 → 斜杠命令 → 管理」能打开二级弹窗，拖拽左侧手柄时目标行提前让位并平滑过渡、点右侧眼睛隐藏后保存，主卡片摘要随之更新，对话输入 `/` 的补全菜单按新顺序显示且隐藏项不出现，手动输入被隐藏的命令仍可执行
- ACP 需桌面端实机验证：运行时列表能分别安装 Claude Code（约 239MB，带百分比进度）与 DeepSeek Harness（便携 Node + npm）；「测试」能完成握手（dsh 会发最小真实请求）；启用后对话能流式输出，发送后立刻出现「正在启动 ACP 代理（Ns）」状态行并随工具调用更新；`fs/write_text_file` 与终端命令直接执行、不再弹窗；`llm-audit.jsonl` 有写入与命令记录；plan 更新写入 `<wikiRoot>/todo.md`；代理异常时错误里能看到 stderr 尾部；ACP 后端下 `/explore`、`/lint`、归档这类一次性取文本任务不出现工具调用、不弹权限弹窗、代理不会自己写文件（纯文本任务），状态行只随字数增长
- Wiki 需实机验证：`/init` 创建 raw/wiki/drafts/legacy 与索引、把素材放进 raw 后 `/ingest` 能批量写入页面并更新 index/log/tags.md、长笔记在状态行显示「整理片段 i/N」且不再因输出截断失败、已有页面会被 `update/append` 而不是重复创建、成功后源文件移到 `legacy/YYYY-MM/`、失败保留在 raw 且对话里能看到原文片段与失败原因、`/query` 能引用 Wiki 内容、`/lint` 先输出本地断链/空页/标签/属性链接问题，再由 AI 从整体结构出发更新页面，author 属性里的 `[[wiki 链接]]` 被自动删除、关系图谱不再出现孤立作者节点；AI 计划删除页面时会弹出清单二次确认，确认后页面被删除并重建索引；指令执行中点停止按钮能立即中断（状态行显示「正在取消…」，结果记为「已停止」并保留快照可回滚）；回滚一次带归档的 ingest 后，页面恢复且素材从 legacy 搬回 raw；关闭自动打标签后 `/ingest` 不再写 tags；改 `wikiRoot` 后路径跟着变化
- ACP 直写 ingest 需实机验证：切到 ACP 后端后 `/ingest` 不再把笔记正文塞进提示词，状态行能看到代理读取 / 写入工具；写文件与终端命令都直接执行、不再弹窗（审计里 ingest 期间的写入标注「ingest 自动允许」）；完成后按实际文件变化列出页面，未写入任何页面时报错且源笔记留在 raw；Vault 是 Git 仓库时 ingest / lint / init 执行前后各生成一次快照，命令「回滚最近一次 Wiki 指令」能恢复页面并删除新建页面（不做 hard reset），非 Git 仓库时指令正常执行但无快照记录
- 样式设置需实机验证：设置卡片「管理样式设置」与命令面板「打开样式设置」都能打开弹窗，「在侧边栏打开样式设置」能常驻侧栏且与弹窗同步；启用带 `@settings` 的主题 / CSS 片段后能列出分组与控件，搜索与标题折叠生效；改颜色（含 8 种格式 / alt-format / 双主题 / color-gradient）、文本、数字与滑块后主窗口立即变化、**拖动滑块期间 Obsidian 不卡顿**，重启后仍保留；`addCommand: true` 的 class-toggle 在命令面板可切换；导入 JSON / 导出 JSON 可用；「管理样式设置」打开的弹窗为单列配置（无最大化按钮）、点开时窗口立刻出现、列表随后一帧填满（不应有几百毫秒空白或整体卡顿）、颜色色块首次点击才弹出取色器（面板出现在色块下方、完整可见、即时显形，不会被弹窗裁掉；拖动饱和度 / 色相 / 透明度跟手，hex 可输入，点「确定」落盘；透明 / 非法默认色的色块也能点开）（「界面 / 内容预览」两大块默认展开、两列紧凑参数网格、双主题色明暗左右并排、描述为 ⓘ 悬浮提示（悬停立刻出、多行、不残留；下拉框右侧的 ↺ 与下拉框同一行）、搜索时平铺结果且输入框不失焦）；首页第一块「整体配色」把主题内置配色与我的方案排在同一份列表里（我的在前、主题在后，行上有「主题 / 我的」标签），输入名字点「保存当前配色」能存成我的方案、行尾出现「当前」✓，主题某一行点「应用」只切「整体配色」这一个开关、点「存为我的」把当前整套存成 JSON 方案、我的方案点「删除」需点两次确认，在别处改任一设置后「当前」标记立刻消失（不需要重开面板），主题「整体配色」下拉末尾出现「🎨 名称」、选中后整套外观（文件夹颜色 / 开关 / body class）一起还原、动任意一项后下拉回落主题选项；保存的方案落成 `<vault>/.obsidian/plugins/obplugin/style-schemes/<id>.json`（不是 data.json），在两台机器各自保存不同方案、同步后两边都能看到（这是方案换文件存储的原因）；主题下拉里 `value: null` 的分组标题行不可选中；工具栏「预览」打开独立预览弹窗（真实 Markdown 渲染，主题原生样式含标题/高亮/callout/任务/代码/表格），改任意颜色项后预览与主窗口同步更新，关掉主弹窗时预览弹窗一并关闭，导出的 JSON 可被重新导入；停用功能后 body 上的 `css-settings-manager`、`#css-settings-manager` style 标签与 `.style-settings-ref` 探针被清理、页面恢复原样
- 需要端到端验证渲染链路时，可写临时脚本用 esbuild 打包后 node 运行（mock `ImageResolver` 即可，`--external:obsidian`），**用完删除，不要留在仓库**
