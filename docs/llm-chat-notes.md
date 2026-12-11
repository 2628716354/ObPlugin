# LLM 对话 / ACP UI / 长任务

> 由 `AGENTS.md` 第 3 节拆出（2026-12-11），保留原始表述与理由。
> 维护规则：改对应功能代码的同一提交必须同步更新本文和 AGENTS.md 的摘要/索引；
> 只改代码不改文档视为未完成。以下是原文，按主题归类。

- **LLM 协议层不依赖 obsidian / DOM**：`src/features/wiki/llm/` 只做类型、SSE 解析、上下文裁剪、会话与 HTTP 协议，单测可直接用 Node 的 `fetch` / `ReadableStream`；Obsidian API 与界面只在 `src/features/wiki/ui/` 出现
- **LLM 会话落盘位置**：`<configDir>/plugins/obplugin/llm-sessions.json`（Vault adapter，桌面/移动通用），不要写进 `data.json`；`data.json` 只存设置与 API Key（本地明文，不加密，面板已注明）
- **时间戳只标在用户消息上**：`ChatMessage.at`（epoch ms）在 `SessionStore.append()` 里用注入的时钟写入并随会话落盘，界面上 `.obplugin-chat-time` 位于用户消息头部**最右侧**；助手消息不显示时间，避免长回复刷屏。格式统一 `YYYY-MM-DD HH:mm`（`ui/chat-utils.ts` 的 `formatMessageTime`）。旧会话没有 `at` 就**不显示时间**，不要回填伪造时间；`at` 也不随请求发给模型（协议层只发 `role` / `content`）
- **会话本身是持久的**：`llm-sessions.json` 不会自动过期或按时间清理，只有手动删除会话 / 归档（把总结写进 raw 后删旧会话）/ 卸载插件才会消失；写入走串行队列，失败要提示而不是静默丢消息
- **会话级后端选择**：每个会话用 `backend` 字段记住 `api:<preset>` / `acp:<runtimeId>`，对话框下拉切换只改当前会话、下一条消息生效；直连选项仅展示已配置密钥的服务商，ACP 运行时全部列出（未安装会标注）；未设置时跟随全局 `llm.mode`
- **上下文裁剪规则**：系统消息始终保留；对话从最新往前保留，最新一条一定保留，裁剪后必须以 user 开头（见 `src/features/wiki/llm/context.ts`，行为被测试锁住）。默认 `contextTokenBudget = 1,000,000`（DeepSeek V4.1 Flash 官方 1M 上下文），schema 8 会把旧默认 32000 迁移成新值，其它自定义值保留
- **LLM 面板样式**：选择器限定 `.obplugin-chat` / `.obplugin-root`，不要引入 React / Tailwind 或全局样式；流式阶段用纯文本 + `pre-wrap`，结束后再走 MarkdownRenderer。对话面板左右留白由 `.obplugin-chat` 4px + `.obplugin-chat-messages` 4px（+1px 边框）与 `.obplugin-chat-composer` 4px 叠加，调整时三处一起改，避免消息卡片与输入框左右不对齐。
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
