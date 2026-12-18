/**
 * LLM 对话侧边栏视图。
 *
 * 纯 DOM + Obsidian MarkdownRenderer，不引入前端框架：
 * - 会话列表 / 新建 / 重命名 / 分支 / 删除
 * - 流式输出（逐 token 追加，结束后统一按 Markdown 渲染）
 * - 停止、重新生成、复制、插入到当前笔记
 * - 笔记上下文：点「附加笔记」或输入 @[[笔记]] 自动带入内容
 *
 * 会话数据写入插件目录的 llm-sessions.json（Vault adapter，桌面与移动端通用）。
 */
import { ItemView, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type { FeatureHost } from "../../../core/feature";
import { attachTooltip } from "../../../core/ui/tooltip";
import { bindDropdownMouseFocus } from "../../../core/ui/setting";
import { createIconButton } from "../../../core/ui/icon-button";
import { writeClipboardText } from "../../../core/ui/clipboard";
import { confirmAction } from "../../../core/ui/confirm-modal";
import { startProgressNotice } from "../../../core/ui/progress-notice";
import type { LLMModuleSettings } from "../../../core/settings/config";
import type { AcpSessionUpdate } from "../llm/acp/types";
import {
  backendLabel,
  hasApiKey,
  makeBackendId,
  parseBackendId,
  resolveApiBackend,
  sessionBackendId,
  type ApiBackendConfig,
} from "../llm/backend";
import { buildContext, estimateTokens } from "../llm/context";
import { isPreset, type LLMPreset } from "../llm/presets";
import { createProvider } from "../llm/provider";
import {
  errorMessage,
  formatTokenCount,
  makeIngestId,
  stripAgentNoise,
  TaskCancelledError,
  type IngestChange,
} from "./chat-utils";
import { SessionStore, type ChatSession } from "../llm/sessions";
import { ChatRenderer } from "./chat-render";
import { cacheHitRate, contextRatio, tokensPerSecond } from "../llm/stats";
import type { ChatMessage, ExploreMeta, StreamUsage } from "../llm/types";
import {
  ARCHIVE_PROMPT,
  archiveFileName,
  buildArchiveTranscript,
  renderArchiveNote,
} from "../logic/archive";
import { diffPageSnapshots } from "../logic/ingest";
import { renderExploreChatEntry } from "../logic/explore";
import {
  joinVaultPath,
  wikiDir,
  wikiSnapshotPaths,
} from "../logic/paths";
import {
  parseSlashCommand,
  visibleSlashCommands,
  type ParsedSlashCommand,
  type SlashCommandInfo,
} from "../logic/slash";
import { COMMAND_RUNNERS, showExploreMenu } from "../commands";
import { RUNTIMES } from "../runtime/agent";
import { getRuntimeStatus } from "../runtime/runtime";
import { AcpController } from "./acp-controller";
import {
  BranchModal,
  DiffModal,
  NoteSuggestModal,
  TextPromptModal,
} from "./modals";
import {
  VaultGit,
  appendIngestHistory,
  readIngestHistory,
  resolveBasePath,
  writeLastIngest,
  type IngestSnapshotRecord,
} from "./vault-git";
import { WikiService } from "./wiki-service";

import { Notice } from "../../../core/ui/notice";
export const VIEW_TYPE_LLM_CHAT = "obplugin-llm-chat";

/** 打开（或聚焦）右侧 LLM 对话面板；文档内追问与命令面板共用 */
export async function openLlmChatView(plugin: FeatureHost): Promise<LlmChatView | null> {
  const { workspace } = plugin.app;
  const existing = workspace.getLeavesOfType(VIEW_TYPE_LLM_CHAT)[0];
  let leaf: WorkspaceLeaf;
  if (existing) {
    leaf = existing;
  } else {
    const right = workspace.getRightLeaf(false);
    if (!right) return null;
    leaf = right;
    await leaf.setViewState({ type: VIEW_TYPE_LLM_CHAT, active: true });
  }
  await workspace.revealLeaf(leaf);
  return leaf.view instanceof LlmChatView ? leaf.view : null;
}

const SESSIONS_FILE = "llm-sessions.json";
/** 单篇笔记带入上下文的最大字符数，避免一篇长文直接撑爆预算 */
const MAX_NOTE_CHARS = 8000;

/**
 * ACP 一次性取文本任务的前缀声明。
 * 代理自带文件 / 终端工具，不明确禁止就会先去翻 Vault、甚至把结果写成文件；
 * Obsidian 的文件监听会跟着重建索引，体感就是「整个 Obsidian 卡住」。
 */
const ACP_TEXT_ONLY_NOTE = [
  "【本轮是纯文本任务】",
  "请直接把答案写在回复里：不要调用任何工具，不要读取 / 写入 / 搜索文件，不要执行命令。",
  "结果由插件自己落盘，你只要给出最终文本；不要说自己「没有写入权限」或「不具备条件」。",
  "不要用代码块包裹整篇内容，也不要说明你做了什么。",
  "",
  "",
].join("\n");

/** 最近一次回复的统计数据，按会话各存一份 */
interface SessionStats {
  speed: number | null;
  usage: StreamUsage;
  /** 后端是否可能提供 usage；ACP 运行时不提供缓存统计 */
  cacheSupported: boolean;
  /** 本次回复总耗时（毫秒），ACP 无法统计缓存时用于展示 */
  durationMs?: number;
}

/** 一次 Wiki 指令的 Git 快照上下文（Vault 不是 Git 仓库时为 null） */
export interface PendingWikiSnapshot {
  id: string;
  git: VaultGit;
  base: string;
  paths: string[];
  label: string;
  preHash: string;
  before: Record<string, string>;
  /** 本次指令里 raw → legacy 的归档移动，回滚时据此搬回原处 */
  moved: { from: string; to: string }[];
}

export class LlmChatView extends ItemView {
  readonly plugin: FeatureHost;
  store = new SessionStore();
  /** 会话落盘串行队列：十余处调用点不能并发写同一个 llm-sessions.json */
  private sessionWriteQueue: Promise<void> = Promise.resolve();
  private attached: TFile[] = [];
  streaming = false;
  private abortController: AbortController | null = null;
  acp: AcpController | null = null;
  acpControllers = new Map<string, AcpController>();
  private stopped = false;
  readonly wiki: WikiService;
  /** 消息区渲染（增量重绘 / 状态行 / 流式节点 / 滚动跟随） */
  private readonly renderer: ChatRenderer;

  private sessionSelect: HTMLSelectElement | null = null;
  private composerEl: HTMLTextAreaElement | null = null;
  private contextEl: HTMLElement | null = null;
  private sendButton: HTMLButtonElement | null = null;
  private backendButton: HTMLButtonElement | null = null;
  private backendMenu: HTMLElement | null = null;
  private tokensEl: HTMLElement | null = null;
  private statSpeedEl: HTMLElement | null = null;
  private statCacheEl: HTMLElement | null = null;
  private statContextEl: HTMLElement | null = null;
  private archiveButton: HTMLButtonElement | null = null;
  private archiving = false;
  /** 批量/单篇 ingest 进行中，避免并发请求或重复触发 */
  ingesting = false;
  /** 斜杠指令的取消信号：置位后任务在检查点退出，不再写盘 */
  private taskAbort: AbortController | null = null;
  /** 已发出取消、还在收尾（禁用按钮，避免重复点击） */
  private cancelling = false;
  /** Vault 不是 Git 仓库的提示只弹一次，避免每次打扰 */
  gitHintShown = false;
  private slashMenu: HTMLElement | null = null;
  private slashItems: SlashCommandInfo[] = [];
  private slashIndex = 0;
  /** 正在流式生成时的实时统计；结束后存入 statsBySession */
  private liveStats: SessionStats | null = null;
  private statsSessionId: string | null = null;
  private statsBySession = new Map<string, SessionStats>();
  private streamStartedAt = 0;
  private firstTokenAt = 0;
  /** 还没有会话时先记住下拉选择，创建会话后写入 */
  draftBackend: string | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: FeatureHost) {
    super(leaf);
    this.plugin = plugin;
    this.wiki = new WikiService(plugin.app, () => plugin.settings.llm.wikiRoot);
    this.renderer = new ChatRenderer({
      app: () => this.app,
      component: () => this,
      store: () => this.store,
      isStreaming: () => this.streaming,
      isIngesting: () => this.ingesting,
      onStreamTick: (content) => this.updateLiveSpeed(content),
      onCopy: (text) => void this.copy(text),
      onInsert: (text) => this.insert(text),
      onRegenerate: (index) => void this.regenerate(index),
      onWikiLink: (href) => void this.openWikiLink(href),
      onGitDiff: (record, path) => this.openGitDiff(record, path),
      onExploreMenu: (event, message) => showExploreMenu(this, event, message),
    });
  }

  getViewType(): string {
    return VIEW_TYPE_LLM_CHAT;
  }

  getDisplayText(): string {
    return "LLM 对话";
  }

  getIcon(): string {
    return "message-square";
  }

  async onOpen(): Promise<void> {
    this.buildLayout();
    this.registerDomEvent(document, "mousedown", (event) => {
      const target = event.target as Node | null;
      if (
        this.backendMenu?.hasClass("is-open") &&
        target &&
        !this.backendMenu.contains(target) &&
        !this.backendButton?.contains(target)
      ) {
        this.toggleBackendMenu(false);
      }
    });
    this.registerDomEvent(document, "keydown", (event) => {
      if (event.key === "Escape") this.toggleBackendMenu(false);
    });
    await this.loadSessions();
    this.renderer.setHistory(await readIngestHistory(this.app, this.plugin.manifest.id));
    this.renderAll();
  }

  async onClose(): Promise<void> {
    this.abortController?.abort();
    // 斜杠指令也随面板关闭中断，避免后台继续写 Wiki
    this.taskAbort?.abort();
    this.renderer.clearPending();
    // 面板中途关闭时流式节流定时器可能仍在排队，必须清掉
    this.renderer.resetStream();
    for (const controller of this.acpControllers.values()) controller.close();
    this.acpControllers.clear();
    this.acp = null;
    await this.saveSessions();
    await super.onClose();
  }

  // ---------- 布局 ----------

  private buildLayout(): void {
    const root = this.contentEl.createDiv({ cls: "obplugin-root obplugin-chat" });

    const toolbar = root.createDiv({ cls: "obplugin-chat-toolbar" });
    this.sessionSelect = toolbar.createEl("select", { cls: "dropdown obplugin-chat-sessions" });
    bindDropdownMouseFocus(this.sessionSelect);
    this.sessionSelect.addEventListener("change", () => {
      this.store.setActive(this.sessionSelect?.value ?? "");
      this.clearPending();
      this.renderAll();
      void this.saveSessions();
    });

    const toolbarActions = toolbar.createDiv({ cls: "obplugin-chat-toolbar-actions" });
    this.createIconButton(toolbarActions, "plus", "新建会话", () => this.newSession());
    this.createIconButton(toolbarActions, "pencil", "重命名会话", () => this.renameSession());
    this.createIconButton(
      toolbarActions,
      "git-branch",
      "从选中的消息开始分支",
      () => this.forkSession(),
    );
    this.createIconButton(toolbarActions, "trash-2", "删除会话", () => this.deleteSession(), true);

    this.renderer.attach(root.createDiv({ cls: "obplugin-chat-messages" }));

    const composer = root.createDiv({ cls: "obplugin-chat-composer" });
    const card = composer.createDiv({ cls: "obplugin-chat-composer-card" });
    this.slashMenu = card.createDiv({ cls: "obplugin-chat-slash-menu" });

    const top = card.createDiv({ cls: "obplugin-chat-composer-top" });
    const model = top.createDiv({ cls: "obplugin-chat-model" });
    this.backendButton = model.createEl("button", {
      cls: "obplugin-chat-backend",
      type: "button",
    });
    this.backendButton.setAttribute("aria-haspopup", "listbox");
    this.backendButton.setAttribute("aria-expanded", "false");
    this.backendButton.createSpan({ cls: "obplugin-chat-backend-label", text: "选择后端" });
    const caret = this.backendButton.createSpan({ cls: "obplugin-chat-backend-caret" });
    setIcon(caret, "chevron-down");
    this.backendButton.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleBackendMenu();
    });
    this.backendMenu = model.createDiv({ cls: "obplugin-chat-backend-menu" });

    const archive = createIconButton(model, {
      icon: "archive",
      tooltip: "总结当前会话，归档到 Wiki 原始素材，并新建会话",
      baseClass: "obplugin-chat-archive",
      label: "总结并归档会话",
      onClick: () => void this.archiveSession(),
    });
    this.archiveButton = archive;

    createIconButton(top, {
      icon: "paperclip",
      tooltip: "附加笔记",
      baseClass: "obplugin-chat-addfile",
      label: "附加笔记",
      onClick: () => this.pickNote(),
    });

    this.composerEl = card.createEl("textarea", { cls: "obplugin-chat-input" });
    this.composerEl.placeholder =
      "输入问题，Enter 发送，Shift+Enter 换行；@[[笔记]] 引用笔记，/help 查看 Wiki 命令";
    this.composerEl.rows = 3;
    this.composerEl.addEventListener("keydown", (event) => {
      if (this.handleSlashNavigation(event)) return;
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void this.send();
      }
    });
    this.composerEl.addEventListener("input", () => this.updateSlashSuggestions());

    const footer = card.createDiv({ cls: "obplugin-chat-composer-footer" });
    this.buildStatsRow(footer);
    this.contextEl = footer.createDiv({ cls: "obplugin-chat-context" });
    this.tokensEl = footer.createDiv({ cls: "obplugin-chat-tokens" });
    this.sendButton = createIconButton(footer, {
      icon: "arrow-up",
      tooltip: "发送",
      baseClass: "obplugin-chat-send",
      label: "发送",
      onClick: () => {
        if (this.streaming) this.stop();
        else if (this.ingesting) this.cancelTask();
        else void this.send();
      },
    });
  }

  private createIconButton(
    parent: HTMLElement,
    icon: string,
    tooltip: string,
    handler: () => void,
    danger = false,
  ): HTMLButtonElement {
    return createIconButton(parent, {
      icon,
      tooltip,
      baseClass: "obplugin-chat-icon-btn",
      danger,
      onClick: handler,
    });
  }

  // ---------- 渲染 ----------

  renderAll(): void {
    // 整视图重绘都是用户主动操作（发送、切会话、开流），此时回到最新
    this.renderer.resetPin();
    this.renderSessionOptions();
    this.renderBackendOptions();
    this.renderMessages();
    this.renderContext();
    this.renderTokenUsage();
    this.renderStats();
    this.updateSendButton();
  }

  /** 输入框与底部按钮之间的状态条：吞吐 / 缓存命中 / 上下文占比 */
  private buildStatsRow(card: HTMLElement): void {
    const row = card.createDiv({ cls: "obplugin-chat-stats" });
    this.statSpeedEl = this.createStat(row, "gauge");
    this.statCacheEl = this.createStat(row, "database");
    this.statContextEl = this.createStat(row, "pie-chart");
  }

  private createStat(parent: HTMLElement, icon: string): HTMLSpanElement {
    const item = parent.createDiv({ cls: "obplugin-chat-stat" });
    const iconEl = item.createSpan({ cls: "obplugin-chat-stat-icon" });
    setIcon(iconEl, icon);
    return item.createSpan({ cls: "obplugin-chat-stat-value" });
  }

  private renderTokenUsage(): void {
    if (!this.tokensEl) return;
    const { used, budget } = this.contextUsage();
    this.tokensEl.setText(`${formatTokenCount(used)} / ${formatTokenCount(budget)}`);
  }

  /** 当前会话的上下文估算：系统提示词 + 全部消息 */
  private contextUsage(): { used: number; budget: number; ratio: number } {
    const llm = this.plugin.settings.llm;
    let used = estimateTokens(llm.systemPrompt ?? "");
    for (const message of this.store.active()?.messages ?? []) {
      used += estimateTokens(message.content);
    }
    return {
      used,
      budget: llm.contextTokenBudget,
      ratio: contextRatio(used, llm.contextTokenBudget),
    };
  }

  private renderStats(): void {
    if (!this.statSpeedEl || !this.statCacheEl || !this.statContextEl) return;
    const sessionId = this.store.active()?.id ?? "";
    const stats = this.liveStats ?? this.statsBySession.get(sessionId);

    this.statSpeedEl.setText(stats?.speed ? `${Math.round(stats.speed)} tok/s` : "— tok/s");
    attachTooltip(this.statSpeedEl, "最近一次回复的生成速度（估算）");

    // 中间项：直连后端显示缓存命中率；ACP 不回传 usage，改显示本次耗时（更有用）
    if (!stats) {
      this.statCacheEl.setText("耗时 —");
      attachTooltip(this.statCacheEl, "发送一次请求后显示缓存命中率或耗时");
    } else if (!stats.cacheSupported) {
      const seconds = stats.durationMs ? (stats.durationMs / 1000).toFixed(1) : null;
      this.statCacheEl.setText(seconds ? `耗时 ${seconds}s` : "耗时 —");
      attachTooltip(
        this.statCacheEl,
        "ACP 运行时不回传 usage，无法统计缓存命中率，这里显示本次回复耗时",
      );
    } else {
      const rate = cacheHitRate(stats.usage);
      this.statCacheEl.setText(rate === null ? "缓存 —" : `缓存 ${Math.round(rate * 100)}%`);
      attachTooltip(
        this.statCacheEl,
        rate === null
          ? "本次响应没有返回 usage"
          : `命中 ${formatTokenCount(stats.usage.cacheHitTokens ?? 0)} / ${formatTokenCount(stats.usage.promptTokens ?? 0)} tokens`,
      );
    }

    const { used, budget, ratio } = this.contextUsage();
    this.statContextEl.setText(`${Math.round(ratio * 100)}%`);
    attachTooltip(
      this.statContextEl,
      `上下文约 ${formatTokenCount(used)} / ${formatTokenCount(budget)} tokens`,
    );
  }

  /** 当前会话（或草稿）选择的后端 id */
  currentBackendId(): string {
    const llm = this.plugin.settings.llm;
    return sessionBackendId(
      this.store.active()?.backend ?? this.draftBackend ?? undefined,
      llm,
    );
  }

  /**
   * 重建后端菜单：
   * - 直连只列出已配置密钥的服务商；
   * - ACP 只列出已安装的运行时。
   */
  private renderBackendOptions(): void {
    const button = this.backendButton;
    const menu = this.backendMenu;
    if (!button || !menu) return;

    const llm = this.plugin.settings.llm;
    const current = this.currentBackendId();
    menu.empty();
    const added = new Set<string>();

    const addGroup = (label: string): void => {
      menu.createDiv({ cls: "obplugin-chat-backend-group", text: label });
    };
    const addItem = (id: string, text: string, disabled = false): void => {
      const item = menu.createEl("button", {
        cls: "obplugin-chat-backend-item",
        text,
        type: "button",
      });
      item.toggleClass("is-current", id === current);
      item.disabled = disabled;
      item.addEventListener("click", () => this.selectBackend(id));
      added.add(id);
    };

    const apiIds = (["deepseek", "openai", "anthropic", "custom"] as LLMPreset[]).filter(
      (preset) => hasApiKey(llm, preset),
    );
    if (apiIds.length > 0) {
      addGroup("直连");
      for (const preset of apiIds) {
        const id = makeBackendId("api", preset);
        addItem(id, backendLabel(id));
      }
    }

    const installed = RUNTIMES.filter(
      (runtime) => runtime.installable && getRuntimeStatus(runtime.id).state === "installed",
    );
    if (installed.length > 0) {
      addGroup("ACP 代理");
      for (const runtime of installed) {
        const id = makeBackendId("acp", runtime.id);
        addItem(id, backendLabel(id));
      }
    }

    // 历史选择可能已不可用（例如密钥被删除、运行时被卸载）
    if (!added.has(current)) {
      addGroup("当前选择");
      addItem(current, `${backendLabel(current)}（不可用）`, true);
    }

    const label = button.querySelector<HTMLElement>(".obplugin-chat-backend-label");
    label?.setText(backendLabel(current));
    attachTooltip(button, backendLabel(current));
  }

  private toggleBackendMenu(force?: boolean): void {
    if (!this.backendMenu || !this.backendButton) return;
    const open = force ?? !this.backendMenu.hasClass("is-open");
    this.backendMenu.toggleClass("is-open", open);
    this.backendButton.setAttribute("aria-expanded", open ? "true" : "false");
  }

  private selectBackend(value: string): void {
    if (!value) return;
    const previous = this.currentBackendId();
    this.toggleBackendMenu(false);
    if (value === previous) return;

    const session = this.store.active();
    if (session) this.store.setBackend(session.id, value);
    else this.draftBackend = value;
    void this.saveSessions();
    this.renderBackendOptions();
    new Notice(`已切换为 ${backendLabel(value)}，下一条消息生效`, 2500);
  }

  // ---------- 斜杠命令提示 ----------

  private updateSlashSuggestions(): void {
    const input = this.composerEl;
    const menu = this.slashMenu;
    if (!input || !menu) return;

    // 只在输入 `/` 或命令名时提示；已经带参数就不再弹出
    const match = input.value.match(/^\/([a-z]*)$/i);
    if (!match) {
      this.hideSlashSuggestions();
      return;
    }

    const prefix = match[1].toLowerCase();
    const items = visibleSlashCommands(this.plugin.settings.llm.slashCommands).filter((command) =>
      command.name.startsWith(prefix),
    );
    if (items.length === 0) {
      this.hideSlashSuggestions();
      return;
    }

    this.slashItems = items;
    this.slashIndex = 0;
    this.renderSlashMenu();
  }

  private renderSlashMenu(): void {
    const menu = this.slashMenu;
    if (!menu) return;

    menu.empty();
    for (const [index, command] of this.slashItems.entries()) {
      const item = menu.createEl("button", {
        cls: "obplugin-chat-slash-item",
        type: "button",
      });
      item.toggleClass("is-active", index === this.slashIndex);
      item.createSpan({ cls: "obplugin-chat-slash-name", text: command.usage });
      item.createSpan({ cls: "obplugin-chat-slash-desc", text: command.description });
      item.addEventListener("mousedown", (event) => {
        event.preventDefault();
        this.slashIndex = index;
        this.applySlashSuggestion();
      });
    }
    menu.addClass("is-open");
  }

  private handleSlashNavigation(event: KeyboardEvent): boolean {
    if (!this.slashMenu?.hasClass("is-open") || this.slashItems.length === 0) {
      return false;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.slashIndex = (this.slashIndex + 1) % this.slashItems.length;
      this.renderSlashMenu();
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      this.slashIndex =
        (this.slashIndex - 1 + this.slashItems.length) % this.slashItems.length;
      this.renderSlashMenu();
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      this.hideSlashSuggestions();
      return true;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      event.preventDefault();
      this.applySlashSuggestion();
      return true;
    }
    return false;
  }

  private applySlashSuggestion(): void {
    const composer = this.composerEl;
    const command = this.slashItems[this.slashIndex];
    if (!composer || !command) return;

    const needsArg =
      command.name === "ingest" || command.name === "query" || command.name === "explore";
    composer.value = `/${command.name}${needsArg ? " " : ""}`;
    this.hideSlashSuggestions();
    composer.focus();
    const end = composer.value.length;
    composer.setSelectionRange(end, end);
  }

  private hideSlashSuggestions(): void {
    this.slashItems = [];
    this.slashIndex = 0;
    this.slashMenu?.removeClass("is-open");
    this.slashMenu?.empty();
  }

  private renderSessionOptions(): void {
    const select = this.sessionSelect;
    if (!select) return;

    select.empty();
    const sessions = this.store.list();
    if (sessions.length === 0) {
      const option = select.createEl("option", { text: "（无会话）" });
      option.value = "";
      select.disabled = true;
      return;
    }

    select.disabled = false;
    for (const session of sessions) {
      const option = select.createEl("option", { text: session.title });
      option.value = session.id;
    }
    select.value = this.store.active()?.id ?? "";
  }

  // ---------- 消息区渲染（实现见 chat-render.ts） ----------

  /** 重绘消息区（增量，重绘规则在 message-row.ts） */
  renderMessages(): void {
    this.renderer.renderMessages();
  }

  /** 设置执行中状态行；空串表示清除 */
  setPending(text: string): void {
    this.renderer.setPending(text);
  }

  /** 只改状态文本、不重置计时：用于「已收到 N 字」这类高频进度 */
  updatePendingText(text: string): void {
    this.renderer.updatePendingText(text);
  }

  clearPending(): void {
    this.renderer.clearPending();
  }

  /** 记住某条消息的 ingest 改动，供「查看改动」按钮使用 */
  rememberChanges(content: string, changes: IngestChange[]): void {
    this.renderer.rememberChanges(content, changes);
  }

  scrollToBottom(): void {
    this.renderer.scrollToBottom();
  }

  /** 从 Git 的两个快照提交之间取单个页面的改前 / 改后内容 */
  private openGitDiff(record: IngestSnapshotRecord, path: string): void {
    const git = VaultGit.detect(record.base || resolveBasePath(this.app));
    if (!git) {
      new Notice("Git 仓库不可用，无法查看改动");
      return;
    }
    const before = git.show(record.preHash, path) ?? "";
    const after = git.show(record.postHash, path) ?? "";
    if (!before && !after) {
      new Notice("Git 中没有找到这次改动的快照内容");
      return;
    }
    new DiffModal(this.app, path, before, after).open();
  }

  /** 在主工作区打开 Wiki 页面，避免替换掉侧边栏的对话面板 */
  async beginWikiSnapshot(
    label: string,
    readyBefore?: Record<string, string>,
  ): Promise<PendingWikiSnapshot | null> {
    try {
      const base = resolveBasePath(this.app);
      const git = VaultGit.detect(base);
      if (!git) return null;
      // 调用方已经读过页面时直接复用，避免为快照再扫一遍整个 Wiki
      const before = readyBefore ?? (await this.wiki.snapshotPages());
      const paths = wikiSnapshotPaths(this.wiki.root());
      const preHash = git.commitPaths(paths, `obplugin: 操作前快照（${label}）`);
      if (!preHash) return null;
      return { id: makeIngestId(), git, base, paths, label, preHash, before, moved: [] };
    } catch (error) {
      console.warn("[obplugin] 创建 Wiki 快照失败", error);
      return null;
    }
  }

  /** 指令执行后：再次提交并写入快照记录，供回滚与「查看改动」使用 */
  async finishWikiSnapshot(
    pending: PendingWikiSnapshot | null,
    message: string,
  ): Promise<void> {
    if (!pending) return;
    try {
      const after = await this.wiki.snapshotPages();
      const diff = diffPageSnapshots(pending.before, after);
      const postHash =
        pending.git.commitPaths(pending.paths, `obplugin: 操作后快照（${pending.label}）`) ??
        pending.preHash;
      if (postHash === pending.preHash) return;

      const record: IngestSnapshotRecord = {
        id: pending.id,
        at: Date.now(),
        label: pending.label,
        message,
        base: pending.base,
        paths: pending.paths,
        preHash: pending.preHash,
        postHash,
        created: diff.created,
        updated: diff.updated,
        deleted: diff.deleted,
        // raw/legacy 不在 Git 快照路径里（避免把整个归档目录加进提交），
        // 单独记下归档移动，回滚时把这些素材搬回 raw
        moved: pending.moved,
      };
      await writeLastIngest(this.app, this.plugin.manifest.id, record);
      this.renderer.setHistory(
        await appendIngestHistory(this.app, this.plugin.manifest.id, record),
      );
      new Notice("已记录 Wiki 快照，可执行「回滚最近一次 Wiki 指令」撤销", 5000);
    } catch (error) {
      console.warn("[obplugin] 保存 Wiki 快照失败", error);
    }
  }

  async openWikiLink(href: string): Promise<void> {
    const clean = href.split("#")[0].trim();
    if (!clean) return;
    const file =
      this.app.metadataCache.getFirstLinkpathDest(clean, "") ??
      this.app.vault.getAbstractFileByPath(clean.endsWith(".md") ? clean : `${clean}.md`);
    if (!(file instanceof TFile)) {
      // 解析不到时退回 Obsidian 默认行为（会提示创建或跳转）
      await this.app.workspace.openLinkText(clean, "", false);
      return;
    }
    const leaf = this.mainLeaf();
    await leaf.openFile(file);
    this.app.workspace.revealLeaf(leaf);
  }

  /** 取主工作区的叶子；没有时在主区新建一个，避免把侧边栏对话面板替换掉 */
  private mainLeaf(): WorkspaceLeaf {
    const workspace = this.app.workspace;
    const recent = workspace.getMostRecentLeaf(workspace.rootSplit);
    return recent ?? workspace.createLeafInParent(workspace.rootSplit, 0);
  }

  private renderContext(): void {
    const container = this.contextEl;
    if (!container) return;

    container.empty();
    if (this.attached.length === 0) {
      container.addClass("obplugin-chat-context--empty");
      return;
    }
    container.removeClass("obplugin-chat-context--empty");

    for (const file of this.attached) {
      const chip = container.createDiv({ cls: "obplugin-chat-chip" });
      chip.createSpan({ cls: "obplugin-chat-chip-label", text: file.basename });
      const remove = chip.createEl("button", {
        cls: "obplugin-chat-chip-remove",
        text: "×",
        type: "button",
      });
      remove.addEventListener("click", () => {
        this.attached = this.attached.filter((item) => item.path !== file.path);
        this.renderContext();
      });
    }
  }

  private updateSendButton(): void {
    if (!this.sendButton) return;
    const stoppable = this.streaming || this.ingesting;
    const action = stoppable ? "停止" : "发送";
    setIcon(this.sendButton, stoppable ? "square" : "arrow-up");
    // setIcon 可能重写按钮内容：读屏文案丢了就补回，保留更新
    let sr = this.sendButton.querySelector<HTMLElement>(".obplugin-sr-only");
    if (!sr) {
      sr = this.sendButton.ownerDocument.createElement("span");
      sr.className = "obplugin-sr-only";
      this.sendButton.appendChild(sr);
    }
    sr.textContent = action;
    attachTooltip(this.sendButton, action);
    this.sendButton.toggleClass("obplugin-chat-stop", stoppable);
    this.sendButton.disabled = this.cancelling;
  }

  // ---------- 发送与流式 ----------

  private async send(): Promise<void> {
    if (this.streaming || !this.composerEl) return;
    if (this.ingesting) {
      new Notice("正在执行 Wiki 指令，可点击右侧停止按钮中断", 2500);
      return;
    }
    const text = this.composerEl.value.trim();
    if (!text) return;

    this.composerEl.value = "";
    this.hideSlashSuggestions();
    const slash = parseSlashCommand(text);
    if (slash) {
      await this.handleSlash(slash, text);
      return;
    }

    let session = this.store.active();
    if (!session) {
      session = this.store.create(undefined, this.currentBackendId());
      this.draftBackend = null;
    } else {
      this.store.setBackend(session.id, this.currentBackendId());
    }
    this.store.append(session.id, { role: "user", content: text });
    // 先渲染用户消息，即使随后因缺少配置而提前返回也能看到输入内容
    this.renderAll();
    await this.runCompletion(session);
  }

  private async runCompletion(session: ChatSession): Promise<void> {
    const llm = this.plugin.settings.llm;
    const last = session.messages[session.messages.length - 1];
    if (!last || last.role !== "user") {
      new Notice("没有可发送的问题");
      return;
    }

    const backendId = sessionBackendId(session.backend, llm);
    const backend = parseBackendId(backendId);
    if (!backend) {
      new Notice("当前会话的后端无效，请重新选择");
      return;
    }

    if (backend.kind === "acp") {
      const contextText = await this.buildAttachedContext(last.content);
      const prompt = [llm.systemPrompt.trim(), contextText, last.content]
        .filter(Boolean)
        .join("\n\n");
      const assistant = this.store.append(session.id, { role: "assistant", content: "" });
      if (!assistant) return;
      await this.streamAcp(assistant, prompt, backend.id);
      return;
    }

    const preset = isPreset(backend.id) ? backend.id : llm.preset;
    const api = resolveApiBackend(llm, preset);
    if (!api.key) {
      new Notice(`请先在设置面板为「${backendLabel(backendId)}」配置 API Key`);
      return;
    }
    if (!api.api.baseUrl.trim() || !api.api.model.trim()) {
      new Notice("请先在设置面板填写 Base URL 与模型");
      return;
    }

    const contextText = await this.buildAttachedContext(last.content);
    const systemParts = [llm.systemPrompt.trim()];
    if (contextText) systemParts.push(contextText);
    const system = systemParts.filter(Boolean).join("\n\n");

    const messages: ChatMessage[] = [];
    if (system) messages.push({ role: "system", content: system });
    for (const message of session.messages) {
      if (message.content.trim()) messages.push({ role: message.role, content: message.content });
    }
    const trimmed = buildContext(messages, llm.contextTokenBudget);

    const assistant = this.store.append(session.id, { role: "assistant", content: "" });
    if (!assistant) return;
    await this.streamApi(assistant, trimmed, llm, api);
  }

  // ---------- 归档对话 ----------

  /**
   * 把当前会话总结成精华，写入 `<wikiRoot>/raw/`，删除旧会话并新建一个
   * 自带归档笔记上下文的会话。
   */
  private async archiveSession(): Promise<void> {
    if (this.archiving) return;
    if (this.streaming) {
      new Notice("请先停止当前生成，再归档对话");
      return;
    }
    if (this.ingesting) {
      new Notice("请先等待素材整理完成，再归档对话", 3000);
      return;
    }
    const session = this.store.active();
    if (!session || session.messages.length === 0) {
      new Notice("当前会话还没有可归档的内容");
      return;
    }

    this.archiving = true;
    const archiveButton = this.archiveButton;
    if (archiveButton) {
      archiveButton.disabled = true;
      archiveButton.classList.add("is-loading");
      setIcon(archiveButton, "loader-2");
    }
    const notice = startProgressNotice("正在总结对话…", { showElapsed: true });
    this.setPending("正在总结对话…");
    let outcome: { text: string; duration: number } | null = null;
    try {
      const report = (text: string): void => {
        this.updatePendingText(text);
      };
      const backendId = this.currentBackendId();
      const summary = await this.summarizeSession(
        session,
        (status) => {
          const text = `正在总结对话 · ${status}`;
          notice.update(text);
          report(text);
        },
        (chars) => report(`正在总结对话 · 已收到 ${chars} 字`),
      );
      if (!summary) throw new Error("模型没有返回总结内容");

      notice.update("正在写入 Wiki 素材…");
      report("正在写入 Wiki 素材…");
      const at = Date.now();
      const messageCount = session.messages.length;
      await this.wiki.ensure();
      const base = joinVaultPath(wikiDir(this.wiki.root(), "raw"), archiveFileName(session.title, at));
      let path = base;
      let index = 1;
      while (await this.app.vault.adapter.exists(path)) {
        path = joinVaultPath(
          wikiDir(this.wiki.root(), "raw"),
          archiveFileName(session.title, at, index),
        );
        index += 1;
      }
      const content = renderArchiveNote({ title: session.title, summary, at, messageCount });
      const file = await this.app.vault.create(path, content);
      await this.wiki.appendLog("archive", `${session.title} → ${path}`);

      this.statsBySession.delete(session.id);
      this.store.remove(session.id);
      this.store.create(undefined, backendId);
      this.draftBackend = null;
      this.attached = [file];

      // 归档意味着开启全新上下文：关掉 ACP 代理会话，避免新会话仍记着旧对话
      for (const controller of this.acpControllers.values()) controller.close();
      this.acpControllers.clear();
      this.acp = null;

      this.renderAll();
      void this.saveSessions();
      outcome = { text: `已归档到 ${path}，并新建会话`, duration: 8000 };
    } catch (error) {
      outcome = { text: `归档失败：${errorMessage(error)}`, duration: 10000 };
    } finally {
      this.clearPending();
      notice.finish(outcome?.text, outcome?.duration);
      this.archiving = false;
      if (archiveButton) {
        archiveButton.disabled = false;
        archiveButton.classList.remove("is-loading");
        setIcon(archiveButton, "archive");
      }
    }
  }

  /** 用当前会话的后端生成精华总结；不写入会话消息 */
  private async summarizeSession(
    session: ChatSession,
    onProgress?: (status: string) => void,
    onChars?: (chars: number) => void,
  ): Promise<string> {
    const llm = this.plugin.settings.llm;
    const backendId = sessionBackendId(session.backend, llm);

    // 预算内保留最近的消息，避免把整段历史原样灌给模型
    const kept = buildContext(
      session.messages.filter((message) => message.content.trim()),
      llm.contextTokenBudget,
    );
    const transcript = buildArchiveTranscript(kept);
    if (!transcript) throw new Error("没有可总结的对话内容");
    return this.requestText(
      `${ARCHIVE_PROMPT}\n\n${transcript}`,
      backendId,
      onProgress,
      undefined,
      onChars,
    );
  }

  /** 一次性取文本：不写入对话历史、不渲染流式，供归档与批量 ingest 复用 */
  async requestText(
    prompt: string,
    backendId = this.currentBackendId(),
    onProgress?: (status: string) => void,
    maxTokens?: number,
    onChars?: (chars: number) => void,
  ): Promise<string> {
    const llm = this.plugin.settings.llm;
    const backend = parseBackendId(backendId);
    if (!backend) throw new Error("当前会话的后端无效，请重新选择");
    // 用于「执行中被停止」：HTTP 请求可 abort，ACP 走循环检查
    const signal = this.taskAbort?.signal;

    let text = "";
    if (backend.kind === "acp") {
      // ACP 代理默认带全套工具，一次性取文本任务必须按「纯文本」跑：
      // 否则它会去翻 Vault、自己写文件，Obsidian 文件监听重新索引 → 整个应用像卡死
      const controller = this.ensureAcpController(backend.id);
      controller.beginTextOnly();
      try {
        text = await this.collectAcpSummary(
          backend.id,
          `${ACP_TEXT_ONLY_NOTE}${prompt}`,
          onProgress,
          signal,
          onChars,
        );
      } finally {
        controller.endTextOnly();
      }
    } else {
      const preset = isPreset(backend.id) ? backend.id : llm.preset;
      const api = resolveApiBackend(llm, preset);
      if (!api.key) {
        throw new Error(`请先在设置面板为「${backendLabel(backendId)}」配置 API Key`);
      }
      onProgress?.("正在生成内容");
      try {
        for await (const event of createProvider(api.provider).stream({
          messages: [
            { role: "system", content: llm.systemPrompt },
            { role: "user", content: prompt },
          ],
          model: api.api.model.trim(),
          apiKey: api.key,
          baseUrl: api.api.baseUrl.trim(),
          temperature: 0.3,
          // 批量任务可显式放宽；普通对话仍沿用原来的 4096 上限
          maxTokens: maxTokens ?? Math.min(llm.maxTokens, 4096),
          signal,
        })) {
          if (event.type === "text") {
            text += event.text;
            // 让界面能显示「已收到 N 字」，长时间无输出时用户不会以为卡死
            onChars?.(text.length);
          } else if (event.type === "error") throw new Error(event.message);
        }
      } catch (error) {
        // 主动 abort 会以 AbortError 结束，统一换成「取消」语义
        if (signal?.aborted) throw new TaskCancelledError();
        throw error;
      }
    }

    return stripAgentNoise(text).trim();
  }

  async collectAcpSummary(
    runtimeId: string,
    prompt: string,
    onProgress?: (status: string) => void,
    signal?: AbortSignal,
    onChars?: (chars: number) => void,
  ): Promise<string> {
    const controller = this.ensureAcpController(runtimeId);

    let text = "";
    onProgress?.("正在启动 ACP 代理");
    try {
      for await (const update of controller.prompt(prompt)) {
        if (signal?.aborted) throw new TaskCancelledError();
        if (update.sessionUpdate === "agent_message_chunk") {
          const content = update.content as { type?: unknown; text?: unknown } | undefined;
          if (content && content.type === "text" && typeof content.text === "string") {
            if (!text) onProgress?.("正在生成内容");
            text += content.text;
            onChars?.(text.length);
          }
          continue;
        }
        if (update.sessionUpdate === "tool_call") {
          onProgress?.(`执行 ${update.title ?? update.toolCallId}`);
        } else if (update.sessionUpdate === "tool_call_update" && update.status) {
          onProgress?.(`${update.title ?? update.toolCallId}：${update.status}`);
        } else if (update.sessionUpdate === "agent_thought_chunk") {
          onProgress?.("代理正在思考");
        }
      }
    } catch (error) {
      this.acpControllers.get(runtimeId)?.close();
      this.acpControllers.delete(runtimeId);
      this.acp = null;
      // 连接被主动关闭 / 停止时提示「取消」而不是报错
      if (signal?.aborted) throw new TaskCancelledError();
      throw error;
    }
    if (signal?.aborted) throw new TaskCancelledError();
    return text;
  }

  /** 取（或建）某个 ACP 运行时对应的控制器；ingest 直写与一次性取文本共用同一个会话 */
  ensureAcpController(runtimeId: string): AcpController {
    let controller = this.acpControllers.get(runtimeId);
    if (!controller) {
      controller = new AcpController({ app: this.app, plugin: this.plugin, runtimeId });
      this.acpControllers.set(runtimeId, controller);
    }
    return controller;
  }

  // ---------- Wiki 斜杠命令 ----------

  private async handleSlash(command: ParsedSlashCommand, raw: string): Promise<void> {
    let session = this.store.active();
    if (!session) {
      session = this.store.create(undefined, this.currentBackendId());
      this.draftBackend = null;
    } else {
      this.store.setBackend(session.id, this.currentBackendId());
    }
    this.store.append(session.id, { role: "user", content: raw });
    this.renderAll();

    const runner = COMMAND_RUNNERS[command.name];
    if (!runner) return;
    await runner(this, session, command.arg);
  }

  /**
   * 文档内追问 / 拷打：找到或创建短篇专属的独立会话入口。
   * 不再复用执行 `/explore` 的主对话（避免追问把主对话上下文撑满）；
   * 只认带 `explorePath` 的「探索：标题」会话，找不到就新开一个，旧会话删了也能继续用。
   */
  ensureExploreEntry(path: string): { session: ChatSession; message: ChatMessage } | null {
    const existing = this.findDedicatedExploreSession(path);
    const existingTitle = existing?.messages.find(
      (item) => item.explore?.path === path,
    )?.explore?.title;
    const title = existingTitle || this.exploreDocTitle(path);
    const session =
      existing ??
      this.store.create(`探索：${title}`.slice(0, 24), this.currentBackendId(), path);
    let message = session.messages.find((item) => item.explore?.path === path) ?? null;
    if (!message) {
      const meta: ExploreMeta = { path, title, rounds: [], written: 0 };
      message = this.store.append(session.id, {
        role: "assistant",
        content: renderExploreChatEntry(meta),
        kind: "explore",
        explore: meta,
      });
    }
    if (!message) return null;
    if (this.store.active()?.id !== session.id) {
      this.store.setActive(session.id);
      this.renderAll();
    }
    void this.saveSessions();
    return { session, message };
  }

  /** 文档内追问的专属会话：优先当前会话（若就是本篇的），否则按列表找 */
  private findDedicatedExploreSession(path: string): ChatSession | null {
    const matches = (session: ChatSession): boolean =>
      session.explorePath === path ||
      // 兼容旧版已创建但没写 explorePath 的「探索：标题」独立会话
      (!session.explorePath &&
        session.title.startsWith("探索：") &&
        session.messages.some((item) => item.explore?.path === path));
    const active = this.store.active();
    const found =
      active && matches(active) ? active : this.store.list().find((session) => matches(session));
    if (!found) return null;
    if (found.explorePath !== path) found.explorePath = path;
    return found;
  }

  private exploreDocTitle(path: string): string {
    const file = this.app.vault.getAbstractFileByPath(path);
    const cache = file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
    const heading = cache?.headings?.find((item) => item.level === 1)?.heading?.trim();
    const fallback =
      file instanceof TFile ? file.basename : (path.split("/").pop()?.replace(/\.md$/i, "") ?? "");
    return heading || fallback || "探索短篇";
  }

  finishLocal(session: ChatSession, content: string, kind?: "ingest"): void {
    this.store.append(session.id, {
      role: "assistant",
      content,
      ...(kind ? { kind } : {}),
    });
    this.renderMessages();
    this.scrollToBottom();
    void this.saveSessions();
  }


  resolveNote(arg: string): TFile | null {
    const target = arg.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
    if (!target) return this.app.workspace.getActiveFile();

    const direct = this.app.vault.getAbstractFileByPath(
      target.endsWith(".md") ? target : `${target}.md`,
    );
    if (direct instanceof TFile) return direct;
    const activePath = this.app.workspace.getActiveFile()?.path ?? "";
    return this.app.metadataCache.getFirstLinkpathDest(target, activePath);
  }

  /** 一次性请求：不进对话历史，流式写入新助手消息，返回最终内容 */
  async runScoped(session: ChatSession, prompt: string): Promise<string> {
    const assistant = this.store.append(session.id, { role: "assistant", content: "" });
    if (!assistant) return "";
    const llm = this.plugin.settings.llm;
    const backendId = sessionBackendId(session.backend, llm);
    const backend = parseBackendId(backendId);

    if (backend?.kind === "acp") {
      await this.streamAcp(assistant, prompt, backend.id);
      return assistant.content;
    }

    const preset = backend && isPreset(backend.id) ? backend.id : llm.preset;
    const api = resolveApiBackend(llm, preset);
    if (!api.key || !api.api.baseUrl.trim() || !api.api.model.trim()) {
      assistant.content = `请先在设置面板为「${backendLabel(backendId)}」配置 API Key、Base URL 与模型。`;
      this.renderMessages();
      return assistant.content;
    }

    const messages: ChatMessage[] = [];
    if (llm.systemPrompt.trim()) {
      messages.push({ role: "system", content: llm.systemPrompt.trim() });
    }
    messages.push({ role: "user", content: prompt });
    await this.streamApi(assistant, buildContext(messages, llm.contextTokenBudget), llm, api);
    return assistant.content;
  }

  // ---------- 流式实现 ----------

  private beginStreaming(cacheSupported: boolean): AbortController {
    const controller = new AbortController();
    this.abortController = controller;
    this.stopped = false;
    this.streaming = true;
    this.liveStats = { speed: null, usage: {}, cacheSupported };
    this.statsSessionId = this.store.active()?.id ?? null;
    this.streamStartedAt = Date.now();
    this.firstTokenAt = 0;
    this.updateSendButton();
    this.renderAll();
    this.renderer.captureStreamingEl();
    return controller;
  }

  private finishStream(assistant: ChatMessage, emptyText = "（无输出）"): void {
    assistant.content = stripAgentNoise(assistant.content);
    if (!assistant.content.trim()) {
      assistant.content = this.stopped ? "（已停止生成）" : emptyText;
    }
    this.finalizeStats(assistant.content);
    this.streaming = false;
    this.stopped = false;
    this.abortController = null;
    this.renderer.resetStream();
    this.updateSendButton();
    this.renderMessages();
    this.renderTokenUsage();
    this.renderStats();
    void this.saveSessions();
  }

  /** 按实际 output token 或文本估算结算吞吐，并把本次统计记到会话上 */
  private finalizeStats(content: string): void {
    const stats = this.liveStats;
    if (!stats) return;

    const tokens = stats.usage.completionTokens ?? estimateTokens(content);
    const speed = tokensPerSecond(tokens, Date.now() - (this.firstTokenAt || this.streamStartedAt));
    if (speed !== null) stats.speed = speed;
    stats.durationMs = Date.now() - this.streamStartedAt;

    if (this.statsSessionId) this.statsBySession.set(this.statsSessionId, stats);
    this.liveStats = null;
    this.statsSessionId = null;
  }

  private async streamApi(
    assistant: ChatMessage,
    messages: ChatMessage[],
    llm: LLMModuleSettings,
    backend: ApiBackendConfig,
  ): Promise<void> {
    const controller = this.beginStreaming(true);

    try {
      for await (const event of createProvider(backend.provider).stream({
        messages,
        model: backend.api.model.trim(),
        apiKey: backend.key,
        baseUrl: backend.api.baseUrl.trim(),
        temperature: llm.temperature,
        maxTokens: llm.maxTokens,
        signal: controller.signal,
      })) {
        if (event.type === "text") {
          if (!this.firstTokenAt) this.firstTokenAt = Date.now();
          assistant.content += event.text;
          this.scheduleStreamRender();
        } else if (event.type === "usage") {
          if (this.liveStats) {
            this.liveStats.usage = { ...this.liveStats.usage, ...event.usage };
          }
        } else if (event.type === "error") {
          assistant.content += `\n\n> 请求失败：${event.message}`;
          new Notice(`LLM 请求失败：${event.message}`, 8000);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && !this.stopped) {
        const message = errorMessage(error);
        assistant.content += `\n\n> 请求失败：${message}`;
        new Notice(`LLM 请求失败：${message}`, 8000);
      }
    } finally {
      this.finishStream(assistant);
    }
  }

  private async streamAcp(
    assistant: ChatMessage,
    prompt: string,
    runtimeId: string,
  ): Promise<void> {
    this.beginStreaming(false);
    this.setPending("正在启动 ACP 代理");
    try {
      let controller = this.acpControllers.get(runtimeId);
      if (!controller) {
        controller = new AcpController({
          app: this.app,
          plugin: this.plugin,
          runtimeId,
        });
        this.acpControllers.set(runtimeId, controller);
      }
      this.acp = controller;
      for await (const update of controller.prompt(prompt)) {
        this.applyAcpUpdate(assistant, update);
      }
    } catch (error) {
      this.acpControllers.get(runtimeId)?.close();
      this.acpControllers.delete(runtimeId);
      this.acp = null;
      if (!this.stopped) {
        const message = errorMessage(error);
        assistant.content += `\n\n> ACP 请求失败：${message}`;
        new Notice(`ACP 请求失败：${message}`, 10000);
      }
    } finally {
      this.clearPending();
      if (this.stopped) {
        this.acpControllers.get(runtimeId)?.close();
      this.acpControllers.delete(runtimeId);
        this.acp = null;
      }
      this.finishStream(assistant, "（ACP 未返回内容）");
    }
  }

  private applyAcpUpdate(assistant: ChatMessage, update: AcpSessionUpdate): void {
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const content = update.content as { type?: unknown; text?: unknown } | undefined;
        if (content && content.type === "text" && typeof content.text === "string") {
          if (!this.firstTokenAt) this.firstTokenAt = Date.now();
          // 正文已开始出现，清掉「启动代理」状态行，避免遮挡回复
          if (this.renderer.hasPending()) this.clearPending();
          assistant.content += content.text;
          this.scheduleStreamRender();
        }
        break;
      }
      case "agent_thought_chunk":
        this.setPending("代理正在思考");
        break;
      case "tool_call": {
        const title = update.title ?? update.toolCallId;
        this.setPending(`执行 ${title}`);
        assistant.content += `\n\n> 🛠 ${title}${update.status ? `（${update.status}）` : ""}`;
        this.scheduleStreamRender();
        break;
      }
      case "tool_call_update": {
        if (update.status) {
          this.setPending(`${update.title ?? update.toolCallId}：${update.status}`);
          assistant.content += `\n> ↳ ${update.title ?? update.toolCallId}：${update.status}`;
          this.scheduleStreamRender();
        }
        break;
      }
      case "plan": {
        if (Array.isArray(update.entries)) {
          this.setPending("更新执行计划");
          void this.acp?.syncPlan(update.entries).catch((error) => {
            console.warn("[obplugin] 同步待办失败", error);
          });
        }
        break;
      }
      default:
        break;
    }
  }

  private captureStreamingEl(): void {
    this.renderer.captureStreamingEl();
  }

  private scheduleStreamRender(): void {
    this.renderer.scheduleStreamRender();
  }

  /** 流式过程中持续刷新吞吐；样本不足时保留上一次值 */
  private updateLiveSpeed(content: string): void {
    if (!this.liveStats || !this.firstTokenAt) return;
    const speed = tokensPerSecond(estimateTokens(content), Date.now() - this.firstTokenAt);
    if (speed === null) return;
    this.liveStats.speed = speed;
    this.renderStats();
  }

  private stop(): void {
    this.stopped = true;
    this.abortController?.abort();
    this.acp?.stop();
    this.clearPending();
    for (const controller of this.acpControllers.values()) controller.close();
    this.acpControllers.clear();
    this.acp = null;
  }

  /** 进入斜杠指令：占用执行锁并准备取消信号 */
  beginTask(): void {
    this.taskAbort = new AbortController();
    this.cancelling = false;
    this.ingesting = true;
    this.updateSendButton();
  }

  /** 斜杠指令收尾：释放执行锁与取消信号 */
  endTask(): void {
    this.taskAbort = null;
    this.ingesting = false;
    this.cancelling = false;
    this.updateSendButton();
  }

  /** 任务被用户取消时抛哨兵错误，让各处 catch 能区分「取消」与「失败」 */
  assertActive(): void {
    if (this.taskAbort?.signal.aborted) throw new TaskCancelledError();
  }

  /**
   * 指令执行中按停止：先中断模型请求，再让任务在下一个检查点退出。
   * 已经写入磁盘的部分由执行前快照兜底，可回滚。
   */
  private cancelTask(): void {
    // 只处理真正的斜杠指令；流式问答由 stop() 负责
    if (!this.ingesting || this.cancelling || !this.taskAbort) return;
    this.cancelling = true;
    this.taskAbort?.abort();
    // ACP：先请代理停当前会话，再关连接（关连接会 reject 挂起请求，循环随即结束）
    for (const controller of this.acpControllers.values()) controller.stop();
    this.acpControllers.clear();
    this.acp = null;
    this.updateSendButton();
    this.setPending("正在取消…");
  }

  /** 把附加笔记与用户文本里 @[[笔记]] 引用的内容拼成上下文字符串 */
  private async buildAttachedContext(text: string): Promise<string> {
    const files = new Map<string, TFile>();
    for (const file of this.attached) files.set(file.path, file);

    const sourcePath = this.app.workspace.getActiveFile()?.path ?? "";
    const pattern = /\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g;
    let match: RegExpExecArray | null = pattern.exec(text);
    while (match !== null) {
      const target = this.app.metadataCache.getFirstLinkpathDest(match[1].trim(), sourcePath);
      if (target) files.set(target.path, target);
      match = pattern.exec(text);
    }

    if (files.size === 0) return "";

    const blocks = ["以下是用户附加的笔记内容，仅作参考："];
    for (const file of files.values()) {
      try {
        const content = await this.app.vault.cachedRead(file);
        const clipped =
          content.length > MAX_NOTE_CHARS
            ? `${content.slice(0, MAX_NOTE_CHARS)}\n\n…（内容已截断）`
            : content;
        blocks.push(`## [[${file.path}]]\n\n${clipped}`);
      } catch (error) {
        console.warn("[obplugin] 读取附加笔记失败", file.path, error);
      }
    }
    return blocks.join("\n\n");
  }

  // ---------- 会话操作 ----------

  private newSession(): void {
    if (this.streaming) {
      new Notice("请先停止当前回复");
      return;
    }
    const backend = this.draftBackend || this.currentBackendId();
    this.store.create(undefined, backend);
    this.draftBackend = null;
    this.clearPending();
    this.renderAll();
    void this.saveSessions();
    this.composerEl?.focus();
  }

  private renameSession(): void {
    const session = this.store.active();
    if (!session) {
      new Notice("当前没有会话");
      return;
    }
    new TextPromptModal(this.app, "重命名会话", session.title, (value) => {
      this.store.rename(session.id, value);
      this.renderAll();
      void this.saveSessions();
    }).open();
  }

  private deleteSession(): void {
    const session = this.store.active();
    if (!session) {
      new Notice("当前没有会话");
      return;
    }
    confirmAction(this.app, {
      title: "删除会话",
      message: `确定删除「${session.title}」？该操作不可撤销。`,
      cta: "删除",
      onConfirm: () => {
        this.store.remove(session.id);
        this.renderAll();
        void this.saveSessions();
      },
    });
  }

  private forkSession(): void {
    if (this.streaming) {
      new Notice("请先停止当前回复");
      return;
    }
    const session = this.store.active();
    if (!session || session.messages.length === 0) {
      new Notice("当前会话没有可分支的内容");
      return;
    }

    const points = session.messages
      .map((message, index) => ({ message, index }))
      .filter(({ message }) => message.role !== "system" && message.content.trim())
      .map(({ message, index }) => ({
        index,
        role: message.role as "user" | "assistant",
        preview: message.content.replace(/\s+/g, " ").trim().slice(0, 80),
      }));
    if (points.length === 0) {
      new Notice("当前会话没有可分支的内容");
      return;
    }

    new BranchModal(this.app, points, (cut) => {
      this.store.fork(session.id, cut);
      this.renderAll();
      void this.saveSessions();
    }).open();
  }

  private async regenerate(index: number): Promise<void> {
    if (this.streaming || this.ingesting) return;
    const session = this.store.active();
    if (!session) return;

    // index 是助手消息位置：保留它之前的内容，重新请求
    this.store.truncate(session.id, index);
    const last = session.messages[session.messages.length - 1];
    if (!last || last.role !== "user") {
      new Notice("没有可重新生成的问题");
      return;
    }
    await this.runCompletion(session);
  }

  // ---------- 消息操作 ----------

  private async copy(text: string): Promise<void> {
    const copied = await writeClipboardText(text);
    new Notice(copied ? "已复制" : "复制失败，请手动选择文本");
  }

  private insert(text: string): void {
    const editor = this.app.workspace.activeEditor?.editor;
    if (!editor) {
      new Notice("请先打开一篇笔记");
      return;
    }
    editor.replaceSelection(text);
    new Notice("已插入到当前笔记");
  }

  private pickNote(): void {
    new NoteSuggestModal(this.app, (file) => {
      if (!this.attached.some((item) => item.path === file.path)) this.attached.push(file);
      this.renderContext();
    }).open();
  }

  // ---------- 持久化 ----------

  private sessionsPath(): string {
    return `${this.app.vault.configDir}/plugins/${this.plugin.manifest.id}/${SESSIONS_FILE}`;
  }

  private async loadSessions(): Promise<void> {
    try {
      const adapter = this.app.vault.adapter;
      const path = this.sessionsPath();
      if (!(await adapter.exists(path))) return;
      const raw = await adapter.read(path);
      this.store = SessionStore.fromSnapshot(JSON.parse(raw));
    } catch (error) {
      console.warn("[obplugin] 读取 LLM 会话失败", error);
    }
  }

  /** 串行写入，失败通过 Notice 告知用户；队列内部吞掉错误，void 调用不会产生未处理拒绝 */
  saveSessions(): Promise<void> {
    const snapshot = JSON.stringify(this.store.toSnapshot());
    this.sessionWriteQueue = this.sessionWriteQueue.then(async () => {
      try {
        await this.app.vault.adapter.write(this.sessionsPath(), snapshot);
      } catch (error) {
        console.warn("[obplugin] 保存 LLM 会话失败", error);
        new Notice(`保存会话失败：${errorMessage(error)}`);
      }
    });
    return this.sessionWriteQueue;
  }
}


