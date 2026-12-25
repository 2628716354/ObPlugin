# AGENTS.md — ObPlugin 交接说明

给接手这个仓库的 AI/开发者看：怎么改、怎么验证、怎么发版。**改完代码必须按第 2 节发版**，否则用户端 BRAT / 面板更新拿不到新版本。

> **维护约定（每个 AI / 开发者都要遵守）**：**每次改完代码，顺手更新本文件**，保持「简洁但足够新」。以下变化必须反映进来：增删/重命名模块（`docs/code-map.md`）、设置结构或卡片变化（第 3 节）、构建/发版流程变化（第 2 节）、新增或失效的硬性约束（第 3 节）。只记接手者需要知道的现状与约束，不要堆流水账；过时的条目直接改掉或删除，不要留着误导后人。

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
- 功能：**导出**（命令「导出当前笔记…」是唯一入口，弹窗里选格式与范围 + 预览 + 排版参数）：**DOCX**（图片内嵌、Word 真编号列表）/ **PDF**（Chromium printToPDF + h1~h6 原生书签；纸张尺寸、页边距、打印背景、页眉页脚可在设置里调，单篇可用 front matter 覆盖；导出前可预览排版，front matter 的 author / subject / keywords 写进 PDF 文档属性；可把链接到的子笔记合并成一本 PDF，也能整文件夹批量导出（带进度））/ **EPUB**（递归收录 `[[笔记]]`、`![[笔记]]`、`[文字](笔记.md)` 指向的子笔记合并成一本书，图片内嵌、全标题目录）；**LLM 对话**（右侧边栏，OpenAI 兼容 / Anthropic 直连流式输出，会话管理、上下文预算、@笔记引用、上下文用量提示（已用 / 预算）、会话归档（总结精华写入 `wikiRoot/raw/` 并新开会话，文件名只到日期；期间按钮转圈 + 消息区/右上角进度）；可切换到 **ACP 代理**（仅桌面端）：读写文件、终端命令、权限确认、diff 预览、审计日志、计划同步待办）；**LLM Wiki**（对话面板内 `/ingest`（不带参数批量整理 raw，处理完移到 legacy）、`/query`、`/lint`（本地检查含断链 / 孤儿页 / 中文加粗失效 / 只有标题的空页 / 含 `#` 等链接特殊字符的文件名（自动改名 `C#`→`CSharp` 并改写 [[链接]]；历史遗留 `#` 链接在目标页已存在时自动改 `Sharp`，目标不存在时报完整原链接而非截断成 `C`）+ AI 全局整理，自动清理 author 等属性里的 wiki 链接以免污染关系图谱；删除前安全闸：改写批次失败/输出截断时仍有页面引用的待删页跳过删除，避免留下断链；默认 `maxTokens = 16384`（schema 36，旧默认 4096 自动迁移）；直连 API 阶段二用补丁协议 `edits:[{old,new}]`（old 唯一匹配，失败可回退整页 `content`），拆分重试有总上限（单批 3 层 / 总 4 次 / 总调用 12 次）；ACP 后端阶段二走受限直写（只允许写计划列出的精确页面路径、拒绝终端与权限请求，空正文回滚 / 标签规范化 / 属性链接清理 / 单次重建索引，删除仍由插件确认并经安全闸执行）、`/explore [主题]`（写短篇到 drafts，顶部带 `obplugin-explore: true` 属性；随机时不指定主题则从已有 Wiki 页面延伸选题，右键消息或短篇文档内右键 / 底部悬浮追问条 ask 提问 → grill me 拷打（每轮 ≤3 题，错题附换角度变式题并留作下一轮重练）；文档内追问固定进带 `explorePath` 的「探索：标题」独立会话、不混主对话，未提交的 grill 题组存 `pendingGrill` 可反复恢复与换题，文档内触发的轮次答完自动写回短篇，形成吸收-验证-内化-迭代闭环；grill 带跨轮次掌握档案 `ExploreMeta.mastery`（Lv.0–5 / 盲点 / 已掌握，下次出题优先复测盲点）、严格判级（半对不算对、窄追问）与「explain · 直接讲解」逃生口）、`/init` 斜杠命令，页面/索引/标签索引/日志/待办落在 `wikiRoot`（raw/wiki/drafts/legacy 四个子目录固定），ingest 可自动生成标签写入 frontmatter（新页补反向链接、与旧页矛盾两边标 `> [!contradiction]`、按建页粒度不造空洞页）；ACP 后端走代理直写（代理自己读 raw、读写 wiki 页面，不传正文要 JSON），直连保持 JSON；Vault 是 Git 仓库时 ingest / lint / init 执行前后都自动快照，支持命令回滚最近一次 Wiki 指令）；**样式设置**（全自研：解析主题/片段里的 CSS `@settings` 注释块，颜色（含 8 种格式 / alt-format / 双主题 / color-gradient）、字体、尺寸、开关与 body class 一处分组调整，面板内搜索、折叠、单项还原、导入导出 JSON，可把当前整套设置存成**自定义整体配色方案**（自动作为主题「整体配色」下拉的额外选项）；弹窗为**单列配置**：顶部「管理」栏（配色入口与配置列数各一行，默认 1 列），按作用范围分成「界面 / 内容预览」两大块、列数可调的紧凑参数网格、描述收进 ⓘ 图标悬浮提示；「预览」按钮另开真实 Markdown 预览弹窗，改任意值预览与主窗口同步刷新）；设置面板内检查更新与一键自更新（只重载本插件）；渲染层支持 GFM 任务列表 / 脚注 / 引用式链接、Obsidian 的 `==高亮==` 与 `%%注释%%`、块级 HTML 保留文字，不静默丢文本；**文件操作**（仅桌面端：文件列表里 Ctrl+C / Ctrl+X 写入**内部剪贴板**并尽力写系统剪贴板（可直接粘到资源管理器 / 聊天窗口），点过文件夹后 Ctrl+V 把剪贴板里的文件搬进该文件夹（同名自动加 (1)、(2)，Vault 内移动走 renameFile 会更新双链）；拖拽**原生优先**——直接拖完全交给 Obsidian（拖进文件夹移动、拖到编辑器插入链接），只有按住 Ctrl / Cmd 拖才转成系统级拖拽把文件拖出到其它程序）；**AnyToMd**（仅桌面端：右键 Word / PPT / Excel / ODF / RTF / EPUB / CSV / PDF →「AnyToMd：转换为 Markdown」，输出同目录同名 .md、不覆盖已有（加 (1)、(2)）；转换器可选：anydoc（firecrawl/anydoc 的**单文件 N-API 模块**，进程内 `require`）与 docling（docling.rs 的**命令行程序**，解压后 `spawn`），设置面板里按需下载到运行时根目录的 `anydoc` / `docling`，不依赖 npm / 系统 Node；本地无 OCR，扫描版 PDF 会明确报错）；**清理附件**（复刻 oz-clear-unused-images：命令「清理未引用的图片 / 清理未引用的附件」按 `metadataCache.resolvedLinks` 与全库文件做差集，支持排除目录（可含子目录）与 Obsidian 回收站 / 系统回收站 / 永久删除三种去向，永久删除前二次确认，删完按设置弹清单）；**悬浮大纲**（复刻 pkm-er/obsidian-floating-toc-plugin 的核心体验：每个 Markdown 窗格（含弹窗窗口）在左侧或右侧贴一条迷你目录，默认固定成常驻目录列、正文自动让开（不压行号），顶部一排小图标（固定 / 搜索 / 回顶 / 到底 / 复制 / 折叠全部），取消固定后收成贴边指示条、悬停再展开；阅读视图与实时预览各自监听滚动容器，用 `currentMode.getScroll()` 行号定位当前标题并同时强调上级标题；点击标题跳行（源码模式同步移光标），Ctrl / Cmd + 点击折叠该级目录；命令面板有固定 / 显隐 / 左右切换 / 折叠全部 / 搜索标题（默认 Alt+F）五条命令；标题取 `metadataCache` 的 headings，不维护第二份数据）；**回收站浏览器**（复刻 proog/obsidian-trash-explorer：侧边栏树形浏览 Obsidian 本地回收站 `.trash`，搜索筛选、单项恢复 / 永久删除、一键清空，删除笔记后已打开视图自动刷新；全部走 `vault.adapter`，移动端可用；Obsidian 会把删除的文件拍平到 `.trash` 根，原目录信息可能已丢）；**悬浮编辑器**（复刻 nothingislost/obsidian-hover-editor 的核心体验：悬停双链时用**真实 MarkdownView** 替代 Page Preview 的只读小窗，窗内可直接编辑并正常保存。做法是替换 Page Preview 的 `onLinkHover`，再用不参与布局的 `WorkspaceSplit` + `createLeafInParent` 造一个真实 leaf 塞进 fixed 悬浮窗；标题栏可拖动、右下角可缩放，图钉钉住后常驻，未钉住在指针离开 / 点击外部 / 窗内按 Esc 时关闭，可一键停靠成原生标签页（窗内的真实 leaf 直接挪进工作区，保留滚动位置与撤销历史）；每次悬停都新开窗口（同一笔记也可多开对照），超过上限优先关最早的未钉住窗口；悬停窗之间可互相拖拽分栏（预览按**指针下那一栏**的上下左右细分，只拆那一栏，可继续嵌套成三栏 / 四宫格），**同一窗口内也能直接拖动某一栏换位置**（拖到另一栏的边缘即重排，不必先拖出去再拖回来）；拖到所有悬浮窗外松手会拆成新的独立悬浮窗（接管原 leaf，保留滚动与撤销）；拖拽**不**走 `workspace.onDragLeaf`，主界面不会出现分栏预览，要进主区域请用标题栏「停靠到工作区」；编辑模式下沿用原生预览的 Ctrl / Cmd + 悬停触发，弹窗窗口不接管；依赖内部接口，关闭功能即完全退回原生预览）；**压缩包导入**（命令「导入压缩包：Markdown 到根目录，附件到附件目录」或文件列表右键 `.zip`：把包内 `.md` 扁平化放到 Vault 根目录、图片等附件放到 Obsidian 原生「附件默认存放路径 → 附件文件夹路径」指定的目录，并自动重写 `![alt](path)` / `![[path|alt]]` 图片链接；同名自动加 `(1)` 不覆盖，Zip Slip 拒绝，跳过 `__MACOSX`，兼容 Windows 工具的反斜杠条目名与含空格 / 成对括号 / `<...>` 包裹的图片链接目标（书稿导出常见 `中文书名.assets/page_001.jpg`）；正文里会被 Obsidian 误当 HTML 标签的泛型尖括号（如 `List<Object>`、`<String>`）转成 `&lt;` 以防吞掉后续代码块（代码块、frontmatter、成对 HTML 标签与链接目标不动）；选择弹窗为图标按钮选文件，并支持拖拽 / 粘贴 .zip）；**GP复盘**（schema 37：设置卡片里选「二级界面数据源」和「目标复盘文件」两个 Vault .md 路径，侧边栏「GP复盘」图标（trending-up）或命令面板「GP复盘：打开复盘界面」触发二级界面；数据源第一张表头含「左列 | 类型」的表格（可选「ID」列作字段唯一标识、可选「宽度」列填百分比如 100% / 50%，缺省文本 100 / 枚举 50，完全没有宽度列时沿用旧自适应布局；非法宽度或重复 ID 打开时报错；改「左列」展示别名后按 ID 在目标文件顶部 `<!-- obplugin-gp-columns: ... -->` 映射原地改列名并迁移值，不产生新旧别名重复列）自动翻译成字段：枚举=该字段下左列留空的行列出选项、文本=多行输入；目标文件按「# 候选 / # 持有中 / # 归档」三个一级标题分块，每只股票是 `## 股票名称` 小节，记录按**时间流水**追加成 Markdown 表格（首列「时间」，值为 `YYYY-MM-DD HH:mm`，同一天可多条、按时间正序（最新在最下面，追加式；流水弹窗的时间轴则倒序、最新在最上面）；其余列按数据源字段固定；`|` 存 `\|`、换行存 `<br>`），兼容旧「日期」表头与 `### YYYY-MM-DD` + `- 字段：值` 小节（旧纯日期记录无时刻），更早的 `##` 下直接写字段打开时按文件修改日迁到首条记录；二级界面左栏股票列表（按状态分组、组内存储按 `entryOpenedTime` 推算的建仓时间升序排列——文件里早期在上、晚期在下，优先最早「建仓」动作、否则最早流水；界面展示再按 `sortEntryViewsForDisplay` 建仓时间倒序——更晚建仓更靠上、与时间轴最新在上一致，条目上显示「建仓 MM-DD」并悬浮完整时间，无记录均排末尾；可拖到其它分组换状态，切换后按建仓时间归位而非追加末尾，整只连同全部流水搬移），右栏只有「记一条」快速表单（字段按数据源「宽度」列排版，填字段点记录或 Ctrl/Cmd+Enter，自动打当前时间；同一分钟撞时间顺延 1 分钟），不再常驻流水卡片；左栏每个股票条目带 `history` 图标，点图标弹 `GpTimelineModal`（竖向时间轴：日期节点 + 倒序流水卡片，左栏滚动），每条记录一个时间轴节点，头行从左到右为「完整时间（`YYYY-MM-DD HH:mm`）+ 星期 + 放大的主动作值（按 `field.id = action` / 列名含「动作」/ 首个枚举字段识别）+ 靠最右的编辑图标」，下方其余字段只写内容不重复键名并按数据源「宽度」列百分比排 100 列网格（50% / 50% / 100% 自动换行）；弹窗固定 `min(1060px, 100vw-32px) × min(780px, 82vh)`、左右两栏各自滚动，点卡片图标在右栏编辑区显示该条全部字段（打开弹窗默认选中并编辑时间倒序第一条即最新一条，右栏直接展开表单；删除 / 取消 / 追加 / 保存修改，删除前二次确认）；「追加」保留原记录、在对应行下方写一条不带时间的修订行（`appendReviewRecordRevision`），展示时把与原始值不同的旧值画删除线并并排显示新值（`originalFields` vs `fields`）；「保存修改」没有追加修订时改原始行，已有追加修订时 `updateReviewRecord` 只改最后一条修订行（原始记录与更早的过往版本保持不变）；追加过的记录在右栏按钮下方只读列出「过往记录」（`GpRecordView.history`：原始记录 + 每次追加后的中间版本快照，按数据源别名解析成展示字段、不含当前值，无追加不显示）；表单出现不改变弹窗大小，切换选中不重建时间轴、保留滚动位置；左栏「＋」图标按钮弹 `GpNewStockModal` 对话框填名称 + 状态、创建后自动选中并聚焦「记一条」，股票名旁紧跟着股票专属操作组（归档截图 `image` 图标 / 状态下拉框 / `trash-2` 危险删除图标），状态徽章单独靠最右，「记录」为整行大按钮；股票状态为「归档」时状态下拉框左侧显示 `image` 图标按钮（每只股票只传一张复盘图：目标小节已有图片嵌入则按钮禁用，提示「已上传复盘截图」），点它弹 `GpScreenshotModal` 二级弹窗（可从文件管理器选一张图片，也可直接拖入或 Ctrl/⌘+V 粘贴截图），存到 Obsidian 附件目录并通过 `withGpImageWidth` 自动加 `|500` 宽度限制（沿用 `attachmentFolderPath`）并用 `generateMarkdownLink` 生成嵌入链接追加进目标 md 该股票小节（`appendReviewEntryLines`，保留流水表与手写内容），方便日后复盘；打开时优先落在「持有中」第一只；手写备注与表格外旧列原样保留；目标文件不存在时自动建模板；自研弹窗标题栏可按住拖动整窗；模块按职责拆分：`core.ts` 仅为统一 re-export 入口，纯逻辑拆在 `types.ts` / `time.ts` / `markdown-table.ts` / `data-source.ts` / `document.ts` / `legacy.ts` / `entries.ts` / `screenshot.ts`（子模块不反向 import 入口，避免成环），`field-controls.ts` 统一主界面与流水弹窗的字段控件创建 / 取值，`attachment-folder.ts` 读附件目录；二级界面缓存 `listReviewEntries` 视图并在写盘成功替换 doc 时失效，写盘 / busy 互斥 / 错误提示统一走 `withBusy` + `persist`）；**暂缓功能（不要重启，除非用户明确要求）**：**代码块美化**（参照 Obsidian-Code-Styler）——阅读视图包一层 DOM 不难，但实时预览里代码块没有现成 widget 可挂，只能用 CM6 `Decoration.replace` 藏围栏、插行号 / 标题栏 widget，并自己处理光标、输入法、搜索高亮、折叠冲突，维护成本过高；**表格增强**已实现但默认停用（schema 26）。两者都等 Obsidian 提供原生能力或需求明显变强后再评估，不要因为「看起来像」就顺手实现。
- 参考环境：Obsidian 1.15.1 / Electron 43.8.9 / Chromium 150

## 2. 开发与发版流程（核心）

```powershell
npm run build                              # tsc strict 类型检查 + esbuild 打包，产出 main.js
npm test                                   # vitest 单元测试（tests/）
npm run test:watch                         # 测试监听模式
npm run dev                                # 开发监听模式（不产出发布物）
npm run deploy -- --vault "<库路径>"        # 仅本地调试用，发版后不要执行
npm run release                              # 自动：只升 patch；仅 !: / BREAKING 自动升 minor
npm run release -- --bump patch              # 强制 patch（修 bug / 文案 / 重构 / 测试）
npm run release -- --bump minor              # 人工显式升次位（新功能里程碑）
npm run release -- --bridge                  # 一次性 1.x → 0.x 桥接版（过渡专用，见下）
npm run release -- --no-bump                 # 重发当前版本（补传附件）
```

**版本号格式：第一位永久固定为 `0`（`0.y.z`）**。历史 `v1.x.y` 的 tag / Release 保留不复写。`bumpVersion` 把 `patch` → `0.y.(z+1)`、`minor` / 不兼容变更 → `0.(y+1).0`，即使当前 manifest 是 `1.x.y` 也会一次性规整到 `0.x`；`release.mjs` 拒绝任何非 `0.x.y` 的日常发布结果、`--bump major` 直接报错（不兼容变更用 `--bump minor`）、不提供 `--version` 直改版本号（只有 `--no-bump` / 一次性 `--bridge` 例外）。

**自动版本位判定**（`scripts/version-policy.mjs`，纯函数有单测）：
- 自上个 tag 以来有 `!:` 或 `BREAKING CHANGE` → 判为不兼容变更（内部 kind=major，0.x 下进位到 `0.(y+1).0`，绝不产出 1.0.0 / 2.0.0）。
- **其余一律 patch（包括 `feat:`）**：`feat:` 不再自动升 minor，只会在日志里提示「确需升 minor 请显式 --bump minor」，避免提交类型标错把次位推高。
- 只有人工显式 `npm run release -- --bump minor` 才会把 `0.y.(z+1)` 进到 `0.(y+1).0`（新功能里程碑）；判定理由会打进发布日志。

**一次性 `1.x → 0.x` 桥接流程**（仅过渡期使用，已完成或重装后不再需要）：
- 语义化比较 `0.x < 1.x`，仍装着 `1.x` 的旧客户端不会检测到 `0.x` 更新，所以要先发一个 `1.x` 桥接版（`--bridge` 取当前 `1.x` manifest 升一位 patch，如 `1.79.22 → 1.79.23`）；桥接版含迁移判断：`isZeroLineMigration(current, latest)`（当前 `1.x`、远端 `0.x` 视为可升级）且 `fetchLatestVersion()` 在存在 `0.x` 源版本时忽略旧 `1.x`（含缓存）。
- 发布桥接版后，**所有仍装着 1.x 的机器都要先用内置「检查更新」升到桥接版**（它比 `1.79.22` 大，能正常检测）；确认都升完后，再发下一个 `0.x`（自动 patch 会把 `1.79.23` 规整为 `0.79.24`），桥接版检测到 `0.x` 即可通过内置自更新迁过去，此后完全回到正常 0.x 比较。
- **必须先让旧端都升到桥接版再发最终 0.x**：若旧端还停在 `1.x`，它看到远端 `0.x` 仍会判定为更低而漏掉更新（只能手动覆盖重装）。

`scripts/release.mjs` 依次：检查 token / 工作区干净 → **预检双远端可达且远端 main 不领先本地** → 构建 → 升版本（`package.json` / `manifest.json` / `versions.json`）→ commit → 打 tag → 并发推 Gitee / GitHub → **启动后台子进程完成「创建 Release 并同步三个附件 + 刷新 jsDelivr 缓存」，主命令立即返回**（实测约 8–10s）。父进程在 spawn 前把 changelog、commit SHA 与三个产物快照到 `.release-bg-assets/`（gitignore），后台子进程**只读快照 + 发 HTTP 请求，不调用 git / curl 等任何外部命令、不读工作区、也不删文件**——实测脱离父进程会话的后台子进程里 `spawnSync` 启动 git/node/cmd 返回退出码 5（WorkBuddy 沙箱阻止残留进程再创建子进程），连 `rmSync` 触发 safe-delete 外部回收程序也会失败；因此成功时只把锁写成 `status: "done"`，锁与快照留给下次发版的父进程（`settlePendingBackground()`）清理；失败写 `status: "failed"` 保留锁，日志在 `.release-bg.log`。下次发版开头 `settlePendingBackground()`：上一轮还在跑就等它结束（上限 90s），done 静默清锁与快照，已失败 / 进程消失则打印警告并清理。主流程任一步失败会打印已完成阶段，可用 `--no-bump` 续跑（不升版本、补推并重跑后台同步）。脚本逐阶段打印 `▶` / `✓（耗时）` 与总耗时；双远端 `ls-remote` 预检并发、远端提交已在本地时跳过 fetch；Gitee 与 GitHub 推送并发（每个远端的 `main + tag` 合并为一次 push）；后台内 Release 三个暂存附件上传并发、jsDelivr 三路径刷新并发，且 **jsDelivr 刷新与 Release 附件同步并发**（必须解析 purge 响应体的 `paths.*.throttled`——限流时仍返回 HTTP 200；purge 后回读 `@main/manifest.json` 校验版本，旧则等待重试，被限流则停止重试，见 `docs/release-notes.md`）。**后台化和并发都不允许删掉双通道兜底与附件回读校验**（原因见 `docs/release-notes.md`）。

- **发版前必须确认远端没有领先**：多个会话 / 多台机器可能同时开发同一个仓库。脚本预检会 `git fetch` 并比较远端 main 与本地 HEAD，远端领先或有分叉时**在升版本号之前就失败**（否则会留下「版本已升、tag 已建、push 被拒」的半成品）。手动开发时也要先 `git fetch --all` 再动手，避免重复实现别人已发布的功能

- `styles.css` 是**手写源文件**，`npm run build` 只产出 `main.js`；两者都必须进 git（Release 附件依赖仓库根文件）
- **发版后不要执行 `npm run deploy`**：发版命令推完双远端就返回，后台继续同步 Release 附件与刷新 jsDelivr；插件检测更新靠四源取最大版本、自更新下载走 Gitee raw，推送完成即可在设置面板点「检查更新」拉取。`npm run deploy` 只是本地调试手段（只复制文件到指定 Vault，**Obsidian 需执行「Reload app without saving」或关开一次插件**才会加载新 `main.js`），发版后执行是多余的、还会绕开真实更新链路；只有用户明确要求本地调试时才用。`--skip-build` 仅用于刚构建完直接复制、避免重复构建
- Release 附件用「`.uploading` 暂存名上传 → 删旧 → 重命名 → 回读校验」的准原子流程（后台进程里同样保留），避免上传失败留下缺 `main.js` 的 Release；重命名失败会自动直接补传；后台失败看 `.release-bg.log`（日志里带已完成阶段与 `--no-bump` 续跑提示）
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
| 代码地图（路径 → 职责） | `docs/code-map.md` |
| 实机验收清单 | `docs/verification.md` |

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
- **发版后不要执行本地 `npm run deploy`**（只用于本地调试）；推送完成即可在插件里「检查更新」拉取，Release 附件与 jsDelivr 由后台进程继续完成（看 `.release-bg.log`）。
- 自研 UI 组件 / 样式实现时与宿主行为等价即可：能对照宿主 `app.css` / `theme.css` / `app.js` 就对照，不方便或成本高时不必强求，发版后由用户实机看差异；不要只凭 build + 单测通过就认为视觉一定没问题。
- 仓库切换：隐藏窗口只能自己 show 自己；几何只做差量；show 失败绝不 hide 当前窗口。
- 文件拖拽**原生优先**：直接拖必须留给 Obsidian，只有按住 Ctrl / Cmd 才转成系统级拖拽；「全部接管 + 按落点分派」实测会废掉原生拖放并造成拖拽状态残留，不要再试。
- 双仓库必须保持公开：检查更新 / 自更新全部走匿名 jsDelivr、Gitee raw、GitHub contents，改私有后统一 404；要私有源码就另建公开分发仓库，不要把 token 打进 `main.js`。
- 功能的命令 / 功能区图标只能经 `FeatureHost` 注册（`main.createHost()` → `CapabilityRegistry`），不要直接 `this.addCommand` / `this.addRibbonIcon`：否则卡片齿轮里改不了，用户中途隐藏又显示后，功能的 `dispose()` 也撤不掉那一次重挂的元素。另注意 `Plugin.addCommand` 会**就地**给命令 id / name 加前缀，`removeCommand` 只接受未加前缀的 id —— 撤销用原始 id、重挂传副本（细节见 `docs/conventions-notes.md`）。
- 窗格内嵌 UI（悬浮大纲这类）**按窗格一份实例**：DOM 从 `view.contentEl.ownerDocument` 创建、容器用 `view.contentEl`（临时补 `.obplugin-toc-host` 之类定位类，销毁时摘掉）、滚动 / 点击监听挂在窗格自己的元素上，随面板销毁回收。**不要做成全局单例、也不要用 `document.querySelector` 找「当前窗格」的面板** —— 分屏与弹窗（popout）会各有一份，全局单例会串内容、只有一个窗格能高亮。
- 悬浮编辑器依赖 Obsidian 内部接口，**统一收在 `src/features/hover-editor/internal.ts`**，不要在别处再 patch：`workspace.trigger("hover-link", 单个对象)`（不是位置参数，字段是 `targetEl` / `linktext` / `sourcePath` / `hoverParent` / `state`）；Page Preview 的 `onLinkHover(hoverParent, targetEl, linktext, sourcePath, state)` 才是真正弹预览的入口；`WorkspaceItem.containerEl` 没在公开类型里，用 `splitContainerEl()` 取。`createLeafInParent` 会顺手 `setActiveLeaf`，建 leaf 必须经 `createLeafQuietly` 否则悬停就抢焦点。弹窗（popout）窗口不接管；某次 Obsidian 升级后失效时，用户关闭功能即可完全退回原生预览，**不要为了修内部接口去改 Obsidian 全局行为**。
- **共用实现只有一份**：附件目录读 `core/attachment-folder.ts`（功能里禁止直接 `getConfig("attachmentFolderPath")`）、弹窗拖放 / 粘贴取文件走 `core/ui/file-drop.ts`、围栏状态判断走 `core/markdown.ts` 的 `stepFenceState()`、异常规整走 `core/errors.ts` 的 `errorMessage()` / `toError()`、LLM 协议流式骨架走 `wiki/llm/providers/shared.ts`。`tsconfig.json` 已开启 `noUnusedLocals` / `noUnusedParameters`，`npm run build` 会拦未使用的局部变量 / 参数（接口回调必填参数写 `_name`），不要再留下 Dead code。未使用的自研组件已删（原 `core/ui/date-picker.ts`），需要日期选择时按新组件重写，不要从历史里捞回死代码。
- **表现层 UI 组件一律自研**：弹窗 / 轻提示 / 选择器 / 设置行 / 表单组件 / 自建右键菜单从 `src/core/ui/` 导入（`modal.ts` / `notice.ts` / `suggest-modal.ts` / `dropdown.ts` / `setting.ts` / `form.ts` / `menu.ts`），不要再用 Obsidian 的 `Modal` / `Notice` / `SuggestModal` / `FuzzySuggestModal` / `Setting` / `ButtonComponent` / `TextAreaComponent`。宿主集成 API（`Vault` / `Workspace` / `MetadataCache` / `MarkdownRenderer` / `ItemView` / `PluginSettingTab` / 原生文件菜单的 `Menu`）继续用 Obsidian。原因：宿主弹窗 DOM 与样式属于内部实现，升级或换主题就会变形；自研组件行为等价但 DOM、样式、布局与焦点管理完全可控。

### 自动检查（`npm test` 强制，实现见 `tests/architecture.test.ts`）

单独跑：`npx vitest run tests/architecture.test.ts`；全量：`npm run build && npm test`。违反时测试会直接输出规则 id、文件:行号、原因、正确做法与本文档参考位置。

- **禁止直接使用 `Promise.withResolvers`**（仅 `src/features/wiki/llm/acp/client.ts` 的 `typeof` 特征检测降级允许）：本地 Node 22 能过、CI Node 20 会全红（v1.40.9~v1.40.13 踩过）。
- **桌面端 Node API 必须经 `getNodeRequire()` 守卫**：`src/` 里出现 `require(...)` 调用的文件必须使用 `getNodeRequire`；禁止静态 `import ... from "node:*"` / 内置模块（`fs` / `path` / `os` / `child_process` / `electron` 等）。原因：非桌面环境没有全局 `require`，裸用直接崩。
- **LLM 协议层（`src/features/wiki/llm/**`）不得依赖 `obsidian` 或 DOM**（`document` / `window` / `HTMLElement` 等）：保证协议与纯逻辑可在 Node 下单测；宿主/DOM 代码放 `src/features/wiki/ui/`。
- **悬浮提示统一走 `data-tip` / `attachTooltip`**：禁止调用 Obsidian `setTooltip(`；`data-tip` 属性里禁止写 `&#10;`（多行用真实换行 / 模板字符串里的 `\n`）。原因：`setTooltip` 延迟约 1 秒，`&#10;` 会按字面显示（v1.41.5 踩过）。
- **功能里不得直接 `workspace.on`**（`src/core/host/scope.ts` 除外）：必须挂 `host.scope.onWorkspace`，由 scope 在停用 / 卸载时统一回收。原因：忘了 `offref` 会在热重载后残留监听、右键菜单叠出多条。
- **弹窗 / 轻提示 / 选择器 / 设置行 / 表单组件必须用自研组件**：禁止从 `obsidian` 导入 `Modal` / `Notice` / `SuggestModal` / `FuzzySuggestModal` / `Setting` / `ButtonComponent` / `TextAreaComponent`；统一用 `src/core/ui/` 下的等价组件。原因：宿主 UI 内部 DOM 不稳定，且自研组件便于统一改布局与交互。
- **附件目录读取只允许一处实现（`src/core/attachment-folder.ts`）**：禁止功能里直接 `getConfig("attachmentFolderPath")` 或另写 `.obsidian/app.json` 兜底；压缩包导入与 GP 复盘上传截图统一从 `core/attachment-folder.ts` 导入。
- **模块之间不得存在导入循环（含 `import type` 与动态 `import()`）**：`tests/architecture.test.ts` 对 `src/` 相对导入做 SCC 检查。共享契约抽独立类型文件（`src/core/settings/plugin-host.ts`、`src/features/wiki/commands/host.ts`、`src/features/style-settings/runtime-types.ts`），由实现方 `implements`；**禁止核心层 / 功能层 `import type` 入口 `main.ts` 或反向依赖 UI 实现文件取类型**。所有静态导入（含类型）必须无环。

## 4. 代码地图

完整表格（路径 → 职责）见 `docs/code-map.md`。改代码前按需读对应行；**增删 / 重命名模块的同一提交必须同步更新该文档**。

## 5. 验证方式

改完必须 `npm run build` + `npm test` 通过。实机验收清单见 `docs/verification.md`（单测覆盖与导出 / AnyToMd / 表格 / 文件操作 / LLM 面板 / ACP / Wiki / 样式设置 / 清理附件 / 回收站 / 悬浮大纲等实机验收）；发版流程与网络问题见 `docs/release-notes.md`。
