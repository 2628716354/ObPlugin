# 通用约定 / UI / 测试 / 发版

> 由 `AGENTS.md` 第 3 节拆出（2026-12-11），保留原始表述与理由。
> 维护规则：改对应功能代码的同一提交必须同步更新本文和 AGENTS.md 的摘要/索引；
> 只改代码不改文档视为未完成。以下是原文，按主题归类。

- **公共小工具只有一份实现，写之前先找**：异常文案 `core/errors.ts` 的 `errorMessage()`、日期格式化 `core/time.ts`、体积文案 `core/format.ts` 的 `formatFileSize()`、二次确认 `core/ui/confirm-modal.ts` 的 `confirmAction()`、逐级建目录 `core/vault-fs.ts`、设置行模板 `core/settings/setting-row.ts` 的 `settingRow()` 与 `escapeAttr()`。2026-12-12 全项目审计时发现 `errorMessage` 被内联 20 处、日期格式化各写 8 份、建目录循环 4 份、设置行 HTML 手写十几处——新增同类逻辑时直接复用，不要复制粘贴。2026-12-14 复查又清掉 5 处：wiki 自带的 `ConfirmModal`、`explore` 里的 `formatDateTime` 副本、`formatBytes` / `formatSize`、`errorMessageOf`、vault-switch 手写设置行。同一天第二轮继续清掉 6 类：`core/paths.ts`（路径斜杠归一化）、`core/frontmatter.ts`（frontmatter 拆分，wiki 与导出共用）、`core/escape.ts`（HTML / XML 转义三份合一）、`core/number.ts`（`clampNumber`）、`core/node-api.ts`（`NodeApi` / `nodeApi()` 从 wiki 运行时上提）、`core/ui/progress-notice.ts`（export / any-to-md / wiki 归档的长任务进度）。2026-12-15 再审一轮：补齐 `core/object.ts`（`isRecord` / `asRecord`）、`core/array.ts`（`stringArray` / `uniqueStrings`）、`core/id.ts`（`randomId`）、`core/paths.ts`（`safeDecodeUri` / `fileExtension`）、`core/vault-fs.ts`（`vaultBasePath`）、`core/settings/setting-row.ts`（`switchRow`）、`features/export/markdown/tree.ts`（`rewriteTextNodes`），并替换了各卡片 / 导出 / Wiki / AnyToMd / 样式设置里对应的本地副本
- **功能卡片的结构统一生成**：标题区 `featureCardHeader()`（`core/settings/feature-card.ts`），字段行 `settingRow()`；列表型区块（如运行时）用数据数组 + 渲染函数，不要为每个条目复制一段 HTML 再配一个一行转发方法
- **不要改 `manifest.id`**（现在是 `obplugin`）：改了等于新插件，用户需重装、原设置失效；`id` 只能小写字母、数字、`-`
- **浏览器支持策略 / 构建目标**：参考环境是 Obsidian 1.7+ / Electron 43（Chromium 150），桌面端按 Baseline 现成 API 直接用、**不加 polyfill**。`tsconfig` 用 `target ES2022` + `lib [DOM, ES2024]`、`esbuild.config.mjs` 用 `target es2022`（原 ES2020/es2018 会在类型检查阶段挡住 `toSorted` / `Promise.withResolvers` / `Error cause`）。代码已用这些现代 API；移动端 iOS 需 17.4+ 才支持 `Promise.withResolvers`，若要兼容更老移动端需单独 feature-detect，不要为了它整体降级 target。文本输入回车提交一律先判 `event.isComposing || event.keyCode === 229` 再执行（Safari 有 `compositionend` 早于确认 `Enter` 的事件顺序 bug，只判 `isComposing` 不够），否则中文选字时按回车会误保存 / 误发送。
- **按功能分目录**：`src/core/` 放插件级共享（`config` / `save` / `updater` / `settings` / `feature` 契约），`src/features/<功能>/` 自带 `index.ts`（注册命令/视图）、`settings-card.ts` 与业务子目录。新增功能实现 `FeatureModule` 并加入 `src/main.ts` 的 `features` 数组；`register()` 必须返回 `FeatureRegistration`，在 `dispose()` 里撤销命令/功能区图标并关闭自己的视图，这样设置面板的齿轮才能运行时启停；业务代码不要堆回 `main.ts`，卡片也不要加回 `core/settings/template.ts`
- **版本检查必须并发读全部源、取最大版本号**，不能「第一个源成功就返回」：jsDelivr 对 `@main/manifest.json` 有约 12 小时 CDN 缓存（带 `?t=` 也绕不过）。发版脚本每次发布后 purge 三路径：文件 + `@main/` 目录 + 当前 commit
- **LLM 快速配置**：主卡片只展示服务商预设与 API Key，默认 DeepSeek（`deepseek-flash`，OpenAI 兼容协议）。密钥按预设独立存在 `llm.keys`，`openai.apiKey` / `anthropic.apiKey` 只是当前生效密钥的同步副本。Wiki 根目录与自动打标签属于**全局配置**，常驻主卡片，不要塞回高级弹窗；协议 / 地址 / 模型 / 采样参数才进 `AdvancedSettingsModal`。旧配置没有 `preset` 时用 `inferPreset()` 按 baseUrl 推断，没有 `keys` 时把旧密钥迁到当前预设
- **ACP 运行时走独立目录**：`~/.obplugin/runtime/<id>`，不依赖系统 Node、不写进 Vault。`claude-code` 下载官方独立二进制（GitHub release + 国内镜像回退）；`deepseek-harness` 下载便携 Node 后 npm 安装 `@deepseek-ai/dsh`（`--profile acp`），npm 源优先 npmmirror。启动时自动注入当前服务商密钥（Claude 走 `ANTHROPIC_BASE_URL`，DeepSeek 走 `https://api.deepseek.com/anthropic`；dsh 用 `DEEPSEEK_API_KEY`），界面不暴露 command/args/env
- **运行时下载必须可观测**：用 Node `https` 分块下载并显示百分比/已下载 MB，支持取消；不要退回 `requestUrl`（拿不到进度）。镜像列表在 `src/features/wiki/runtime/agent.ts`，下载器在 `download.ts`
- **双传输**：ACP 走 `src/features/wiki/llm/acp/`；CLI stream-json 解析在 `src/features/wiki/llm/cli/stream.ts`（供后续 Codex/Gemini/Qwen）。对话层只应依赖统一的启动配置，不要把传输细节写回 UI
- **拖拽排序统一用 `src/core/ui/sortable-list.ts`**（斜杠命令弹窗 + 功能管理齿轮菜单都复用）：Pointer Events + 纯 `transform` 预览，松手才重排一次 DOM。禁止在 `dragover` / `pointermove` 高频回调里 `insertBefore`、`getBoundingClientRect` 或跑 FLIP DOM 动画——历史上 HTML5 DnD + FLIP 让弹窗拖拽严重卡顿；列表容器也不要改成 `flex:1` 撑满滚动。**事件必须委托到 `document` 的捕获阶段**（`pointerdown` 里用 `closest(handleSelector)` 认手柄、`ignoreSelector` 先排除），**不要逐个绑在手柄上**：手柄只是一个小图标，指针一离开（或 `setPointerCapture` 没拿到）就再也收不到 `pointermove`，表现是「完全拖不动」（2026-12-10 斜杠命令弹窗实测，功能管理菜单当时只是碰巧能用）；委托之后行重建也无需补绑，不必再上 `MutationObserver`——`refresh()` 仍在但只用于让调用方表达「行换过了」，不要再往里加补绑逻辑。弹窗里整行都可起拖（行本身带 `.obplugin-sort-row`），行内按钮用 `ignoreSelector` 排除。新列表只需给行加 `data-sort-key` + `.obplugin-sort-row`、手柄加 `.obplugin-sort-handle`。拖拽手柄**不要写 `aria-label`**：Obsidian 会据此生成悬浮提示，指针捕获后 tooltip 会钉在原地；无障碍名称改用 `.obplugin-sr-only` 隐藏文本
- **功能顺序是插件级设置** `featureOrder: string[]`（schema 16）：齿轮菜单与设置卡片共用 `orderFeatures()` 排序，未知 id 追加在末尾；新增功能不用迁移。拖动牙齿轮菜单时**立即重排** `data-feature-id` 对应的卡片 DOM（只移动节点、不重建，保留 Alpine 绑定与开关状态），下次打开也按该顺序生成。它只影响显示顺序，不改命令注册 / 功能区图标顺序
- **功能启停**：`disabledFeatures: string[]`（schema 11）记录停用 id，不在列表即启用，新增功能默认开启；`main.setFeatureEnabled(id, enabled)` 保存后立即注册/`dispose()`，无需重载插件。Obsidian 的 `registerView` 无法注销，视图只在首次启用时注册一次，停用时移除命令/功能区图标并 detach 已打开的面板
- **面板一打开 / 一关闭就自动弹提示要抑制**：新插入的元素如果正好压在静止不动的指针下，浏览器会补发 `pointerover`；点击按钮、开合弹窗后浏览器还会把焦点还给某个元素并触发 `focusin`——两种都长得像「没悬停却自己弹出来」（v1.41.5~v1.41.8 反复踩）。`tooltip.ts` 现在两道闸：① 文档级记录 `pointermove`，**只有元素挂载之后指针真的动过**才允许指针触发；② `focusin` 只认 `keydown` 里的 Tab 导航（`pointerdown` 会把标记清掉），弹窗开关导致的焦点归还不弹
- **卡片标题区统一走 `featureCardHeader()`**（`core/settings/feature-card.ts`）：标题 + 齿轮同一行，卡片级补充说明放到描述行最前面的 `?` 上。别再把 `?` 夹在标题和齿轮之间——那样每张卡片的标题行宽度/高度都不一样（v1.41.5 用户反馈要求统一成通用组件）。齿轮的悬浮提示**不能写死一句「命令与图标」**：在 `tab.ts` 的 `refreshCapabilityTips()` 里按该功能实际注册数生成「命令 2 · 图标 1（隐藏 1）」，能力弹窗改完通过回调刷新
- **设置面板的交互状态按卡片分片**（`core/settings/state/`）：`tab.ts` 只剩面板壳（模板、浮层关闭、齿轮提示），字段与动作按卡片分到 `update` / `export` / `llm` / `runtime` / `features`，由 `index.ts` 用展开拼成 `SettingsState`，跨分片的装配（`autoCheck` 监听、`SortableList`、首次 `refreshRuntimes()`）只放在 `index.ts` 的 `init()`。新增卡片或设置项就在对应分片加字段，不要再往 `tab.ts` 里堆；分片方法用 `this: 分片接口` 声明，Alpine 调用时 `this` 是拼好的整份状态（所以可以跨分片调 `this.refreshRuntimes()` / `this.vaultSwitchStatus`）
- **会变的提示文案用惰性内容**：`attachTooltip(el, () => ...)` 在显示那一刻才求值。面板渲染时先算一次「命令 2、图标 1」这类数量会过期（样式设置的「切换样式：xxx」要等 CSS 解析完才注册），静态算出来的数字和命令面板对不上（v1.41.6 踩过）
- **HTML 属性里的多行提示用真实换行，不要写 `&#10;`**：`data-tip` 是被 `dataset.tip` 取出来当文本用的，`&#10;` 不会解码，会原样显示成 `&#10;`（v1.41.5 的卡片 `?` 提示踩过）
- **悬浮提示挂在专门的图标上，不要挂在输入框 / 整行上**：把 `attachTooltip` 绑在 `<input>` 上时，用户一点进输入框旁边的空白就会弹出一大块文字，正好盖住输入内容和下面的列表（v1.41.1 命令管理弹窗实测）。说明统一用行首的 ⓘ（`addInfoIcon()` + `prepend`），触发区只有图标本身；**提示内容必须逐行不同**（放命令 id / 图标 id / 该行特有的约束），每行复制同一段通用说明等于没有信息（v1.41.4 用户反馈），通用规则写在弹窗顶部的说明里
- **弹窗里自绘画布 / 网格要给 `button` 显式高度**：宿主给 `button` 设了固定高度，自定义的「图标 + 名字」格子不写 `height: auto` 会被裁掉下半截（v1.41.4 图标选择器只看到图标、看不到名字）；网格还要 `grid-auto-rows: max-content; align-content: start`，否则搜索结果只有一两行时行高会被 stretch 撑满整个弹窗
- **让用户选图标时给带预览的选择器，不要让人手填图标名**：`core/settings/icon-picker-modal.ts` 用 `getIconIds()` 铺网格（每个格子画真实图标 + 名字，当前项高亮、可搜索、回车选第一个、「恢复默认图标」），纯逻辑（去 `lucide-` 前缀去重、分词过滤、240 条上限）在 `core/icons.ts`。手填图标名的方案要么拼错、要么名字看起来一样但画出来完全不同
- **功能注册的命令 / 功能区图标可在卡片齿轮里改**（`capabilities`，schema 20）：`main.createHost(featureId)` 把 `addCommand` / `addRibbonIcon` 转给 `core/capability-registry.ts`，按 `settings.capabilities[featureId][key]`（`hidden` / `label` / `icon`）决定挂载与显示名。key 固定为 `command:<命令 id>` / `ribbon:<默认标题>`（同标题追加 `#2`），所以改名不丢偏好、命令 id 不变、隐藏后再显示原快捷键仍有效；改名或换图标用 `removeCommand` + 重挂实现（功能区图标会排到功能区末尾，可接受）。**功能区被隐藏时 `addRibbonIcon` 必须返回脱管占位元素**（功能会把它当图标元素调 `remove()`），不能返回 null；功能停用要额外 `clearFeature()` 兜底——功能自己的 `dispose()` 只认注册那一刻的元素，用户中途切过显隐后那个引用已经失效；功能主动撤销命令（样式设置的 class-toggle）必须走 `registry.removeCommand()`，否则弹窗里会留下「幽灵命令」，点「显示」还能把它复活。新增功能的命令 / 图标一律走 `FeatureHost`，不要直接调插件实例
- **`Plugin.addCommand` 会就地改写命令对象**：Obsidian 实现是 `command.id = "obplugin:" + id`、`command.name = "★ ObPlugin: " + name` 后再注册，而 `Plugin.removeCommand(commandId)` 只接受**未加前缀**的 id（见 `obsidian.d.ts` 注释）。所以撤销命令必须用注册前的原始 id、重挂载必须传副本：直接拿被改写过的 `command.id` 去 `removeCommand` 只会删一个不存在的命令，再把同一个对象 `addCommand` 一次就会变成 `obplugin:obplugin:…`，命令面板里出现**两条同名命令**（v1.41.0 的「快速切换仓库（原地切换）」重复就是这么来的）。历史上的 `dispose()` 里 `plugin.removeCommand(command.id)` 其实一直删不掉，只是插件卸载时 Obsidian 自己登记的清理兜住了；`CapabilityRegistry` 现在自己记 `commandId`（未加前缀）并只传副本进 `addCommand`，所以功能的 `dispose()` 也真正生效了
- **设置面板浮层不要只靠 `document` 点击事件关闭**：Obsidian 设置面板会拦截 / 停止事件传播，只监听 `document`（哪怕捕获阶段）也可能收不到，表现为「点其它区域浮层不消失」。齿轮功能菜单的固定做法是四重关闭：透明背板 `.obplugin-feature-backdrop`（`position:fixed; inset:0`，z-index 低于菜单）+ `window` 捕获阶段 `pointerdown` + Esc + 窗口失焦；背板不依赖事件传播顺序，是兜底，不要为了「简化」只留 `document` 监听。
- **设置项的空值语义要显式，不能静默回填默认值**：不要写 `value || default` 把用户清空的输入改回默认值，否则用户无法表达「空」。`wikiRoot` 留空 = Vault 根目录（见 `docs/wiki-notes.md`）；数值设置的空串按 `core/settings/llm-fields.ts` 保持原值。输入框保存时只 `trim()`，不替用户填值。
- **宁可不渲染效果，也绝不丢文本**：未支持的语法必须走 `fallbackText` / 原文兜底，不能因为「渲染不出来」就整块跳过节点。`==**粗**==` 这类跨行内节点的写法宁可不加高亮也要保留文字（`splitHighlight` 的行为已被测试锁住）
- **所有悬浮提示统一走基层组件 `src/core/ui/tooltip.ts`**：静态模板（`buildTemplate()`、各功能 `settingsCard()`）写 `data-tip`，渲染后由 `enhanceTooltips(root)` 统一接管；JS 创建的控件用 `attachTooltip(el, text | string[])`（重复调用只更新文案，动态状态条直接再调一次即可）；ⓘ 图标用 `addInfoIcon()`。**禁止**再用 `setTooltip` / 原生 `title` / 用 `aria-label` 充当提示（它们要悬停约 1 秒才出，`aria-label` 还会让 Obsidian 再叠一层会残留的提示）；图标按钮的无障碍名称用 `.obplugin-sr-only` 隐藏文本，提示节点自带 `aria-describedby`。提示节点挂在 `document.body`、每窗口共用一个，`display` 同步显隐，弹窗 / 视图关闭时 `hideTooltip(doc)`。**提示必须可 hover（WCAG 1.4.13）**：`styles.css` 里 `.obplugin-tooltip` 用 `position:fixed` + `z-index:10050`（place() 写的是视口坐标，没有 fixed 会堆在 body 末尾），且**不要写 `pointer-events:none`**；`tooltip.ts` 的 `pointerout` 委托在鼠标从锚点移进提示本身（及在提示内部移动）时不收起，只有真正离开才 hide——放大工具用户要能把鼠标移上去读完文字，别为了「不挡点击」把它改回穿透。
- **折叠头必须键盘可达**：`panel.ts` 的 scope / group 折叠头是 `div`，`wireCollapseHead()` 统一补 `role="button"` + `tabIndex=0` + `aria-expanded` + `aria-controls`（指向 body 的稳定唯一 id）和 Enter/Space 键处理，`apply()` 里同步 `aria-expanded`；CSS 给 `.obplugin-scope-head:focus-visible` / `.obplugin-scope-group-head:focus-visible` 加焦点轮廓。折叠机制本身仍是 `.is-collapsed` class，不要改成 `<details>` / `hidden="until-found"`（会牵动已修好的性能与滚动条行为）。
- **UI 美化走「克制精修」，不要套 `frontend-design` 技能的大胆视觉**：插件嵌在 Obsidian 里必须融入宿主主题，不能自带字体 / 渐变网格 / 噪点纹理 / 大色块 / 非对称布局（换主题就崩，且重动效会踩性能坑）。允许且已做的精修：全局焦点语言（`.obplugin-btn` / `.obplugin-icon-btn` / `.obplugin-gear` / `.obplugin-help` / `.obplugin-dropdown-*` / `.obplugin-sort-handle` / 开关滑块统一 `:focus-visible` 的 2px accent 轮廓，鼠标点击不显示）、按压手感（`:active` 用 `transform: translateY(1px)` 合成层，不触发重排）、下拉菜单 120ms 淡入（带 `prefers-reduced-motion` 兜底）、ⓘ 与 `?` 图标用普通指针（`cursor: pointer`，不要 `cursor: help`：提示触发器本身已经是图标，再变问号光标是多余的噪音；v1.41.3 用户反馈）。这些都是纯 CSS + 主题变量、零 JS 开销；别为了"更酷"改成重型动画或引入字体资源。v1.40.12 把这套语言推广到全插件：卡片 hover 提亮边框、对话面板所有图标/列表项统一 `:focus-visible` + `:active`（圆形按钮 `scale(0.92)`、列表项背景）、消息 160ms 淡入（带 `prefers-reduced-motion`）、composer 输入框 `:focus-within` 强调整卡边框、空状态（chat/scope/palette）统一留白与文字层级、palette 行 hover、色块/还原按钮焦点与按压、取色面板淡入。动画一律 ≤160ms + `translate/scale/opacity`（合成层，不触发重排），且都要 `prefers-reduced-motion` 兜底。
- **设置面板不迁移 `getSettingDefinitions()`**（`@since 1.13.0`）：用它要把 `minAppVersion` 提到 1.13、直接拒绝 1.7~1.12 用户，且原生控件不支持现有卡片布局。除非用户明确要求，不要重做设置 UI
- **桌面端专有 API 一律走 `getNodeRequire()` 守卫**：统一从 `src/core/node.ts` 导入，不要在各模块重写；拿不到 Node 就抛「仅桌面端支持 / 可用」，不要裸 `require("fs")` 在移动端直接崩
- **落盘必须区分「文件不存在」与「读取失败」**：读失败要抛错而不是当空内容覆盖（`log.md` / `todo.md` 曾被静默清空）；会话写入走串行队列且失败要提示用户
- **ACP 写入与运行时解压必须校验路径**：代理写文件拒绝含 `..` 的目标；压缩包条目名经 `isSafeArchiveEntry()` 校验，防 Zip Slip 写到 Vault
- **共用实现只留一份**：PDF / EPUB 的 HTML 渲染走 `features/export/render/html.ts`（只注入图片 src 与 class），LLM 数值夹紧走 `core/settings/llm-fields.ts`（空串不算 0），运行时实现按 `runtime/{node,detect,install,launch}.ts` 分层、`runtime.ts` 仅作门面 re-export
- **测试链固定为 `vitest@^3.2.7` + `vite@^6`**：本机默认 Node 22.20（nvm 管理，可切回 18/20），CI 用 Node 20（不要为了单个 API 升到 22）。**`Promise.withResolvers` 只有 Node 22+ / iOS 17.4+ 才有**：`src/features/wiki/llm/acp/client.ts` 用局部 `newGate()` 做特征检测降级（不改全局原型、不降构建目标），`tests/acp-client.test.ts` 会临时删掉该 API 验证这条路径；直接写 `Promise.withResolvers()` 会让 CI 的「单元测试」步骤全红（v1.40.9~v1.40.13 期间就是这么挂的）。`vite` 必须显式写进 devDependencies 钉 `^6`，否则 npm 会把 vitest 的 vite 依赖解析到 7，在 Node 18 下 `npm test` 直接 `ERR_REQUIRE_ESM` 启动失败；钉 vite 6 可让测试在 Node 18/20/22 都能跑。vitest 4 要求 Node ≥20，vitest 5 要求 ≥22.12 且拉 vite 8 + esbuild 0.28（与构建链 `esbuild ^0.24` 冲突）。升级 vitest 前先确认所有环境 Node ≥20，并同步 CI `node-version`，再重跑构建与全部测试
- **测试替身要跟着源码的 `obsidian` 导入一起长**：`tests/mocks/obsidian.ts` 只实现被测代码用到的成员，但模块里的 `import { setIcon } from "obsidian"` 在 **import 阶段**就要解析到同名导出——新组件一旦被测试间接引入（例如 `core/ui/clipboard.ts` → `core/ui/tooltip.ts` → `setIcon`），替身缺这个成员会让整个测试文件在加载时就挂，而不是某条用例失败。补成员写空实现即可，别为了「更真实」把 DOM 塞进 Node 环境。
- **EPUB 打包约束**：用 `fflate`（运行时依赖）在内存里组装；`mimetype` 必须是压缩包第一个条目且不压缩（level 0）；图片只接受 EPUB 核心格式 png/jpg/gif/svg（`EPUB_IMAGE_FORMATS`），WebP/BMP 按缺失提示处理；`![[某笔记]]` 在 EPUB 里作为章节收录，渲染前必须用 `removeNoteEmbeds()` 剔除对应的 wikiImage 节点，否则会误显示成图片缺失

## 第三方插件 / 宿主环境冲突（2026-12-11 排查）

- **Code Styler 的远程字体必然被 CSP 拦**：它的 `styles.css` 里有 `@font-face { src: url(https://raw.githubusercontent.com/romkatv/powerlevel10k-media/master/MesloLGS%20NF%20Regular.ttf) }`（`code-styler-nerdfont`，只用于代码块 external-reference 头部图标）。Obsidian 的 CSP 是 `font-src app: data:`，**远程字体从来没加载成功过**，只是每次启动报一条 CSP 红字 + 发一个注定失败的请求。注释掉这个 `@font-face` 是零视觉变化（图标本来就在走 menlo 兜底）。已在本仓库侧改过并留备份 `styles.css.bak-obplugin`；**Code Styler 更新会覆盖回原样，报错会回来**。
- **`about:srcdoc` sandbox 报错来自 `oz-clear-unused-images`**：控制台的 `Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set`，标签是 `plugin:oz-clear-unused-images:1`。它的 main.js 里既没有 `srcdoc` 也没有 `sandbox` 字样，是它在 Obsidian 自身的 sandbox iframe 里注入脚本被挡。属于该插件的实现问题，**外部改不了**，被挡的脚本不执行也不影响功能；只能忽略或停用那个插件。
- **排查顺序**：任何控制台红字先按 source 标签判断归属（`plugin:<id>` / `about:srcdoc` / `[obplugin]`），再 `grep` 源码 + `main.js` 确认文案是否来自当前版本。不要一看到红字就改自己的插件。

## 编辑器扩展（CodeMirror 6）

- **`@codemirror/view` / `@codemirror/state` 必须留在 esbuild 的 `external` 里**：Obsidian 自带一份 CodeMirror，并在插件运行时的 `require` 里按包名映射（`@codemirror/view` → 宿主内部实例）。一旦被 esbuild 打包进来，插件拿到的是**第二份** ViewPlugin / Decoration 类，`registerEditorExtension` 注册进去也不会被编辑器认出来，而且体积白涨一大截。类型解析用 `devDependencies` 里同名包即可（只取类型，`@codemirror/state` 在产物里不留 `require`）。
- **实时预览的表格是异步渲染的部件**（`.cm-table-widget > .table-wrapper > table`，先有 `.is-loading` 再补内容），插入 DOM 不一定伴随一次 CodeMirror `update`；只挂 `ViewPlugin.update` 会漏。`table-plus/live-preview.ts` 因此额外用一个只监听 `childList` 的 MutationObserver + rAF 合并重扫，并按配置签名跳过已套好的表（签名相同就不碰 DOM，否则会和 Obsidian 自己的重渲染来回抖动）。
- **在部件 DOM 上做增强属于「补丁」，不要接管**：Obsidian 的表格部件自带单元格拖选、行列拖拽与编辑态切换，插件只加 `colgroup` / 类名 / 内联对齐；光标进入表格时部件会换回 Markdown 源码，届时样式消失是预期行为，不要试图拦截。
- **滚动同步按窗格自己的容器来**：阅读视图是 `.markdown-preview-view`、实时预览是 `.cm-scroller`，标题定位统一用 `view.currentMode.getScroll()` 的行号（与 `metadataCache` 的 `position.start.line` 同坐标系），不要监听全局 `document` 的 scroll 再猜活动窗格。
- **窗格内嵌 UI（悬浮大纲）按窗格一份实例**：DOM 从 `view.contentEl.ownerDocument` 创建、容器用 `view.contentEl`（临时补定位类，销毁时摘掉），滚动 / 点击监听挂在窗格自己的元素上并随面板销毁回收。不要做成全局单例，也不要用 `document.querySelector` 找「当前窗格」的面板——分屏与弹窗窗口会各有一份。

## 悬浮大纲：滚动高亮与跳转（2026-12-13 踩坑链）

- **`getScroll()` 是近似行号，绝对不要加行容差**：曾为解决「标题贴顶读到上一行」加 `line + 1`，结果两个相邻标题（`### A` 下一行就是 `#### B`）时高亮会直接跳到 B，表现为「光标在 A、大纲选中 B」。严格按返回行号做二分即可；贴顶偏差交给跳转静默窗处理。
- **点目录跳转后必须短暂静默**：`applyScroll()` 会触发 scroll，事件里读到的仍是旧滚动位置，会立刻把刚点亮的项改回上一项（表现为第一次点击只跳转、高亮不动，再点一次才对）。跳转后设 320ms 静默窗，期间 `syncActive()` 直接返回；**不要**再加延迟重算去「校准」，它会在滚动位置有偏差时把刚点亮的项改回去。
- **阅读视图按 DOM 标题位置判断，但必须先把数量对齐**：`getScroll()` 在 callout / 引用这类嵌套块里只报外层块起始行，内层标题滚到顶部仍停在父级。预览全文已渲染，可直接量 `h1~h6` 的 `top`，但要排除 `.inline-title`、`.markdown-embed` 里的标题，跳过尺寸为 0 的隐藏标题（折叠 callout），阈值放宽到 ~48px（标题上方的 margin 会先滚出视口）；与大纲按「级别 + 顺序」对齐。**阅读视图会虚拟化**：滚出视野的章节可能根本不在 DOM 里（gogoga-outline 实测），此时渲染数少于大纲，按下标映射会整体错位，所以现在要求「过滤后渲染标题数 === 大纲条数」才走 DOM，否则退回 `getScroll()` 行号。嵌入笔记的标题已由 `.markdown-embed` 排除，不会成为退回行号模式的理由（2026-12-13 修正了早先「不要要求数量相等」的做法）。
- **折叠项不能 `display:none`**：面板宽度是 `max-content`，隐藏项用 `display:none` 会让「展开 / 收起全部」时面板宽度和悬停底色范围跳变。改用 `visibility:hidden + height:0 + overflow:hidden + pointer-events:none`，不占高度但仍参与宽度计算。
- **工具栏不能悬在面板上方留空隙**：工具栏绝对定位在列表上方时，底边必须与面板顶边贴齐；未固定时的展开态现在由 JS 维护 `.is-hover`（离开 180ms 才摘），指针跨工具栏 / 面板或短暂划出边界都不会闪断，**不要改回 CSS `:hover`**（`:hover` 在指针离开的同一帧就失效，来不及走宽限）。
- **折叠箭头要跟着层级缩进**：箭头 `left` 用 `calc(2px + var(--obplugin-toc-indent))`，与文字使用同一级别缩进，否则展开后所有箭头挤在一列，看不出父子关系。

## 悬浮大纲：面板让位与外观复刻（2026-12-13）

- **固定态用 contentEl 的 padding 给正文让位**：面板绝对定位在 `view.contentEl` 内，`left: 0` 落在 padding box 外沿；给 contentEl 加 `.obplugin-toc-reserve-left/right` + `--obplugin-toc-reserve`（实测面板宽度 + 16px 间隙），正文与行号自动右移，不会被透明面板压住。宽度必须实测（`getBoundingClientRect`），不要写死 `18rem`——长标题会被截断，短标题则让位过多。
- **展开宽度用 `max-content` 时，`min-width` 必须大于工具栏总宽**：原插件 min 6rem 是因为它的工具栏是窗口级 `position: fixed`；我们的工具栏在面板内，6rem 会让图标溢出面板底色，最后用 9rem。
- **复刻第三方插件外观先读它的 CSS 再动手**：这次反复返工基本都是凭感觉调数值。原插件固定态 `background: transparent`（不画卡片）、`top: 100px / bottom: 40px`（相对整个 leaf，含标题栏；换算到 `.view-content` 是 60px）、字号 0.7rem / 行高 1.5rem / 左右 1rem、工具栏图标 12px + `hover { transform: scale(1.2) }`。照着数值抄一遍，再只调它依赖宿主布局的部分。
- **改设置默认值要带 schema 分支**：把「启动时固定」默认改成 true 时，`normalizeSettings` 里用 `version < 29 ? true : bool(...)` 让老 `data.json` 也采用新默认，否则老用户永远停留在旧值（默认值只影响从未保存过该字段的新装用户）。

## 悬浮大纲：吸收 gogoga-outline 的阅读体验（2026-12-13）

- **标题分段用「占位符掩码」解析链接**：`parseHeadingSegments()` 先把 `[[目标|别名]]` / `[文字](url)` 换成私用区字符占位，再对整串跑原有的行内标记清理（`**粗**`、`==高亮==`、注释、行内代码），最后按占位符拆回「文字 / 链接」分段。这样 `**[[笔记]]**` 这类嵌套写法不会把链接弄坏；`cleanHeadingText()` 退化成「分段的文字拼接」，原有测试全部保留。**不要把链接清理顺序改回「先删链接再清标记」**：那样别名里的强调标记会残留，也没法知道哪段文字是链接。
- **链接与跳转分派**：点 `.obplugin-toc-link` 走 `workspace.openLinkText(href, sourcePath, newLeaf)`（Ctrl / Cmd / 中键新标签页），外部 `http(s)://` 交给 `window.open`；点行的其它位置仍是跳标题。链接只做显示与点击，不做悬停预览卡片（成本高、宿主样式不可控）。
- **搜索高亮必须和链接分段同时渲染**：搜索词变化时重画每行文字（`fillText` 统一处理「链接段 / 命中字 / 普通文本」），不能只给 `.obplugin-toc-text` 设 color。命中的字包一层 `.obplugin-toc-hit`（背景用 `--text-selection`），整行仍由 `.is-match` / `.is-match-current` 控制强调色。
- **直接打字进搜索 + ←/→ 折叠**：root 设 `tabIndex=-1`、每行设 `tabIndex=-1`，点击任意行都会让面板获得焦点；root 的 keydown 在排除输入框 / 组合键 / 输入法后，把单字符打进搜索框（`openSearch(seed)`），←/→ 调 `collapseFocused` / `expandFocused`。**要按 `tagName` / `isContentEditable` 判断输入框，不要 `instanceof HTMLInputElement`**：弹窗窗口里的节点属于另一个 window，`instanceof` 全部为 false。
- **`instanceof Element` 在弹窗里不成立**：面板的点击委托改成 `typeof target.closest === "function"` 再 `closest()`。这是 popout 窗口里点击目录完全不响应的根因（v1.58.x 就带着这个隐患，2026-12-13 顺手修掉）。
- **「只展开当前标题」用折叠集合而不是隐藏路径**：`collapseExceptPath(outline, activeIndex)` 返回「所有不在当前祖先链上的可折叠项」，路径上的祖先保持展开，所以当前项与它的同级标题仍可见、其它分支只剩一级。**不要改成只显示路径项**：那样手动 ←/→ 展开会被完全吃掉，且「同级对比」的信息全丢。滚动触发 `syncActive` 后再比较集合并应用，集合相同就别动 DOM。
- **按标题样式显示只读宿主变量**：颜色 / 字重取 `--h1-color` / `--h1-weight`（缺省回退 `--text-normal` / 700），字号写死一档递减小值（0.86→0.69rem）。**不要用 `calc(0.5rem * var(--h1-size))`**：`--hN-size` 带 `em` 单位，长度乘长度在 CSS 里非法；也不要直接用 `--hN-size`，H1 的 1.8em 会把目录撑爆。主题色规则要放在 `.is-active` / `.is-match` / `.is-parent` 之后，并补更高优先级的状态色覆盖，否则当前项不再是强调色。
- **悬停宽限必须由 JS 维护 `.is-hover`**：CSS `:hover` 在指针离开的同一帧就失效，赶不上 180ms 宽限；`panel.ts` 在 `mouseenter` 加类、`mouseleave` 起 180ms 定时器（进入即取消），并只在 `(hover: hover)` 设备上启用（触屏点一下不该展开整块面板）。改成 JS 后原来的 `.is-mobile ... :hover` 抵消规则全部删掉，否则永远匹配不到。`pointerenter`/`pointerleave` 也行，但要用 `matchMedia` 守卫，别在移动端假装有 hover。

## 设置卡片：控件尺寸与行距统一（2026-12-13）

- **行内控件尺寸由 CSS 兜底，不要在模板里写行内宽度**：`.obplugin-field--row` 的直接子级 `.obplugin-input` / `select.dropdown` 统一 `150 × 32px`、同底色（`--background-modifier-form-field`）同圆角；`.obplugin-dropdown-btn` 与 `.obplugin-btn` 也拉到 32px 高；`.obplugin-switch` 用 `margin-left: auto` 贴右。右缘自然对齐后，一行里不会再出现「select 一个高度、input 一个高度、开关再偏一点」。
- **行距由 `.obplugin-settings-rows` 统一给 10px gap、行高 34px**：这个容器以前没有样式，行与行之间只靠文字行高撑着，看起来又挤又乱。新增卡片只要把 `settingRow(...)` 放进 `.obplugin-settings-rows` 就自动获得统一间距。
- **不要再写 `style="width: 96px"`**：行内宽度会顶掉统一宽度，之前悬浮大纲 / Wiki / AnyToMd 三处输入框宽窄不一就是这么来的；需要特殊宽度时加独立类，而不是内联样式（2026-12-13 已全部清掉）。

## 导出：吸收 bingryan/obsidian-markdown-export-plugin 的经验（2026-12-13）

它做的是「Markdown 文本包（MD / HTML / TXT）+ 复制附件」，靠全文正则预处理；我们继续走 remark AST，只吸收语义规则，不抄实现方式。

- **YAML front matter 必须先剥掉**：remark 不认识它，`---` 会变成分隔线，紧随其后的 `title: xxx` 会被解析成**一级标题**（`---` 作为 setext 标题下划线），正文里就多出一个大标题。`parse.ts` 的 `stripYamlFrontmatter()` 只删文件开头到闭合 `---` 的那一段，没有闭合分隔线时原样保留；内联嵌入子笔记时也要先剥，否则会把别人的属性区块抄进正文。
- **双链要转成阅读视图的显示文字**：`remarkWikiLinks` 只处理 text 节点，代码块 / 行内代码天然跳过；规则是 `[[笔记]]→笔记`、`[[笔记|别名]]→别名`、`[[#小节]]→小节`、`[[笔记#小节]]→笔记 > 小节`，表格里转义的 `\|` 按字面管道符处理，不能当别名分隔符。
- **`![[笔记]]` 分两种情况处理**：独占一行的嵌入在解析前 `expandNoteEmbeds` 内联成正文（否则会被当成图片，最后印出【图片缺失】），带环检测、代码块保护、最多 3 层；行内嵌入与带 `#小节` 的嵌入无法自然内联，`degradeNoteEmbeds` 降级成笔记名。合并 PDF / EPUB 有自己的章节模型，传 `inlineNoteEmbeds: false`，不要提前内联（否则同一篇正文出现两次）。
- **路径模板变量 + 字面替换**：`resolvePathVariables()` 支持 `{{fileName}}` / `{{date}}` / `{{datetime}}` / `{{timestamp}}` / `{{year}}`… 目录与文件名共用一套。替换**必须**用 `replaceAllLiteral()`（`split/join`），不能用 `String.replace(search, replacement)` —— 后者会把替换串里的 `$$`、`$&`、`$1` 当特殊模式，替换带 `$$数学公式$$` 的内容会被吞掉。
- **批量导出要保留目录结构**：按「相对所选文件夹的子目录」拼到导出目录后面，每段用 `sanitizeFileName` 清洗；不保留结构时不同子目录的同名笔记会互相挤成 `xxx (1)`，看不出原始位置。
- **设置里的目录 / 文件名模板在导出入口解析，不在保存层**：`core/save.ts` 只认最终路径（Vault 相对 / 本地绝对），模板上下文（笔记名、Vault 名、当前时间）由 `features/export/index.ts` 的 `resolveTarget` 提供，保存层保持通用。明确传了 `fileName`（合并导出「xxx-合集」）时不套文件名模板。

## 回收站浏览器：复刻 obsidian-trash-explorer 的坑（2026-12-13）

- **必须走 `vault.adapter`，不要用 Node `fs` / `node:path`**：`.trash` 是 Vault 内的隐藏目录，`adapter.exists / list / stat / mkdir / rename / remove / rmdir` 在桌面端与移动端行为一致；原插件还特意给 `basename` / `dirname` 写了无 Node 的兜底。我们直接在 `core.ts` 里用纯字符串切分（`normalizeSlashes` + 最后一个 `/`），连 `path` 依赖都不需要。
- **恢复路径只能按 `.trash` 里的相对路径还原**：`.trash/Recipes/x.md → Recipes/x.md`。Obsidian 删除文件时会把它直接丢进 `.trash` 根（原目录信息丢失），所以恢复出来通常落在 Vault 根；这是宿主限制，不要为了「看起来更聪明」去猜原路径。恢复前必须 `adapter.exists(target)`，已存在就**拒绝而不是覆盖**（原插件行为），父目录用逐级 `mkdir` 兜底，最后 `adapter.rename`。
- **列表要「文件夹先、文件后」并用 `Intl.Collator` 排序**：直接 `sort()` 会把 `Z` 排到 `a` 前面，和文件浏览器观感不一致。
- **删除 / 清空一律走 `confirmAction`**：永久删除不可撤销；清空 `.trash` 用 `adapter.rmdir(TRASH_ROOT, true)`，目录不存在时静默跳过。视图之外还要有「清空回收站」命令（不要求先打开侧边栏）。需要拿到确认结果时用 `onConfirm` / `onCancel` 自己包 Promise，**不要再写第二个 ConfirmModal**。
- **刷新时机**：Obsidian 删除笔记后不会通知 `.trash` 的模型，必须监听 `vault.on("delete")` 并刷新已打开的视图；视图自己的恢复 / 删除 / 清空操作完成后也重新扫一遍，避免父子节点计数与磁盘不一致。监听用 `scope.cleanup(() => vault.offref(ref))` 回收，停用功能时 `detachLeavesOfType` 关掉侧边栏。
- **搜索匹配完整路径 + 文件夹保留**：文件夹本身不命中、但后代命中时仍要显示文件夹（否则用户搜文件名看不到入口）；搜索大小写不敏感。

## 搜索框与危险操作图标（2026-12-13）

- **不要手写搜索框，统一用 `core/ui/search-input.ts` 的 `createSearchInput`**：之前回收站视图自己拼「绝对定位放大镜 + input」，结果文字压在图标上——根因是 Obsidian / 主题对 `input[type='search']` 有 `padding` 规则（`input[type=...]` 选择器比单个 class 优先级高），把我们的 `padding-left` 顶掉了。组件统一用 `type="text"`（不会出现原生清除按钮），CSS 选择器写成 `.obplugin-search input.obplugin-search-input` 把优先级提到主题规则之上，图标与文字各自留固定内边距。
- **程序化改搜索词要走 `setValue(value)`**：组件靠内部 `is-empty` 类控制清空按钮显隐；直接写 `input.value` 会让「有文字但清空按钮仍隐藏」这类状态不同步（悬浮大纲用首字符直接开搜索时就踩过）。
- **Esc / Enter 的归属**：组件默认 Esc=清空、Enter=`onSubmit`；需要「Esc 关闭整条搜索栏」时传 `onEscape`，不要在组件外再监听同样的键（会触发两次）。
- **危险操作（永久删除 / 清空 / 删除会话）图标常驻红色**：用 `.is-danger` 时基态就 `color: var(--text-error)`，悬停加深背景（`--background-modifier-error`）；不要只在 `:hover` 里变红——用户扫一眼列表时根本看不到红色提示。新增图标按钮时把 `danger` 传进 `itemButton` / `createIconButton`，不要手写颜色。

## 导出：吸收 obsidian-webpage-export 的经验（2026-12-13）

- **标题锚点必须「先规划、后消费」**：`render/anchors.ts` 在渲染前从 mdast 预生成有序 id 与「标题文字 → id」映射；渲染时按标题出现顺序直接取 `plan.ids[i]`，不要再用渲染出的 HTML 文本重算 id。原因有两个：链接可能出现在目标标题之前（等渲染到标题时已经晚了），以及 `htmlToText` 与预生成的纯文本提取在强调 / 行内代码上可能不完全一致；用「顺序消费」两者永远不会错位。同名标题追加 `_1/_2`，`byText` 只记第一次出现（与 Obsidian 跳转一致）。
- **EPUB 跨章链接要两遍**：`build.ts` 先把所有章节解析完、生成各章锚点，再渲染正文。`[[其他笔记#小节]]` → `chapter-N.xhtml#锚点`，`[[#小节]]` → `#锚点`；章节都在 `OEBPS/text/` 下，跨章只写文件名（不要写 `text/chapter-N.xhtml`，否则相对当前章会变成 `text/text/...`）。找不到目标 / 标题时返回 null，让渲染层退回纯文字，绝不能生成坏链接。
- **单文件 HTML 的三层资源兜底**：① Markdown 图片语法由渲染层直接转 data URI；② 手写 HTML 在 HTML 导出时原样保留（先消毒），渲染后由 `inlineHtmlAssets` 扫 `src` / `poster` / `url(...)` 再内联；③ 读不到的资源记进 `missing` 一并提示。只做第 ① 层会漏掉手写 `<img>` 与 `<style>` 里的字体图片。
- **原始 HTML 必须消毒**：导出的 .html 是会被浏览器直接执行的静态文件，`<script>`、`on*`、`javascript:` 都要在 `sanitizeRawHtml` 里剥掉；PDF / DOCX / EPUB 不启用 rawBlock，仍走「剥标签取文字」，避免把脚本内容印进文档。
- **单文件里跨笔记链接降级**：只有「本篇标题锚点」能变成链接；`[[其他笔记]]` / `[x](其他.md)` 保持文字（单文件没有第二页可跳），不要生成 `note.html` 这类不存在的相对地址。
- **不要照搬整套站点前端**：文件树 / 大纲 / 主题切换 / MiniSearch 需要数万行前端代码与独立资源目录，与「单文件、双击即开」的目标冲突；确定要做多页站点时再单独评估。

## 悬浮编辑器：复刻 obsidian-hover-editor 的坑（2026-12-13）

- **`hover-link` 是单对象载荷，不是位置参数**：Obsidian 的 `workspace.trigger("hover-link", {event, source, hoverParent, targetEl, linktext, sourcePath, state})` 只传一个对象；`sourcePath` 可能缺省（文件列表 / 搜索）。要写成 `onWorkspace("hover-link", (info) => …)`，再把 `info.sourcePath ?? ""` 交给 `getFirstLinkpathDest`（空路径表示 Vault 根），不要按 `(parent, targetEl, linkText, path)` 解构——那样 `targetEl` 永远是 `undefined`，功能会静默不生效。
- **真正弹预览的是 Page Preview 的 `onLinkHover(hoverParent, targetEl, linktext, sourcePath, state)`**：`onHoverLink` 只是 `hover-link` 的事件处理器，内部检查「来源是否需要 Ctrl / Cmd」和「2 秒内是否按了修饰键」后才调用 `onLinkHover`。因此替换 `onLinkHover` 会**继承原生的修饰键策略**：编辑模式默认要 Ctrl / Cmd + 悬停，阅读视图直接悬停即可；要改就得同时 patch `onHoverLink`，那会改动 Obsidian 的全局交互，本功能刻意不这么做。
- **修改原型后要 `disable()` → `enable()` 一次 Page Preview**：它的 `hover-link` 回调在 enable 时绑定，不重载插件的话已绑定的处理器不会换。重载失败只 `console.warn`，不影响功能退回原生。
- **真实 leaf 必须挂在不参与布局的 `WorkspaceSplit` 上**：`new WorkspaceSplit(workspace, "vertical")` 后把 `getRoot` / `getContainer` 覆盖为 `workspace.rootSplit`（弹窗窗口对应 `floatingSplit`，本功能暂不接管）；`containerEl` 未在公开类型里，用 `internal.ts` 的 `splitContainerEl()`。`createLeafInParent` 会调用 `setActiveLeaf`，必须先用 `around` 把它变成空操作，否则悬停一出现就抢走主编辑器焦点。
- **打开文件用 `leaf.openFile(file, {active:false, state:{mode}, eState})`**：`WorkspaceLeaf` 没有公开的 `openLinkText`；标题 / 块引用链接先用 `parseLinktext` 取 `subpath`、再用 `resolveSubpath(cache, subpath)` 算出 `line/startLoc/endLoc` 放进 `eState`，否则只会打开文件顶部。
- **关闭顺序**：先撤监听、恢复 `previousActiveLeaf`（仅当 activeLeaf 是窗内 leaf），再 `leaf.detach()`，最后移除 split 与窗口 DOM。`detach` 会触发 `view.close()` 正常保存；窗口自己移除 DOM 不会保存，必须走 detach。
- **Esc 只在焦点位于窗内时接管**：全局捕获 Esc 会抢走命令面板 / 弹窗的关闭键；未钉住的窗口本来就会在指针离开后自动关闭，钉住的窗口可用标题栏按钮或命令关闭。
- **不要用 CSS `resize: both` 做悬浮窗缩放**：它只给右下角一个原生柄，在 Obsidian 里还经常被 `.workspace-leaf-content` / 主题样式盖掉，表现为「四个方向都拉不动」。本实现改成 8 个绝对定位的 `.obplugin-hover-resize` 手柄（四边 6px 细带 + 四角 14px），pointerdown 时记录窗口矩形，pointermove 按方向改 `left/top/width/height` 并夹在视口内，监听挂 `document` 捕获阶段、pointerup 收尾；拖动期间加 `.is-resizing` 并让 `scheduleClose()` 跳过，避免指针移出窗口时窗口被自动关掉。
- **文档头默认隐藏，按需显示**：`.obplugin-hover-body .view-header` 默认 `display:none`，点标题栏「显示文档头」给窗口加 `show-navbar` 才 `display:flex`（原版同名 class）；`.inline-title` 始终隐藏，否则会和悬浮窗自己的标题栏重复。
- **窗口是 `position: fixed`**：`styles.css` 给 `.obplugin-hover-window` 设 `overflow: hidden` 并限制 `max-width/height: calc(100vw/100vh - 16px)`；窗内 `.workspace-split` / `.workspace-leaf` / `.view-content` 全部 `height:100%`，否则会出现空白滚动区。
- **停靠回工作区要「挪 leaf」而不是「重新打开文件」**：先 `fromSplit.removeChild(leaf)`（游离 split 的 `parent` 为 null，`removeChild` 会跳过替换父级、不会抛错），再对第一个工作区标签组 `tabs.insertChild(-1, leaf)`，最后把 `workspace.activeLeaf` 置空再 `setActiveLeaf(leaf, false, true)`。`setActiveLeaf` 内部会对 tabs 调 `selectTabIndex`，内容 DOM 这时才挂进 tabs，所以激活不能省。用 `getLeaf("tab").openFile` 另开一个 leaf 会丢滚动位置与撤销历史。
- **原生菜单打开时不要按「点击外部关闭」处理**：文档头「更多」、右键菜单都挂在 `body` 下，属于窗口外部。若 `pointerdown` 时直接 detach leaf，菜单项的 click 就再也拿不到可用视图，表现为「菜单出来了，再点都没反应」。本实现在 `scheduleClose()` 与 `onDocumentPointerDown()` 里都先查 `.menu / .menu-container`，菜单存在就跳过关闭。
- **「更多」按钮的 `has-active-menu` 是原生防重入标记**：Obsidian 的处理器开头就是 `if (currentTarget.hasClass("has-active-menu")) return;`，如果菜单已关但 class 残留，后续点击会被永久吞掉。窗口在捕获阶段监听 `click`，确认当前没有打开的菜单后清掉这个残留 class（只对我们窗内的 `.view-header .clickable-icon` 生效）。
- **拖拽停靠要补回 view-header 图标**：Obsidian 1.6 起去掉了可拖拽的 `.view-header-icon`。在窗内 leaf 的 `.view-header` 最前面插入一个 `draggable` 图标，`dragstart` 调 `workspace.onDragLeaf(event, leaf)`（内部 API）即可获得原生拆分/停靠指示；`dragend` 时比较 `leaf.parentSplit` 与游离 split，若已被工作区接管就只拆窗口外壳、不要 detach。
- **悬浮窗 z-index 必须低于菜单层**：Obsidian 的层级是 modal 50 / menu 65 / tooltip 70 / dragged-item 80。之前每次点击都 `++zIndex`，点几次就超过 65，原生「更多」菜单会被悬浮窗盖住，看起来像「只有第一次能打开菜单」。现在按窗口顺序固定分配 41 起（最多 6 个窗口也只到 46），点击只调整顺序、不再无限自增。
- **每次悬停都新开窗口，不做同文件去重**：去重会让「再次 Ctrl + 悬停同一链接」只闪一下旧窗。现在 `manager.open()` 不再查找已存在窗口；上限内允许同一笔记多开，便于左右对照。
- **悬浮窗之间拖拽分栏**：`window.ts` 用静态 `HoverWindow.dragging` 记录拖拽源，目标窗口在 `el` 的**捕获阶段**监听 `dragover/drop`（否则会被 CodeMirror 当作文本拖入）。预览与拆分都以**指针下那一栏 leaf 的矩形**为准（不是整个窗口）：`leafAt()` 找到目标栏，`showDropPreview()` 按该栏的左右 / 上下铺半透明强调色块，`adoptLeaf()` 只把目标栏替换成一层新的 `createDetachedSplit`（`vertical` = 左右、`horizontal` = 上下），因此可以继续嵌套成三栏 / 四宫格。并入的 leaf 记进 `extraLeaves`，并重建它的文档头拖拽手柄（旧手柄绑定的是来源窗口实例）。
- **拖出所有悬浮窗 = 拆成新的独立小窗**：来源窗口在 `document` 捕获阶段同时监听 `dragover` 与 `drop`：`dragover` 对悬浮窗之外的区域 `preventDefault()`（**必须**，否则浏览器不会派发 `drop`，表现为「怎么拖都拖不出来」），`drop` 时落点不在任何 `.obplugin-hover-window` 内就调用 `manager.tearOut()`；管理在松手坐标新建窗口，用 `existingLeaf` 直接接管原 leaf（**不重新 openFile**，保留滚动位置与撤销历史），并把新窗默认钉住。来源窗口的 `dragend` 通过「leaf 的 DOM 是否还在本窗口 split 内」判断是否被接管，主视图被拖走时提升一个 `extraLeaves` 继续显示，否则收掉窗口。
- **手柄元素不能删除重建，换绑要延后**：拖拽手柄很可能就是当前拖拽的源元素，`drop` 阶段把它 `remove()` 会让 `dragend` 不再派发，来源窗口收不掉，留下一个只剩标题栏的空窗。`installDragHandle` 改为复用元素、只替换 `dragstart` 监听；`adoptLeaf` / 拖出新窗都走 `scheduleInstallDragHandle`，等 `dragend` 结束后再换绑。
- **`dragend` 必须挂在 `document` 上，且拖拽源按 DOM 反查**：手柄随分栏换宿主后，原先绑在手柄上的 `dragend` 可能已指向新窗口，导致来源窗口永远收不到清理。现在每个窗口在 `document` 捕获阶段监听 `dragend`，只有 `drag.from === this` 的窗口执行 `finishDockIfMoved()`；`dragstart` 用 `ownerWindowOf(leaf)`（`leaf.view.containerEl.closest(".obplugin-hover-window")` + `windowOwners` WeakMap）确定来源窗口，避免闭包里的旧窗口实例。
- **不能只靠 `dragend` 收尾**：Chromium 在拖拽源 DOM 被移动 / 换绑后可能**不派发** `dragend`，来源窗口就永久留在屏幕上变成一个空窗。因此 drop 之后还要 `scheduleDragFinish(leaf)`（`setTimeout 0`）兜底调用同一个 `finishDrag()`，该函数幂等，重复执行无副作用。`finishDrag()` 还会先按「leaf 的 DOM 是否还在本窗口」校正 `extraLeaves`，避免晋升到已离开窗口的旧 leaf。
- **同一窗口内重排栏位**：`over` / `drop` 不再拒绝 `drag.from === this`，只要指针落在本窗口的**另一栏**上就调用同一个 `adoptLeaf()` 重新嵌套；`detachItem(dragged)` 之后必须**重新计算目标栏在父级里的下标**（摘走一栏可能让它原来那层空 split 被整层移除，下标会漂移），再 `replaceItem()`。这种同窗操作不产生来源窗口，因此不清窗口、只清 `HoverWindow.dragging`。
- **设置面板按分类分标签页**：功能卡片不再平铺，`buildTemplate()` 按 `categories.ts` 的 `FEATURE_CATEGORIES` 分组；新增功能时必须在 `FEATURE_CATEGORY` 里补一行（未登记会落到「文件与系统」）。标签页选中态由 `state/tabs.ts` 的 `activeTab` / `selectTab()` / `isTab()` 管理（按钮用 `data-active` + CSS 高亮，避免 Alpine CSP 里的 class 合并差异），只做会话内记忆，不写进 data.json（纯界面偏好，不升 schema）。**顶部横排标签栏不要吸顶**：`position: sticky` 会在往下滚动时突然固定在顶部并压住卡片，用户已明确否掉这种表现，改为跟内容一起滚走。需要「滚动时也能切页」时用左侧图标列（`railNav`）——它只占自己一列、不压内容，`sticky top:0` 才是安全的。竖排时内容区（`.obplugin-panels`）**必须显式 `flex: 1 1 auto; min-width: 0`**：横向布局里 flex 项目默认 `flex-grow:0`，宽度按内容算，内容宽的页撑满、内容窄的页只有一半，切页时卡片宽度就会变。**卡片底色不要与面板底色不同**：用 `--background-secondary` 暗色主题里像挖洞，`--background-primary-alt` 在部分灰阶主题里又比底色亮，都仍能看出色差；直接取 `--background-primary`，只用 1px 描边分层才是各主题下都稳的「一体」效果。设置内容区（`.vertical-tab-content.obplugin-settings-scroll`）的留白收到 12px / 16px，宿主默认的 32px / 48px 偏空；**右侧还要把 `padding-right` 单独收到 4px**（`scrollbar-gutter: stable` 已占约 15px，不收就会比左边宽一倍）；打开本页时左侧设置导航也临时改成同色（见 styles.css 的 `:has(.obplugin-settings-scroll)` 规则）。这条是试出来的：`secondary`（像挖洞）→ `primary-alt`（灰阶主题里偏亮、卡片浮起来）→ 最终 `primary` 才被用户认可，以后不要再往卡片上套「比底色深/浅一档」的背景。
- **切换标签页时卡片宽度跳动 = 滚动条占位**：各分类页内容高度不同，设置内容区出现 / 消失滚动条会改变卡片可用宽度。给设置 tab 的 `containerEl` 加 `obplugin-settings-scroll`（`scrollbar-gutter: stable`）固定预留槽位即可；不要给卡片写死宽度来绕（窗口宽度一变又会错）。
- **「收藏」页是移动卡片，不是复制卡片**：卡片全局只有一个 DOM 节点，`card-placement.ts` 的 `placeFeatureCards(root, order, favorites)` 把整块 `.obplugin-feature-block` 从原分类页 `appendChild` 进收藏页，取消收藏再按 `order` 挪回；**不要改成复制 HTML**——会重复 id、让 Alpine 的 `x-show` / `x-model` 绑定失效。卡片块上的 `data-category` 记录原分类，`favoriteFeatures`（schema 34，有序数组）决定收藏页里的先后；起始渲染、点星标、齿轮里拖拽换序三处都要调用它，否则卡片会被摘出分页或顺序错乱。
- **空窗兜底**：`HoverWindow.pruneIfEmpty()` 发现 split 里没有任何 `.workspace-leaf` DOM 时只拆外壳（不 detach 任何视图）；管理监听 `layout-change` 并在 50ms 后对所有窗口跑一遍，覆盖任何漏掉收尾的路径，保证屏幕上不会残留只有一个标题栏的窗口。
- **拖出成新窗要继承文档头显隐**：`show-navbar` 是窗口级状态，新建窗口默认隐藏文档头；`tearOut` 通过 `onTearOut(leaf, x, y, showNavbar)` 把源窗口的 `navbarVisible` 传下去，否则用户会觉得「拖出来后文档头还要再点一次」。
- **游离 split 必须 `allowSingleChild = true`**：Obsidian 的 `WorkspaceSplit.removeChild` 在「摘完后只剩一个子项」时会把剩下那项顶替掉整层 split（`parent.replaceChild`）。窗口内嵌套分栏时，这会让刚插入的新 split 挂到已脱离的节点上，表现成「拖进去后只剩一个内容」。`createDetachedSplit` 里统一把这个开关关掉。
- **但 `a.length === 0` 分支不看这个开关**：摘掉某层 split 的**最后一个**子项时，它会被直接从父级移除（`n.removeChild(this)`）。因此并栏时不能「先 remove 目标 leaf 再插新 split」，必须用 `replaceItem()`（内部 `replaceChild`：只换数组项与 DOM 位置，不塌缩），再把两个 leaf 补进新 split；否则目标窗口会整片空白并被空窗兜底关掉。
- **拖拽时不要调 `workspace.onDragLeaf`**：它会把 leaf 交给 Obsidian 的拖拽管理器，在主界面画出整块分栏预览阴影（用户明确不想要）。`dragstart` 里只设置 `application/x-obplugin-hover-leaf` 自定义类型并 `stopPropagation()`：CodeMirror 不会插入文本、Obsidian 也不会出现原生投放区，只有我们自己的悬浮窗边缘会高亮。进入主区域统一走标题栏「停靠到工作区」。
- **不要继承 `HoverPopover`**：原版基于 Obsidian 未公开的 `HoverPopover` 子类、interact.js 与 GraphEngine / MarkdownPreviewRenderer patch；本实现改成自建 fixed 窗口 + 真实 leaf，内部依赖只剩 Page Preview 的 `onLinkHover` 与 `WorkspaceSplit`，失效时关闭功能即可完全退回原生预览。



