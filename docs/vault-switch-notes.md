# 仓库快速切换：根因链与维护手册

这份文件是「仓库快速切换」功能的**工具无关**知识库：不依赖 WorkBuddy 的记忆层，任何 AI 工具、任何新会话，只要读仓库文件就能拿到完整的决策理由。

三层记录各有分工，不要混用：

| 位置 | 内容 | 可见性 |
| --- | --- | --- |
| `AGENTS.md` 第 3 节 | 必须遵守的约束 + 理由摘要 | 项目内所有会话 |
| **本文件** | 完整根因链、架构、诊断手册、禁止事项 | **所有 AI / 所有工具** |
| `.workbuddy/memory/YYYY-MM-DD.md` | 当天排查流水、截图、发版细节 | 仅 WorkBuddy 工具链 |

**维护规则（必须执行）**：凡修改 `src/features/vault-switch/**` 或对应测试，同一提交里必须更新本文件——新踩的坑写进「根因链」，新结论写进「硬约束 / 绝对不要做的事」，新现象写进「诊断手册」；同时确认 `AGENTS.md` 的条目没有过时。只改代码不改这里，视为未完成。

---

## 1. 功能语义

- 点一下目标仓库 → **目标窗口搬到当前窗口位置并显示**，当前窗口只 `hide()`，不关闭、不重新加载，笔记状态原样保留；
- 因此**每个参与切换的仓库都要启用本插件**，否则那个窗口不会响应通道消息；
- 用户真正关掉一个仓库窗口时**连带关闭**其它后台仓库窗口，避免 Obsidian 进程残留；
- 拿不到 Electron 能力 / 移动端 → 不 patch，降级为 Obsidian 原生行为。

## 2. 当前架构

```
当前窗口 A（发起方）                     目标窗口 B（可能已隐藏）
─────────────────────────────────────────────────────────────────
patch ipcRenderer.sendSync
  vault-open  ── 原生调用 ──→ Obsidian 更新自己的状态
  vault-list  ── 重排 ──────→ 当前仓库沉底，目标仓库排首项
  who ───── BroadcastChannel ──→ here（B 自己读 adapter.basePath 报身份）
  take(path + Geometry) ─────→ planGeometry 差量 → show/搬位置
  ←────────────────── taken ── B 确认已显示
  延迟 90ms → hide() 自己 → hasVisibleRootWindow 兜底
```

| 文件 | 职责 |
| --- | --- |
| `channel.ts` | BroadcastChannel（`obplugin-vault-switch`）协议与 `parseMessage` 形状校验 |
| `controller.ts` | 编排全部流程；持有 `switching` 重入锁、`VaultWindowRegistry`、连带关闭 |
| `core.ts` | 纯逻辑：路径归一化、根窗口判定、登记表、几何差量、仓库列表重排，全部可单测 |
| `bridge.ts` | 取 `window.electron` / `@electron/remote`，成对安装/恢复 sendSync 与 window.close 补丁 |
| `picker-modal.ts` / `settings-card.ts` | 仓库选择弹窗、设置卡片（长说明走共享 `data-tip`） |
| `types.ts` | Electron / Obsidian 最小接口 |

**关键设计点**：每个窗口**只操作自己的 BrowserWindow**，跨窗口只发消息；`take` **按 path 寻址**而不是按窗口 id，所以即使 `fromId` 拿不到对象也能让目标窗口自己显示。

## 3. 根因链（这些弯路不要再走）

| 版本 | 现象 | 当时的误判 | 真正原因 | 定论 |
| --- | --- | --- | --- | --- |
| v1.40.28 | 来回切换定位失败；命令切换后所有界面消失 | 以为只是定位不准 | 隐藏窗口不是「新窗口」，before/after 差异找不到；show 失败仍 hide 当前窗口 → 无可见窗口 | 定位要多源；**show 成功才允许 hide 自己**；hide 后用 `hasVisibleRootWindow()` 校验 |
| v1.40.29 | 正常切换弹「未能接管」，命令切换要按两次 | 以为是提示文案错 | 定位只判一次，目标窗口还没就绪 | 短轮询 + 多源；重试耗尽**静默降级**（原生 vault-open 已经切过去了，弹提示只会误导） |
| v1.40.30~32 | 彻底重启后「一动不动」 | 先后怀疑路径字符串匹配、主进程里裸 `require("electron")` 写法 | 两层原因叠加：① 主进程 helper 恒为 null（Electron 43 移除 `process.mainModule`，`vm.runInThisContext` 上下文无裸 require）；② **即使定位准确，原生 `vault-open` 对已打开仓库只 `focus()`，隐藏窗口收到 focus 不会显示** | 放弃主进程；`main-bridge.ts` 已删除，**不要复活**；改成让目标窗口自己 `show()` 自己 |
| v1.40.33 | 切换能用了，但控制台仍有「无主进程 helper」告警 | 以为新代码还在打印 | 多窗口各跑一份插件实例，面板更新只重载当前窗口；**旧实例残留的 `setTimeout` 重试**仍用旧文案报警 | 日志前缀带 `manifest.version`；看到旧文案先 grep 产物确认是否来自旧版本，不要改定位逻辑 |
| v1.40.35 | 原生切换弹窗把「使用中」仓库排首项 | — | 弹窗读 `vault-list` IPC | 在 `onSendSync` 里只改返回**副本**的顺序 + 当前仓库 `ts` 置 0；绝不动 `obsidian.json` 真实记录，不删条目、不伪造 path |
| v1.40.36 | 切换前闪烁抖动一下才进入新仓库 | 以为是焦点/绘制问题 | 旧实现无条件 `unmaximize → setFullScreen(false) → setBounds → maximize`，即使两个窗口都最大化且位置相同（现场都是 -7,-7 1722×1034）。这些调用在主进程**异步**，`show()` 常抢在前面返回 → 窗口先按旧尺寸闪一下再被缩放/移动 | `planGeometry` 差量：状态一致且 `view` 一致就返回空数组、直接 show；有动作才下发并 `await 70ms` 等 WM 落定 |
| v1.40.37 | 设置卡片底部长说明太占地方 | — | — | 长文移入标题旁的共享 `data-tip`；**不要加 `aria-label`**（Obsidian 会再生成一层残留提示） |

## 4. 三条硬约束（任何重构都不能破）

1. **`show()` 成功才允许 `hide()` 自己**。show 失败仍 hide 就是「所有 Obsidian 界面消失」的根因。
2. **hide 后校验至少还有一个可见根窗口**（`hasVisibleRootWindow`），全隐藏就恢复自己。
3. **`switching` 必须在 `finally` 复位**。它是重入锁，卡住会让 `window.close()` 永久被挡，窗口关不掉。

## 5. 绝对不要做的事

- 不要恢复主进程 helper / `vm.runInThisContext` / `ipcMain.listeners("vault")` 那套（Electron 43 下恒 null，且跨窗口 `fromId(id).show()` 在 `@electron/remote` 代理下不可靠）。
- 不要用窗口 id 给 `take` 寻址；id 可能拿不到（`-1` / `fromId` 失败）。
- 不要无条件跑 unmaximize/setBounds/maximize 那一串；用 `planGeometry`。
- 不要用 `rect` 判断两个最大化窗口是否一致：`rect` 是还原态（`getNormalBounds`），各窗口记着各自的还原尺寸；**比较一律用 `view`（`getBounds`）**，2px 容差。
- 不要因为「没定位到」就弹「未能接管」提示；原生 `vault-open` 已经切了，弹提示只会误导。
- 不要删掉 `parseMessage` 的形状校验——通道是全局的，脏消息不能改窗口状态。
- 不要伪造或删除 `vault-list` 条目，只能改顺序和返回的副本。
- 不要给 `[data-tip]` 元素加 `aria-label`。
- 不要让「唯一隐藏窗口」的兜底猜测提前执行：必须等到定位超时之后，否则多仓库场景会显示错仓库。
- 诊断日志**必须用 `console.warn`**：`console.debug` 被 Chromium 控制台默认过滤，用户截图里根本看不到；日志前缀还要带 `manifest.version`（旧实例残留定时器的告警靠版本号一眼分辨）。
- `patchSendSync` 的恢复守卫必须判断 `ipc.sendSync === patched`（用具名函数引用）。写成自比较恒真会让补丁撤不掉，功能停用后还在拦截。所有补丁必须成对安装/恢复。
- 控制器 dispose 时要撤掉自己排的定时器 / 监听；旧实例遗留的 `setTimeout` 重试会在 reload 之后继续以旧文案报警（v1.40.34 现场）。

## 6. 诊断手册

用户报「切换异常」时按这个顺序查：

1. **先看日志的版本前缀** `[obplugin] 仓库切换 vX.Y.Z`。低于当前版本 = 旧窗口/旧实例的残留，重启 Obsidian 即可，不要改代码。
2. **运行命令「仓库切换：复制诊断信息」**，看 `describe()` 输出：版本 / selfId / selfWcId / 自身路径 / 通道是否可用 / 登记表 / 每个窗口的 visible、max、full、bounds。
3. 对照现象：

| 现象 | 重点检查 |
| --- | --- |
| 点了没反应 | 原生 `vault-open` 只 focus 隐藏窗口；看通道是否可用、目标是否在登记表、`here` 应答是否到达 |
| 闪烁抖动 | `planGeometry` 是否误判（应比对 `view` 而非 `rect`）；是否有多余的 resize 动作 |
| 弹「目标窗口未能显示」 | 这是真失败；看 `describe()` 里目标窗口是否 destroyed / 通道是否失效 |
| 出现已删除的旧文案 | 旧实例，grep 源码 + `main.js` 确认，然后让所有窗口更新/重启 |
| 关掉主窗口后进程残留 | 检查 `beforeunload` / `window.close` 放行时的 `close-all`；只有可见窗口才广播，`closing` 标志防级联 |
| 原生弹窗排序不对 | 检查 `vault-list` 补丁是否生效（当前仓库应沉底、`ts` 置 0） |

## 7. 隐藏窗口的资源结论（已调查，未改代码）

- 一个隐藏仓库窗口约 **220 MB**（V8 堆 + Obsidian metadata cache 全留着）；CPU 接近 0。
- Chromium 对隐藏页面已自动节流（rAF 停止、定时器 ≥1s、长期隐藏到 1 分钟一次），Windows 11 还会自动挂「效率模式」，所以「休眠」对 CPU 没多少可省的，**对内存没有帮助**。
- Electron 没有 `webContents.freeze()` / discard API；唯一能真释放内存的是关掉窗口，代价是下次切回重新加载 1~3 秒。
- 待定：用户是否在意到需要「后台闲置 N 分钟后自动关闭」的可选设置（有取舍，尚未实现）。

## 8. 变更记录

| 版本 | 关键变更 |
| --- | --- |
| v1.40.28 | 隐藏/唤回方案上线 |
| v1.40.29~32 | 四次主进程定位尝试，均无效（教训见第 3 节） |
| v1.40.33 | 改 BroadcastChannel，窗口自己 show 自己；连带关闭；删除 `main-bridge.ts` |
| v1.40.34 | 日志带版本号，区分旧实例 |
| v1.40.35 | `vault-list` 重排（目标仓库排首项）；顺带修掉 Code Styler 远程字体的 CSP 报错（仓库侧改动，会被插件更新覆盖） |
| v1.40.36 | `planGeometry` 差量 + 落定等待，消除闪烁抖动 |
| v1.40.37 | 设置卡片长说明改为共享 `data-tip` |
