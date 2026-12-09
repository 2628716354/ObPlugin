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
import {
  ItemView,
  MarkdownRenderer,
  Menu,
  Notice,
  setIcon,
  setTooltip,
  TFile,
  WorkspaceLeaf,
} from "obsidian";
import type { FeatureHost } from "../../../core/feature";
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
  changeOf,
  errorMessage,
  formatChangeStat,
  formatMessageTime,
  formatTokenCount,
  isTaskCancelled,
  makeIngestId,
  pageChangeLabel,
  snapshotOf,
  stripAgentNoise,
  TaskCancelledError,
  type IngestChange,
} from "./chat-utils";
import { SessionStore, type ChatSession } from "../llm/sessions";
import { cacheHitRate, contextRatio, tokensPerSecond } from "../llm/stats";
import type { ChatMessage, ChatRole, StreamUsage } from "../llm/types";
import {
  ARCHIVE_PROMPT,
  archiveFileName,
  buildArchiveTranscript,
  renderArchiveNote,
} from "../logic/archive";
import {
  appendExploreReview,
  buildAskPrompt,
  buildExplorePrompt,
  buildGrillEvaluatePrompt,
  buildGrillPrompt,
  exploreDraftFileName,
  MAX_EXPLORE_QUESTIONS,
  parseExploreEssay,
  parseQuestions,
  renderExploreNote,
  stripExploreReview,
  type ExploreQA,
} from "../logic/explore";
import {
  buildAgentIngestPrompt,
  buildIngestPrompt,
  type IngestTagOptions,
  diffPageSnapshots,
  mergeIngestPages,
  parseIngestResponse,
  splitIngestContent,
  validateIngestPages,
  type IngestPage,
} from "../logic/ingest";
import {
  WIKI_DIRS,
  WIKI_INDEX_FILE,
  isUnder,
  joinVaultPath,
  titleFromPath,
  wikiDir,
  wikiSnapshotPaths,
} from "../logic/paths";
import { buildLintPrompt, parseLintPlan } from "../logic/lint-agent";
import { selectQueryContext } from "../logic/query";
import { removeFrontmatterKeys } from "../logic/tags";
import {
  parseSlashCommand,
  visibleSlashCommands,
  type ParsedSlashCommand,
  type SlashCommandInfo,
} from "../logic/slash";
import { RUNTIMES } from "../runtime/agent";
import { getRuntimeStatus } from "../runtime/runtime";
import { AcpController } from "./acp-controller";
import {
  BranchModal,
  ConfirmModal,
  DiffModal,
  NoteSuggestModal,
  QuestionsModal,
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

export const VIEW_TYPE_LLM_CHAT = "obplugin-llm-chat";

const SESSIONS_FILE = "llm-sessions.json";
/** 单篇笔记带入上下文的最大字符数，避免一篇长文直接撑爆预算 */
const MAX_NOTE_CHARS = 8000;

const ROLE_LABELS: Record<ChatRole, string> = {
  system: "系统",
  user: "你",
  assistant: "助手",
};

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
interface PendingWikiSnapshot {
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
  private readonly plugin: FeatureHost;
  private store = new SessionStore();
  /** 会话落盘串行队列：十余处调用点不能并发写同一个 llm-sessions.json */
  private sessionWriteQueue: Promise<void> = Promise.resolve();
  private attached: TFile[] = [];
  private streaming = false;
  private abortController: AbortController | null = null;
  private streamTimer: number | null = null;
  private streamingEl: HTMLElement | null = null;
  /** 执行中状态行：显示「正在启动代理 / 执行工具 X / 生成中」并带秒数 */
  private pendingText = "";
  private pendingSince = 0;
  private pendingTimer: number | null = null;
  private pendingEl: HTMLElement | null = null;
  private acp: AcpController | null = null;
  private acpControllers = new Map<string, AcpController>();
  private stopped = false;
  private readonly wiki: WikiService;

  private sessionSelect: HTMLSelectElement | null = null;
  private messagesEl: HTMLElement | null = null;
  /** 用户是否停在消息底部；否时流式输出不再抢占滚动条 */
  private pinnedToBottom = true;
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
  private ingesting = false;
  /** 斜杠指令的取消信号：置位后任务在检查点退出，不再写盘 */
  private taskAbort: AbortController | null = null;
  /** 已发出取消、还在收尾（禁用按钮，避免重复点击） */
  private cancelling = false;
  /** Vault 不是 Git 仓库的提示只弹一次，避免每次打扰 */
  private gitHintShown = false;
  /** 消息内容 → 本次 ingest 各页面改动（仅内存，重开面板后不再提供） */
  private ingestChanges = new Map<string, IngestChange[]>();
  /** 落盘的 ingest 快照记录：重启后仍可用 Git 查看历史改动 */
  private ingestHistory: IngestSnapshotRecord[] = [];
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
  private draftBackend: string | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: FeatureHost) {
    super(leaf);
    this.plugin = plugin;
    this.wiki = new WikiService(plugin.app, () => plugin.settings.llm.wikiRoot);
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
    this.ingestHistory = await readIngestHistory(this.app, this.plugin.manifest.id);
    this.renderAll();
  }

  async onClose(): Promise<void> {
    this.abortController?.abort();
    // 斜杠指令也随面板关闭中断，避免后台继续写 Wiki
    this.taskAbort?.abort();
    this.clearPending();
    // 面板中途关闭时流式节流定时器可能仍在排队，必须清掉
    if (this.streamTimer !== null) {
      window.clearTimeout(this.streamTimer);
      this.streamTimer = null;
    }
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

    this.messagesEl = root.createDiv({ cls: "obplugin-chat-messages" });
    this.messagesEl.addEventListener("scroll", () => {
      this.pinnedToBottom = this.isNearBottom();
    });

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

    const archive = model.createEl("button", { cls: "obplugin-chat-archive", type: "button" });
    setTooltip(archive, "总结当前会话，归档到 Wiki 原始素材，并新建会话");
    setIcon(archive, "archive");
    archive.addEventListener("click", () => void this.archiveSession());
    this.archiveButton = archive;

    const addFile = top.createEl("button", {
      cls: "obplugin-chat-addfile",
      type: "button",
    });
    addFile.setAttribute("aria-label", "附加笔记");
    setTooltip(addFile, "附加笔记");
    setIcon(addFile, "paperclip");
    addFile.addEventListener("click", () => this.pickNote());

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
    this.sendButton = footer.createEl("button", {
      cls: "obplugin-chat-send",
      type: "button",
    });
    this.sendButton.setAttribute("aria-label", "发送");
    this.sendButton.addEventListener("click", () => {
      if (this.streaming) this.stop();
      else if (this.ingesting) this.cancelTask();
      else void this.send();
    });
  }

  private createIconButton(
    parent: HTMLElement,
    icon: string,
    tooltip: string,
    handler: () => void,
    danger = false,
  ): HTMLButtonElement {
    const button = parent.createEl("button", { cls: "obplugin-chat-icon-btn", type: "button" });
    if (danger) button.addClass("is-danger");
    setTooltip(button, tooltip);
    setIcon(button, icon);
    button.addEventListener("click", handler);
    return button;
  }

  // ---------- 渲染 ----------

  private renderAll(): void {
    // 整视图重绘都是用户主动操作（发送、切会话、开流），此时回到最新
    this.pinnedToBottom = true;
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
    setTooltip(this.statSpeedEl, "最近一次回复的生成速度（估算）");

    // 中间项：直连后端显示缓存命中率；ACP 不回传 usage，改显示本次耗时（更有用）
    if (!stats) {
      this.statCacheEl.setText("耗时 —");
      setTooltip(this.statCacheEl, "发送一次请求后显示缓存命中率或耗时");
    } else if (!stats.cacheSupported) {
      const seconds = stats.durationMs ? (stats.durationMs / 1000).toFixed(1) : null;
      this.statCacheEl.setText(seconds ? `耗时 ${seconds}s` : "耗时 —");
      setTooltip(
        this.statCacheEl,
        "ACP 运行时不回传 usage，无法统计缓存命中率，这里显示本次回复耗时",
      );
    } else {
      const rate = cacheHitRate(stats.usage);
      this.statCacheEl.setText(rate === null ? "缓存 —" : `缓存 ${Math.round(rate * 100)}%`);
      setTooltip(
        this.statCacheEl,
        rate === null
          ? "本次响应没有返回 usage"
          : `命中 ${formatTokenCount(stats.usage.cacheHitTokens ?? 0)} / ${formatTokenCount(stats.usage.promptTokens ?? 0)} tokens`,
      );
    }

    const { used, budget, ratio } = this.contextUsage();
    this.statContextEl.setText(`${Math.round(ratio * 100)}%`);
    setTooltip(
      this.statContextEl,
      `上下文约 ${formatTokenCount(used)} / ${formatTokenCount(budget)} tokens`,
    );
  }

  /** 当前会话（或草稿）选择的后端 id */
  private currentBackendId(): string {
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
    setTooltip(button, backendLabel(current));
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

  private renderMessages(): void {
    const container = this.messagesEl;
    if (!container) return;

    container.empty();
    this.pendingEl = null;
    const session = this.store.active();
    if (!session || session.messages.length === 0) {
      container.createDiv({
        cls: "obplugin-chat-empty",
        text: "开始一段新对话。输入问题，或用 @[[笔记]] 引用笔记作为上下文。",
      });
      this.renderPending();
      return;
    }

    for (const [index, message] of session.messages.entries()) {
      this.renderMessage(container, message, index);
    }
    this.renderPending();
    this.scrollToBottom();
  }

  /** 设置执行中状态（空串表示清除）；相同文本不重置计时 */
  private setPending(text: string): void {
    if (!text) {
      this.clearPending();
      return;
    }
    if (this.pendingText !== text) {
      this.pendingText = text;
      this.pendingSince = Date.now();
    }
    this.renderPending();
    if (this.pendingTimer === null) {
      this.pendingTimer = window.setInterval(() => this.renderPending(), 1000);
    }
  }

  private clearPending(): void {
    this.pendingText = "";
    this.pendingSince = 0;
    if (this.pendingTimer !== null) {
      window.clearInterval(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.pendingEl?.remove();
    this.pendingEl = null;
  }

  private renderPending(): void {
    const container = this.messagesEl;
    if (!container) return;
    if (!this.pendingText) {
      this.pendingEl?.remove();
      this.pendingEl = null;
      return;
    }
    if (!this.pendingEl || !this.pendingEl.isConnected) {
      this.pendingEl = container.createDiv({ cls: "obplugin-chat-pending" });
    } else if (this.pendingEl.parentElement !== container) {
      container.appendChild(this.pendingEl);
    }
    const seconds = this.pendingSince ? Math.round((Date.now() - this.pendingSince) / 1000) : 0;
    this.pendingEl.setText(`⏳ ${this.pendingText}（${seconds}s）`);
    this.scrollToBottom();
  }

  private renderMessage(container: HTMLElement, message: ChatMessage, index: number): void {
    const row = container.createDiv({ cls: `obplugin-chat-msg obplugin-chat-msg--${message.role}` });
    const head = row.createDiv({ cls: "obplugin-chat-msg-head" });
    head.createDiv({ cls: "obplugin-chat-role", text: ROLE_LABELS[message.role] });

    // 探索短篇：右键进入 ask / grill me / 写回短篇闭环
    if (message.kind === "explore" && message.explore) {
      const meta = message.explore;
      row.addClass("obplugin-chat-msg--explore");
      head.createDiv({
        cls: "obplugin-chat-explore-badge",
        text: `问答 ${meta.rounds.length} 轮${meta.written > 0 ? ` · 已写回 ${meta.written}` : ""} · 右键继续`,
      });
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.showExploreMenu(event, message);
      });
    }

    const content = row.createDiv({ cls: "obplugin-chat-content" });
    if (message.role === "assistant" && message.content) {
      content.addClass("markdown-rendered");
      void MarkdownRenderer.render(this.app, message.content, content, "", this).then(() => {
        this.bindInternalLinks(content);
        this.bindIngestChanges(content, message.content);
      });
    } else {
      // 流式输出期间用纯文本 + pre-wrap，结束后再统一走 Markdown
      content.addClass("obplugin-chat-content--plain");
      content.setText(message.content);
    }

    if (message.role === "user") {
      const session = this.store.active();
      const reply = session?.messages[index + 1];
      if (
        reply &&
        reply.role === "assistant" &&
        reply.content &&
        !this.streaming &&
        !this.ingesting &&
        reply.kind !== "explore" &&
        !this.isIngestMessage(reply)
      ) {
        const actions = head.createDiv({ cls: "obplugin-chat-msg-actions" });
        this.createMessageButton(actions, "复制", () => void this.copy(reply.content));
        this.createMessageButton(actions, "插入", () => this.insert(reply.content));
        this.createMessageButton(actions, "重新生成", () => void this.regenerate(index + 1));
      }

      // 时间戳只标在用户消息上，放在头部最右侧（旧会话没有 at 字段则不显示）
      if (message.at) {
        const time = formatMessageTime(message.at);
        if (time) head.createDiv({ cls: "obplugin-chat-time", text: time });
      }
    }
  }

  /** 判断是否 ingest 结果消息（旧消息没有 kind，用内容前缀兜底） */
  private isIngestMessage(message: ChatMessage): boolean {
    if (message.kind === "ingest") return true;
    if (this.ingestChanges.has(message.content)) return true;
    if (this.ingestHistory.some((item) => item.message === message.content)) return true;
    return /^(批量整理完成：|已写入 \d+ 个 Wiki 页面)/.test(message.content);
  }

  /** 自定义视图里的内部链接不会自动跳转，显式绑定到主窗口打开 */
  private bindInternalLinks(content: HTMLElement): void {
    content.querySelectorAll<HTMLAnchorElement>("a.internal-link").forEach((anchor) => {
      anchor.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const href = anchor.getAttribute("data-href") ?? anchor.getAttribute("href");
        if (href) void this.openWikiLink(href);
      });
    });
  }

  /** 记住某条消息的 ingest 改动；最多保留 20 条，避免长会话占满内存 */
  private rememberChanges(content: string, changes: IngestChange[]): void {
    this.ingestChanges.set(content, changes);
    while (this.ingestChanges.size > 20) {
      const oldest = this.ingestChanges.keys().next().value;
      if (typeof oldest !== "string") break;
      this.ingestChanges.delete(oldest);
    }
  }

  /**
   * 给 ingest 结果里的页面链接追加「查看改动」按钮。
   * 优先用落盘的 Git 快照记录（重启后仍可用），非 Git 仓库退回内存快照。
   */
  private bindIngestChanges(contentEl: HTMLElement, messageContent: string): void {
    const memory = this.ingestChanges.get(messageContent) ?? [];
    const record = this.ingestHistory.find((item) => item.message === messageContent);
    if (memory.length === 0 && !record) return;

    const memoryByPath = new Map(memory.map((change) => [change.path, change]));
    const historyPaths = new Set([...(record?.created ?? []), ...(record?.updated ?? [])]);

    contentEl.querySelectorAll<HTMLAnchorElement>("a.internal-link").forEach((anchor) => {
      const item = anchor.closest("li");
      if (item?.querySelector(".obplugin-chat-diff-btn")) return;
      const href = (anchor.getAttribute("data-href") ?? anchor.getAttribute("href") ?? "").split(
        "#",
      )[0];
      if (!href) return;

      const fullPath = href.endsWith(".md") ? href : `${href}.md`;
      const memoryChange = memoryByPath.get(href) ?? memoryByPath.get(fullPath);
      const historyPath =
        record && (historyPaths.has(href) ? href : historyPaths.has(fullPath) ? fullPath : null);
      if (!memoryChange && !historyPath) return;

      const button = document.createElement("button");
      button.type = "button";
      button.className = "obplugin-chat-diff-btn";
      setTooltip(button, "查看本次改动");
      setIcon(button, "eye");
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (record && historyPath) {
          this.openGitDiff(record, historyPath);
          return;
        }
        if (!memoryChange) return;
        new DiffModal(this.app, memoryChange.path, memoryChange.before, memoryChange.after).open();
      });

      if (item) {
        item.classList.add("obplugin-chat-diff-item");
        item.parentElement?.classList.add("obplugin-chat-diff-list");
        item.parentElement?.closest("li")?.classList.add("obplugin-chat-diff-group");
        item.insertBefore(button, item.firstChild);

        // 把链接后的「（新建） +N / -M」收进右侧标记，避免标题换行时标记单独成行
        const meta = document.createElement("span");
        meta.className = "obplugin-chat-diff-meta";
        let cursor = anchor.nextSibling;
        while (cursor) {
          const next = cursor.nextSibling;
          if (cursor.nodeType === Node.ELEMENT_NODE && (cursor as Element).tagName !== "CODE") {
            break;
          }
          meta.appendChild(cursor);
          cursor = next;
        }
        if (meta.childNodes.length > 0) item.appendChild(meta);
      } else {
        anchor.insertAdjacentElement("afterend", button);
      }
    });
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
  private async openWikiLink(href: string): Promise<void> {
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

  private createMessageButton(parent: HTMLElement, label: string, handler: () => void): void {
    const button = parent.createEl("button", {
      cls: "obplugin-chat-msg-btn",
      text: label,
      type: "button",
    });
    button.addEventListener("click", handler);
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
    this.sendButton.empty();
    setIcon(this.sendButton, stoppable ? "square" : "arrow-up");
    this.sendButton.setAttribute("aria-label", stoppable ? "停止" : "发送");
    this.sendButton.toggleClass("obplugin-chat-stop", stoppable);
    this.sendButton.disabled = this.cancelling;
  }

  private isNearBottom(): boolean {
    const el = this.messagesEl;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  }

  /** 只有用户本来就停在底部时才跟随新内容；否则让他自由查看旧消息 */
  private scrollToBottom(): void {
    if (!this.messagesEl || !this.pinnedToBottom) return;
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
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
    if (this.archiveButton) this.archiveButton.disabled = true;
    const notice = new Notice("正在总结对话…", 0);
    try {
      const backendId = this.currentBackendId();
      const summary = await this.summarizeSession(session);
      if (!summary) throw new Error("模型没有返回总结内容");

      const at = Date.now();
      const messageCount = session.messages.length;
      await this.wiki.ensure();
      const path = joinVaultPath(
        wikiDir(this.wiki.root(), "raw"),
        archiveFileName(session.title, at),
      );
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
      new Notice(`已归档到 ${path}，并新建会话`, 8000);
    } catch (error) {
      new Notice(`归档失败：${errorMessage(error)}`, 10000);
    } finally {
      notice.hide();
      this.archiving = false;
      if (this.archiveButton) this.archiveButton.disabled = false;
    }
  }

  /** 用当前会话的后端生成精华总结；不写入会话消息 */
  private async summarizeSession(session: ChatSession): Promise<string> {
    const llm = this.plugin.settings.llm;
    const backendId = sessionBackendId(session.backend, llm);

    // 预算内保留最近的消息，避免把整段历史原样灌给模型
    const kept = buildContext(
      session.messages.filter((message) => message.content.trim()),
      llm.contextTokenBudget,
    );
    const transcript = buildArchiveTranscript(kept);
    if (!transcript) throw new Error("没有可总结的对话内容");
    return this.requestText(`${ARCHIVE_PROMPT}\n\n${transcript}`, backendId);
  }

  /** 一次性取文本：不写入对话历史、不渲染流式，供归档与批量 ingest 复用 */
  private async requestText(
    prompt: string,
    backendId = this.currentBackendId(),
    onProgress?: (status: string) => void,
    maxTokens?: number,
  ): Promise<string> {
    const llm = this.plugin.settings.llm;
    const backend = parseBackendId(backendId);
    if (!backend) throw new Error("当前会话的后端无效，请重新选择");
    // 用于「执行中被停止」：HTTP 请求可 abort，ACP 走循环检查
    const signal = this.taskAbort?.signal;

    let text = "";
    if (backend.kind === "acp") {
      text = await this.collectAcpSummary(backend.id, prompt, onProgress, signal);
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
          if (event.type === "text") text += event.text;
          else if (event.type === "error") throw new Error(event.message);
        }
      } catch (error) {
        // 主动 abort 会以 AbortError 结束，统一换成「取消」语义
        if (signal?.aborted) throw new TaskCancelledError();
        throw error;
      }
    }

    return stripAgentNoise(text).trim();
  }

  private async collectAcpSummary(
    runtimeId: string,
    prompt: string,
    onProgress?: (status: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    let controller = this.acpControllers.get(runtimeId);
    if (!controller) {
      controller = new AcpController({ app: this.app, plugin: this.plugin, runtimeId });
      this.acpControllers.set(runtimeId, controller);
    }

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

    if (command.name === "init") {
      let snapshot: PendingWikiSnapshot | null = null;
      let message = "";
      try {
        snapshot = await this.beginWikiSnapshot("初始化");
        const result = await this.wiki.ensure();
        await this.wiki.appendLog("init", `初始化完成，新建 ${result.created.length} 项`);
        message = [
          "Wiki 已初始化。",
          "",
          `- 根目录：\`${this.wiki.root() || "Vault 根目录"}\``,
          `- 子目录：${Object.values(WIKI_DIRS).join(" / ")}`,
          `- 新建：${result.created.length} 项`,
          `- 已存在跳过：${result.skipped.length} 项`,
          "",
          "接下来把素材放进 raw，用 `/ingest` 批量整理，或 `/query 问题` 提问。",
        ].join("\n");
      } catch (error) {
        message = `初始化失败：${errorMessage(error)}`;
      } finally {
        await this.finishWikiSnapshot(snapshot, message);
        this.finishLocal(session, message);
      }
      return;
    }

    if (command.name === "lint") {
      await this.runLint(session);
      return;
    }

    if (command.name === "ingest") {
      await this.runIngest(session, command.arg);
      return;
    }

    if (command.name === "explore") {
      await this.runExplore(session, command.arg);
      return;
    }

    await this.runQuery(session, command.arg);
  }

  private finishLocal(session: ChatSession, content: string, kind?: "ingest"): void {
    this.store.append(session.id, {
      role: "assistant",
      content,
      ...(kind ? { kind } : {}),
    });
    this.renderMessages();
    this.scrollToBottom();
    void this.saveSessions();
  }

  private async runIngest(session: ChatSession, arg: string): Promise<void> {
    if (this.ingesting) {
      new Notice("正在整理素材，可点击停止按钮中断", 2500);
      return;
    }
    this.beginTask();
    let snapshot: PendingWikiSnapshot | null = null;
    let message: ChatMessage | null = null;
    try {
      await this.wiki.ensure();
      snapshot = await this.beginWikiSnapshot(arg.trim() || "批量素材");
      if (!snapshot && !this.gitHintShown) {
        const base = resolveBasePath(this.app);
        if (base && !VaultGit.detect(base)) {
          this.gitHintShown = true;
          new Notice(
            "Vault 不是 Git 仓库，本次操作不会记录回滚快照。在库根执行 git init 后即可启用。",
            8000,
          );
        }
      }
      message = await this.ingestCore(session, arg, snapshot);
    } catch (error) {
      // ingestCore 内部已处理常规失败；这里兜底取消与意外异常
      if (isTaskCancelled(error)) {
        this.finishLocal(session, "已停止整理。已写入的页面保留在 Wiki，未处理的素材仍在 raw。", "ingest");
      } else {
        new Notice(`整理失败：${errorMessage(error)}`, 8000);
      }
    } finally {
      // 等历史记录落盘后再重绘，保证「查看改动」按钮立即出现
      await this.finishWikiSnapshot(snapshot, message?.content ?? "");
      this.endTask();
    }
    if (message) {
      this.renderMessages();
      void this.saveSessions();
    }
  }

  /** 指令执行前：提交 wiki 相关路径并记录 hash（Vault 不是 Git 仓库时返回 null） */
  private async beginWikiSnapshot(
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
  private async finishWikiSnapshot(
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
      this.ingestHistory = await appendIngestHistory(this.app, this.plugin.manifest.id, record);
      new Notice("已记录 Wiki 快照，可执行「回滚最近一次 Wiki 指令」撤销", 5000);
    } catch (error) {
      console.warn("[obplugin] 保存 Wiki 快照失败", error);
    }
  }

  private async ingestCore(
    session: ChatSession,
    arg: string,
    snapshot: PendingWikiSnapshot | null = null,
  ): Promise<ChatMessage | null> {
    if (!arg.trim()) {
      return this.ingestRawBatch(session, snapshot);
    }

    const rawBase = wikiDir(this.wiki.root(), "raw");
    const note = this.resolveNote(arg);
    if (!note) {
      this.finishLocal(
        session,
        "找不到要整理的笔记。用法：`/ingest` 批量处理 raw，或 `/ingest [[笔记]]` 指定 raw 下的单篇。",
        "ingest",
      );
      return null;
    }
    if (!isUnder(rawBase, note.path)) {
      this.finishLocal(
        session,
        `只能整理 \`${rawBase}/\` 下的素材。请先把「${note.basename}」放进该目录，或直接运行 \`/ingest\` 批量处理。`,
        "ingest",
      );
      return null;
    }

    const progress = this.store.append(session.id, {
      role: "assistant",
      content: `正在整理：${note.path}`,
      kind: "ingest",
    });
    if (!progress) return null;
    this.renderMessages();

    try {
      await this.wiki.ensure();
      const { pages, summary, changes } = await this.ingestNote(
        note,
        this.tagOptions(),
        (status) => this.setPending(status),
      );
      const target = await this.wiki.moveToLegacy(note);
      // 记下归档移动，回滚时能把素材搬回 raw（否则页面回滚了、素材留在 legacy）
      snapshot?.moved.push({ from: note.path, to: target });
      await this.wiki.refreshIndex();
      await this.wiki.appendLog("ingest", `${note.path} → ${pages.length} 个页面，归档 ${target}`);

      const heading = summary ? `${summary}\n\n` : "";
      const stats = new Map(changes.map((change) => [change.path, change]));
      progress.content = `${heading}已写入 ${pages.length} 个 Wiki 页面，源笔记已移到 \`${target}\`：\n\n${pages
        .map(
          (page) =>
            `- [[${page.path.replace(/\.md$/i, "")}|${page.title}]]（${pageChangeLabel(page)}）${formatChangeStat(stats.get(page.path))}`,
        )
        .join("\n")}`;
      this.rememberChanges(progress.content, changes);
    } catch (error) {
      if (isTaskCancelled(error)) {
        const byAgent = parseBackendId(this.currentBackendId())?.kind === "acp";
        progress.content = byAgent
          ? "已停止整理。ACP 代理是边写边改的，可能已写入部分页面（索引已重建）；源笔记仍在 raw，可再次运行 `/ingest` 补齐。"
          : "已停止整理，未写入任何页面，源笔记仍留在 raw。";
      } else {
        progress.content = `整理失败：${errorMessage(error)}\n\n如果 AI 输出不是合法 JSON，可重新运行 /ingest。源笔记仍留在 raw。`;
      }
    } finally {
      this.clearPending();
    }
    this.renderMessages();
    this.scrollToBottom();
    void this.saveSessions();
    return progress;
  }

  /** 解析一篇素材并写入 wiki（不重建索引、不移动文件）；长文自动分段避免输出被截断 */
  private async ingestNote(
    note: TFile,
    options: IngestTagOptions,
    onProgress?: (status: string) => void,
  ): Promise<{ pages: IngestPage[]; summary: string; changes: IngestChange[] }> {
    // ACP 后端走代理直写：由代理自己读素材、读已有页面并写入文件，不再传正文要 JSON
    const backend = parseBackendId(this.currentBackendId());
    if (backend?.kind === "acp") {
      return this.ingestNoteByAgent(backend.id, note, options, onProgress);
    }

    const content = await this.app.vault.cachedRead(note);
    const chunks = splitIngestContent(content);
    // 已有页面清单：让模型优先 update/append，而不是重复创建同名页面
    const existingPages = await this.wiki.listPages();
    const catalog = this.buildPageCatalog(existingPages);
    const collected: IngestPage[] = [];
    let summary = "";

    for (const [index, chunk] of chunks.entries()) {
      const part = chunks.length > 1 ? { index: index + 1, total: chunks.length } : undefined;
      onProgress?.(part ? `整理片段 ${part.index}/${part.total}` : "正在生成 Wiki 页面");
      const answer = await this.requestText(
        buildIngestPrompt(note.path, chunk, options, part, catalog),
        this.currentBackendId(),
        onProgress,
      );
      if (!answer.trim()) {
        throw new Error(
          `模型没有返回内容${part ? `（片段 ${part.index}/${part.total}）` : ""}`,
        );
      }
      const parsed = parseIngestResponse(answer);
      collected.push(...validateIngestPages(this.wiki.root(), parsed.pages, options.max));
      if (!summary && parsed.summary) summary = parsed.summary;
    }

    const pages = mergeIngestPages(collected);
    if (pages.length === 0) throw new Error("AI 未返回任何页面");
    onProgress?.("正在写入 Wiki 页面");
    const finalPages = this.applyPageActions(pages, existingPages);
    await this.wiki.writePages(finalPages, false);

    // 记录每个页面的改前 / 改后内容，供「查看改动」使用
    const beforeByPath = new Map(existingPages.map((page) => [page.path, page.content]));
    const changes: IngestChange[] = finalPages.map((page) =>
      changeOf(page.path, beforeByPath.get(page.path) ?? "", page.content),
    );

    // 标记实际是新建还是更新，供界面列出本次改动
    const existingPaths = new Set(existingPages.map((page) => page.path));
    const reported: IngestPage[] = pages.map((page) => {
      if (!existingPaths.has(page.path)) return { ...page, action: "create" };
      return { ...page, action: page.action === "update" ? "update" : "append" };
    });
    return { pages: reported, summary, changes };
  }

  /**
   * ACP 代理直写：给代理一个「读素材 → 读已有页面 → 写 `<wikiRoot>/wiki`」的任务，
   * 全程只自动放行该目录下的写入（禁止删除）；完成后用前后快照判断实际改动了哪些页面。
   */
  private async ingestNoteByAgent(
    runtimeId: string,
    note: TFile,
    options: IngestTagOptions,
    onProgress?: (status: string) => void,
  ): Promise<{ pages: IngestPage[]; summary: string; changes: IngestChange[] }> {
    const existingPages = await this.wiki.listPages();
    const before = snapshotOf(existingPages);
    const wikiBase = wikiDir(this.wiki.root(), "wiki");

    let controller = this.acpControllers.get(runtimeId);
    if (!controller) {
      controller = new AcpController({ app: this.app, plugin: this.plugin, runtimeId });
      this.acpControllers.set(runtimeId, controller);
    }
    this.acp = controller;
    controller.allowWritePrefix(wikiBase);

    let answer = "";
    try {
      onProgress?.("代理正在读取素材并写入 Wiki");
      answer = await this.collectAcpSummary(
        runtimeId,
        buildAgentIngestPrompt({
          root: this.wiki.root(),
          notePath: note.path,
          tags: {
            enabled: options.enabled,
            max: options.max,
            existing: options.existingTags,
          },
          catalog: this.buildPageCatalog(existingPages),
        }),
        onProgress,
      );
    } catch (error) {
      // 代理是边想边写的：被停止/失败时可能已经写了部分页面，
      // 必须重建索引，否则 index.md 与实际文件不一致
      await this.wiki.refreshIndex();
      throw error;
    } finally {
      controller.clearWritePrefixes();
    }

    await this.wiki.refreshIndex();
    const afterPages = await this.wiki.listPages();
    const after = snapshotOf(afterPages);
    const diff = diffPageSnapshots(before, after);
    const touched = [...diff.created, ...diff.updated];
    if (touched.length === 0) {
      throw new Error(
        "代理没有写入任何 Wiki 页面。请确认代理能读取素材文件，或改用直连后端；源笔记仍保留在 raw。",
      );
    }
    if (diff.deleted.length > 0) {
      await this.wiki.appendLog(
        "ingest",
        `代理删除了 ${diff.deleted.length} 个页面：${diff.deleted.join("、")}`,
      );
    }

    const byPath = new Map(afterPages.map((page) => [page.path, page]));
    const build = (path: string, action: "create" | "update"): IngestPage => {
      const page = byPath.get(path);
      return {
        path,
        action,
        title: page?.title ?? titleFromPath(path),
        content: after[path] ?? "",
        tags: page?.tags ?? [],
      };
    };
    const pages: IngestPage[] = [
      ...diff.created.map((path) => build(path, "create")),
      ...diff.updated.map((path) => build(path, "update")),
    ];

    const changes: IngestChange[] = [
      ...diff.created.map((path) => changeOf(path, "", after[path] ?? "")),
      ...diff.updated.map((path) => changeOf(path, before[path] ?? "", after[path] ?? "")),
    ];

    let summary = stripAgentNoise(answer).trim();
    if (summary.length > 2000) summary = `${summary.slice(0, 2000)}\n…（已截断）`;
    if (!summary) summary = `已写入 ${pages.length} 个 Wiki 页面。`;
    if (diff.deleted.length > 0) {
      summary += `\n\n注意：代理删除了 ${diff.deleted.length} 个页面：${diff.deleted.join("、")}`;
    }
    return { pages, summary, changes };
  }

  /** 把已有页面压成提示词清单（路径 | 标题 | 标签），最多 200 条 */
  private buildPageCatalog(pages: { path: string; title: string; tags: string[] }[]): string[] {
    const base = `${wikiDir(this.wiki.root(), "wiki")}/`;
    const limit = 200;
    const lines = pages.slice(0, limit).map((page) => {
      const rel = page.path.startsWith(base) ? page.path.slice(base.length) : page.path;
      const tags = page.tags.length > 0 ? ` | ${page.tags.join(", ")}` : "";
      return `- ${rel} | ${page.title}${tags}`;
    });
    if (pages.length > limit) lines.push(`- …（其余 ${pages.length - limit} 个页面未列出）`);
    return lines;
  }

  /**
   * 按 action 把新内容与已有页面合并：
   * - update：直接覆盖（模型已返回完整正文）；
   * - append / 路径已存在但标了 create：把新正文追加到已有文件末尾，避免误删旧内容。
   */
  private applyPageActions(
    pages: IngestPage[],
    existing: { path: string; content: string }[],
  ): IngestPage[] {
    const byPath = new Map(existing.map((page) => [page.path, page]));
    return pages.map((page) => {
      const current = byPath.get(page.path);
      if (!current || page.action === "update") return page;
      const addition = page.content.replace(/^\s*#\s+.*(?:\r?\n)+/, "").trim();
      return {
        ...page,
        content: `${current.content.trimEnd()}\n\n${addition}`,
      };
    });
  }

  /** 读取设置里的标签配置 */
  private tagOptions(existingTags: string[] = []): IngestTagOptions {
    const tags = this.plugin.settings.llm.tags;
    return { enabled: tags.enabled, max: tags.max, existingTags };
  }

  /** 批量整理 raw：成功写入 wiki 并移到 legacy，失败保留在 raw */
  private async ingestRawBatch(
    session: ChatSession,
    snapshot: PendingWikiSnapshot | null = null,
  ): Promise<ChatMessage | null> {
    await this.wiki.ensure();
    const notes = this.wiki.listRawNotes();
    if (notes.length === 0) {
      this.finishLocal(
        session,
        `\`${wikiDir(this.wiki.root(), "raw")}\` 里没有待整理的 .md 素材。`,
        "ingest",
      );
      return null;
    }

    const progress = this.store.append(session.id, {
      role: "assistant",
      content: "",
      kind: "ingest",
    });
    if (!progress) return null;
    this.renderMessages();

    let ok = 0;
    const failures: { path: string; message: string }[] = [];
    const archived: string[] = [];
    const changed: { note: string; pages: IngestPage[] }[] = [];
    const allChanges: IngestChange[] = [];
    // 批量时把前面页面生成的标签带给后续页面，鼓励复用而不是造新词
    const options = this.tagOptions();
    const knownTags = new Set(await this.wiki.listTags());
    let cancelled = false;

    for (const [index, note] of notes.entries()) {
      progress.content = `正在整理 ${index + 1}/${notes.length}：${note.path}`;
      this.renderMessages();
      try {
        const { pages, changes } = await this.ingestNote(
          note,
          {
            ...options,
            existingTags: [...knownTags],
          },
          (status) => this.setPending(`${index + 1}/${notes.length} ${status}`),
        );
        allChanges.push(...changes);
        for (const page of pages) {
          for (const tag of page.tags ?? []) knownTags.add(tag);
        }
        const target = await this.wiki.moveToLegacy(note);
        snapshot?.moved.push({ from: note.path, to: target });
        archived.push(target);
        changed.push({ note: note.path, pages });
        await this.wiki.appendLog(
          "ingest",
          `${note.path} → ${pages.length} 个页面，归档 ${target}`,
        );
        ok += 1;
      } catch (error) {
        // 用户停止：不再记成失败，剩余素材留在 raw
        if (isTaskCancelled(error)) {
          cancelled = true;
          break;
        }
        failures.push({ path: note.path, message: errorMessage(error) });
      }
    }
    this.clearPending();

    await this.wiki.refreshIndex();
    await this.wiki.appendLog(
      "ingest",
      `批量${cancelled ? "已停止" : "完成"}：成功 ${ok} 篇，失败 ${failures.length} 篇`,
    );

    const lines = [
      `批量整理${cancelled ? "已停止" : "完成"}：成功 ${ok} 篇，失败 ${failures.length} 篇。`,
    ];
    if (cancelled) {
      const rest = notes.length - ok - failures.length;
      lines.push(
        `剩余 ${Math.max(rest, 0)} 篇仍在 raw，可再次运行 \`/ingest\` 继续；要整体撤销已处理的部分，执行命令「回滚最近一次 Wiki 指令」。`,
      );
    }
    const stats = new Map(allChanges.map((change) => [change.path, change]));
    if (changed.length > 0) {
      lines.push("", "新增 / 修改的页面：");
      for (const item of changed) {
        lines.push(`- \`${item.note}\``);
        for (const page of item.pages) {
          lines.push(
            `  - [[${page.path.replace(/\.md$/i, "")}|${page.title}]]（${pageChangeLabel(page)}）${formatChangeStat(stats.get(page.path))}`,
          );
        }
      }
    }
    if (archived.length > 0) {
      lines.push("", "已归档到 legacy：", ...archived.map((path) => `- ${path}`));
    }
    if (failures.length > 0) {
      lines.push(
        "",
        "未处理成功（保留在 raw）：",
        ...failures.map(
          (item) => `- ${item.path}：${item.message.replace(/\n/g, "\n  ")}`,
        ),
      );
    }
    progress.content = lines.join("\n");
    this.rememberChanges(progress.content, allChanges);
    this.renderMessages();
    this.scrollToBottom();
    void this.saveSessions();
    return progress;
  }

  // ---------- /explore：吸收 → 验证 → 内化 → 迭代 ----------

  /** `/explore [主题]`：生成短篇写入 drafts，并在对话里挂上右键闭环入口 */
  private async runExplore(session: ChatSession, arg: string): Promise<void> {
    if (this.streaming || this.ingesting) {
      new Notice("正在处理其他任务，可点击停止按钮中断", 2500);
      return;
    }
    this.beginTask();
    const progress = this.store.append(session.id, {
      role: "assistant",
      content: "正在构思短篇…",
      kind: "explore",
    });
    if (!progress) {
      this.endTask();
      return;
    }
    this.renderMessages();

    const topic = arg.trim();
    try {
      await this.wiki.ensure();
      const avoidTitles = await this.wiki.listDraftTitles();
      this.setPending("正在创作短篇");
      const raw = await this.requestText(
        buildExplorePrompt({ topic, avoidTitles, at: Date.now() }),
        this.currentBackendId(),
        (status) => this.setPending(status),
      );
      this.assertActive();
      if (!raw.trim()) throw new Error("模型没有返回短篇内容");

      const essay = parseExploreEssay(raw, topic);
      const at = Date.now();
      const base = wikiDir(this.wiki.root(), "drafts");
      let path = joinVaultPath(base, exploreDraftFileName(essay.title, at));
      let suffix = 1;
      while (await this.wiki.draftExists(path)) {
        path = joinVaultPath(
          base,
          exploreDraftFileName(`${essay.title}-${suffix}`, at + suffix * 1000),
        );
        suffix += 1;
      }
      await this.wiki.writeDraft(path, renderExploreNote(essay, topic, at));
      await this.wiki.appendLog("explore", `${essay.title} → ${path}`);

      progress.explore = { path, title: essay.title, rounds: [], written: 0 };
      progress.content = `${raw.trim()}\n\n---\n📄 已写入 [[${path}|${essay.title}]] · 右键本条消息可提问 / 拷打 / 写回短篇`;
      new Notice(`短篇已写入 ${path}`, 5000);
      await this.openWikiLink(path);
    } catch (error) {
      progress.content = isTaskCancelled(error)
        ? "已停止生成短篇，未写入 drafts。"
        : `生成短篇失败：${errorMessage(error)}`;
      if (!isTaskCancelled(error)) {
        new Notice(`生成短篇失败：${errorMessage(error)}`, 8000);
      }
    } finally {
      this.clearPending();
      this.endTask();
      this.renderMessages();
      this.scrollToBottom();
      void this.saveSessions();
    }
  }

  /** 探索消息的右键菜单：ask / grill me / 写回短篇 / 打开短篇 */
  private showExploreMenu(event: MouseEvent, message: ChatMessage): void {
    const meta = message.explore;
    if (!meta) return;
    if (this.streaming || this.ingesting) {
      new Notice("请等待当前任务完成", 2000);
      return;
    }
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(`ask · 提出疑问（≤${MAX_EXPLORE_QUESTIONS}）`)
        .setIcon("help-circle")
        .onClick(() => void this.exploreAsk(message)),
    );
    menu.addItem((item) =>
      item
        .setTitle(`grill me · 拷打我（≤${MAX_EXPLORE_QUESTIONS}）`)
        .setIcon("swords")
        .onClick(() => void this.exploreGrill(message)),
    );
    menu.addItem((item) =>
      item
        .setTitle("写回短篇")
        .setIcon("save")
        .onClick(() => void this.exploreCommit(message)),
    );
    menu.addItem((item) =>
      item
        .setTitle("打开短篇")
        .setIcon("book-open")
        .onClick(() => void this.openWikiLink(meta.path)),
    );
    menu.showAtMouseEvent(event);
  }

  /** 读短篇正文；复盘段落不喂给模型，避免越问越啰嗦 */
  private async readExploreBody(path: string): Promise<string | null> {
    try {
      const raw = await this.wiki.readDraft(path);
      if (raw === null) {
        new Notice("短篇文件已不存在，无法继续", 5000);
        return null;
      }
      return stripExploreReview(raw);
    } catch (error) {
      new Notice(`读取短篇失败：${errorMessage(error)}`, 8000);
      return null;
    }
  }

  private async exploreAsk(message: ChatMessage): Promise<void> {
    const session = this.store.active();
    const meta = message.explore;
    if (!session || !meta) return;
    if ((await this.readExploreBody(meta.path)) === null) return;

    new QuestionsModal(
      this.app,
      {
        heading: "ask · 提出你的疑问",
        hint: `看完短篇后，把没懂的地方写下来（最多 ${MAX_EXPLORE_QUESTIONS} 个，一行一个）。AI 会逐一解答。`,
        fields: [
          {
            label: "你的疑问",
            placeholder: "例如：为什么会发生这个现象？它和……有什么区别？",
          },
        ],
        submitLabel: "提交疑问",
      },
      (values) => {
        const questions = parseQuestions(values[0] ?? "");
        if (questions.length === 0) {
          new Notice("请至少输入一个问题");
          return;
        }
        void this.runExploreAsk(session, message, questions);
      },
    ).open();
  }

  private async runExploreAsk(
    session: ChatSession,
    message: ChatMessage,
    questions: string[],
  ): Promise<void> {
    const meta = message.explore;
    if (!meta || !this.store.get(session.id) || this.streaming || this.ingesting) return;
    const body = await this.readExploreBody(meta.path);
    if (body === null) return;

    this.beginTask();
    try {
      this.store.append(session.id, {
        role: "user",
        content: `关于《${meta.title}》的疑问：\n${questions
          .map((question, index) => `${index + 1}. ${question}`)
          .join("\n")}`,
      });
      const answer = await this.runScoped(session, buildAskPrompt(meta.title, body, questions));
      message.explore?.rounds.push({
        kind: "ask",
        at: Date.now(),
        questions,
        answers: [],
        ai: answer,
      });
      void this.saveSessions();
    } finally {
      this.endTask();
      this.renderMessages();
    }
  }

  private async exploreGrill(message: ChatMessage): Promise<void> {
    const session = this.store.active();
    const meta = message.explore;
    if (!session || !meta || this.streaming || this.ingesting) return;
    const body = await this.readExploreBody(meta.path);
    if (body === null) return;

    this.beginTask();
    let questions: string[] = [];
    try {
      this.store.append(session.id, {
        role: "user",
        content: `grill me：请根据《${meta.title}》拷打我，不超过 ${MAX_EXPLORE_QUESTIONS} 题。`,
      });
      const raw = await this.runScoped(session, buildGrillPrompt(meta.title, body));
      questions = parseQuestions(raw);
    } finally {
      this.endTask();
      this.renderMessages();
    }
    if (questions.length === 0) {
      new Notice("AI 这次没有给出有效题目，请再试一次", 5000);
      return;
    }

    new QuestionsModal(
      this.app,
      {
        heading: "grill me · 请作答",
        hint: "先自己想清楚再写，AI 会逐题判断你是否真的理解。最多写 3 题的答案。",
        fields: questions.map((question, index) => ({
          label: `第 ${index + 1} 题：${question}`,
          placeholder: "写下你的理解…",
        })),
        submitLabel: "提交作答",
      },
      (values) => {
        void this.runExploreGrillEvaluate(session, message, questions, values);
      },
    ).open();
  }

  private async runExploreGrillEvaluate(
    session: ChatSession,
    message: ChatMessage,
    questions: string[],
    values: string[],
  ): Promise<void> {
    const meta = message.explore;
    if (!meta || !this.store.get(session.id) || this.streaming || this.ingesting) return;
    const body = await this.readExploreBody(meta.path);
    if (body === null) return;

    const answers = questions.map((_, index) => (values[index] ?? "").trim());
    const qa: ExploreQA[] = questions.map((question, index) => ({
      question,
      answer: answers[index],
    }));
    this.beginTask();
    try {
      this.store.append(session.id, {
        role: "user",
        content: `我的作答：\n${qa
          .map(
            (item, index) =>
              `${index + 1}. ${item.question}\n   答：${item.answer || "（未作答）"}`,
          )
          .join("\n")}`,
      });
      const feedback = await this.runScoped(
        session,
        buildGrillEvaluatePrompt(meta.title, body, qa),
      );
      message.explore?.rounds.push({
        kind: "grill",
        at: Date.now(),
        questions,
        answers,
        ai: feedback,
      });
      void this.saveSessions();
    } finally {
      this.endTask();
      this.renderMessages();
    }
  }

  /** 把尚未写回的问答追加到短篇末尾；重复调用幂等 */
  private async exploreCommit(message: ChatMessage): Promise<void> {
    const meta = message.explore;
    if (!meta) return;
    const pending = meta.rounds.length - meta.written;
    if (pending <= 0) {
      new Notice("还没有新的问答可以写回短篇");
      return;
    }
    try {
      const raw = await this.wiki.readDraft(meta.path);
      if (raw === null) throw new Error("短篇文件已不存在");
      await this.wiki.writeDraft(meta.path, appendExploreReview(raw, meta.rounds));
      meta.written = meta.rounds.length;
      void this.saveSessions();
      this.renderMessages();
      await this.wiki.appendLog("explore", `复盘写回：${meta.title}（${pending} 轮问答）`);
      new Notice(`已将 ${pending} 轮问答写回 ${meta.path}`, 5000);
    } catch (error) {
      new Notice(`写回失败：${errorMessage(error)}`, 8000);
    }
  }

  /** /lint：本地检查 + AI 全局结构整理（删除页面前二次确认，前后记录快照，可中途停止） */
  private async runLint(session: ChatSession): Promise<void> {
    if (this.ingesting) {
      new Notice("正在处理 Wiki 任务，可点击停止按钮中断", 2500);
      return;
    }
    this.beginTask();
    const progress = this.store.append(session.id, {
      role: "assistant",
      content: "正在全局检查 Wiki…",
    });
    if (!progress) {
      this.endTask();
      return;
    }
    this.renderMessages();

    let snapshot: PendingWikiSnapshot | null = null;
    let cleanedPaths: string[] = [];
    try {
      // 只读一次页面：
      // - 快照要用「清理前」的内容，便于回滚
      // - 本地检查要用「清理后」的内容，否则会重复报出已经修掉的属性链接
      const loaded = await this.wiki.listPages();
      if (loaded.length === 0) {
        const { report } = await this.wiki.lint(loaded);
        progress.content = report;
        return;
      }
      this.assertActive();
      snapshot = await this.beginWikiSnapshot("全局体检", snapshotOf(loaded));

      this.assertActive();
      const cleaned = await this.wiki.cleanAuthorLinks(loaded);
      cleanedPaths = cleaned.changed;
      const { issues, report, pages } = await this.wiki.lint(cleaned.pages);
      this.assertActive();

      let index = "";
      try {
        index = await this.app.vault.adapter.read(
          joinVaultPath(this.wiki.root(), WIKI_INDEX_FILE),
        );
      } catch {
        index = "";
      }

      const maxTags = this.plugin.settings.llm.tags.max;
      const prompt = buildLintPrompt({
        root: this.wiki.root(),
        issues,
        index,
        maxTags,
        pages: pages.map((page) => ({
          path: page.path,
          title: page.title,
          tags: page.tags,
          body: page.body,
        })),
      });

      this.setPending("正在进行全局体检");
      // 体检要输出完整页面内容，放宽输出上限，避免长结果被截断后反复重试
      const maxTokens = Math.max(8192, Math.min(this.plugin.settings.llm.maxTokens, 32768));
      const text = await this.requestText(
        prompt,
        this.currentBackendId(),
        (status) => this.setPending(status),
        maxTokens,
      );
      this.assertActive();
      const plan = parseLintPlan(
        text,
        this.wiki.root(),
        maxTags,
        pages.map((page) => page.path),
      );

      if (plan.delete.length > 0 && !(await this.confirmLintDelete(plan.delete))) {
        progress.content = `${plan.summary || "全局体检完成。"}\n\n已取消应用，未修改任何文件。`;
        return;
      }
      // 确认框期间也可能被停止：不要再写任何文件
      this.assertActive();

      const beforeByPath = new Map(pages.map((page) => [page.path, page.content]));
      // author 等属性里的 [[wiki 链接]] 会生成关系图谱孤立节点：
      // 这是确定性修复，不依赖 AI 是否返回了该页
      const linkPaths = new Set(
        issues.filter((issue) => issue.kind === "frontmatter-link").map((issue) => issue.path),
      );
      const authorKeys = ["author", "authors", "creator"];
      const appliedPages = plan.pages.map((page) =>
        linkPaths.has(page.path)
          ? { ...page, content: removeFrontmatterKeys(page.content, authorKeys) }
          : page,
      );
      for (const path of linkPaths) {
        if (appliedPages.some((page) => page.path === path)) continue;
        const before = beforeByPath.get(path);
        if (!before) continue;
        const after = removeFrontmatterKeys(before, authorKeys);
        if (after === before) continue;
        const page = pages.find((item) => item.path === path);
        appliedPages.push({
          path,
          title: page?.title ?? titleFromPath(path),
          content: after,
          tags: page?.tags ?? [],
        });
      }

      const changes = appliedPages.map((page) =>
        changeOf(page.path, beforeByPath.get(page.path) ?? "", page.content),
      );
      if (appliedPages.length > 0) await this.wiki.writePages(appliedPages, false);
      if (plan.delete.length > 0) await this.wiki.deletePages(plan.delete);
      if (appliedPages.length > 0 || plan.delete.length > 0) await this.wiki.refreshIndex();
      await this.wiki.appendLog(
        "lint",
        `全局体检：更新 ${appliedPages.length} 页，删除 ${plan.delete.length} 页`,
      );

      const lines = [plan.summary || "全局体检完成。", ""];
      lines.push(
        issues.length > 0 ? report : "本地检查未发现断链、空页、缺标题、属性链接等问题。",
        "",
      );
      if (cleanedPaths.length > 0) {
        lines.push(
          `已清理 ${cleanedPaths.length} 个文件里 author 等属性的 wiki 链接（关系图谱不再出现孤立作者节点）：`,
        );
        lines.push(...cleanedPaths.slice(0, 8).map((path) => `- \`${path}\``));
        if (cleanedPaths.length > 8) lines.push(`- …等 ${cleanedPaths.length} 个`);
        lines.push("");
      }
      if (appliedPages.length > 0) {
        const stats = new Map(changes.map((change) => [change.path, change]));
        lines.push("调整的页面：");
        for (const page of appliedPages) {
          lines.push(
            `- [[${page.path.replace(/\.md$/i, "")}|${page.title}]]（更新）${formatChangeStat(stats.get(page.path))}`,
          );
        }
        lines.push("");
      }
      if (plan.delete.length > 0) {
        lines.push("已删除的页面：");
        lines.push(...plan.delete.map((path) => `- \`${path}\``));
        lines.push("");
      }
      if (appliedPages.length === 0 && plan.delete.length === 0) {
        lines.push("本次没有需要修改的页面。");
      }
      progress.content = lines.join("\n").trim();
      this.rememberChanges(progress.content, changes);
    } catch (error) {
      if (isTaskCancelled(error)) {
        // 取消不自动回退：已处理完的页面是完整的，保留更省事；要整体撤销有专门命令
        progress.content =
          cleanedPaths.length > 0
            ? `已停止全局体检：AI 的改动未应用；已清理 ${cleanedPaths.length} 个文件里 author 等属性的 wiki 链接（属于修复，保留不撤销）。`
            : "已停止全局体检，未应用任何改动。";
      } else {
        progress.content = `全局体检失败：${errorMessage(error)}`;
      }
    } finally {
      // 等快照记录落盘后再重绘，保证「查看改动」按钮立即出现
      await this.finishWikiSnapshot(snapshot, progress.content);
      this.clearPending();
      this.endTask();
      this.renderMessages();
      this.scrollToBottom();
      void this.saveSessions();
    }
  }

  /** 删除是破坏性操作，应用前统一确认一次 */
  private confirmLintDelete(paths: string[]): Promise<boolean> {
    const preview = paths.slice(0, 12).map((path) => `• ${path}`).join("\n");
    const extra = paths.length > 12 ? `\n…等 ${paths.length} 个` : "";
    return new Promise((resolve) => {
      new ConfirmModal(
        this.app,
        "确认删除页面",
        `AI 计划删除以下 ${paths.length} 个页面：\n\n${preview}${extra}\n\n删除后无法从 Wiki 恢复。`,
        () => resolve(true),
        () => resolve(false),
      ).open();
    });
  }

  private async runQuery(session: ChatSession, question: string): Promise<void> {
    if (!question) {
      this.finishLocal(session, "用法：`/query 你的问题`");
      return;
    }

    try {
      const pages = await this.wiki.listPages();
      if (pages.length === 0) {
        this.finishLocal(session, "Wiki 还没有页面。先运行 `/init` 与 `/ingest [[笔记]]`。");
        return;
      }

      // 粗略按 1 token ≈ 2 字符换算，给回答留出余量
      const budget = Math.max(4000, this.plugin.settings.llm.contextTokenBudget * 2);
      const selection = selectQueryContext(
        pages.map((page) => ({
          path: page.path,
          title: page.title,
          content: page.body,
          tags: page.tags,
        })),
        question,
        budget,
      );
      const prompt = [
        "请只依据下面提供的 Wiki 内容回答问题；资料不足时明确说明缺少哪些信息。",
        "",
        selection.text,
        "",
        `问题：${question}`,
      ].join("\n");
      await this.runScoped(session, prompt);
      await this.wiki.appendLog("query", question);
    } catch (error) {
      this.finishLocal(session, `检索失败：${errorMessage(error)}`);
    }
  }

  private resolveNote(arg: string): TFile | null {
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
  private async runScoped(session: ChatSession, prompt: string): Promise<string> {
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
    this.captureStreamingEl();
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
    this.streamingEl = null;
    if (this.streamTimer !== null) {
      window.clearTimeout(this.streamTimer);
      this.streamTimer = null;
    }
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
          if (this.pendingText) this.clearPending();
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
    const nodes = this.messagesEl?.querySelectorAll<HTMLElement>(
      ".obplugin-chat-msg--assistant .obplugin-chat-content",
    );
    this.streamingEl = nodes && nodes.length > 0 ? nodes[nodes.length - 1] : null;
  }

  private scheduleStreamRender(): void {
    if (this.streamTimer !== null) return;
    this.streamTimer = window.setTimeout(() => {
      this.streamTimer = null;
      const session = this.store.active();
      const last = session?.messages[session.messages.length - 1];
      if (this.streamingEl && last) {
        this.streamingEl.setText(last.content);
        this.updateLiveSpeed(last.content);
      }
      this.scrollToBottom();
    }, 50);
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
  private beginTask(): void {
    this.taskAbort = new AbortController();
    this.cancelling = false;
    this.ingesting = true;
    this.updateSendButton();
  }

  /** 斜杠指令收尾：释放执行锁与取消信号 */
  private endTask(): void {
    this.taskAbort = null;
    this.ingesting = false;
    this.cancelling = false;
    this.updateSendButton();
  }

  /** 任务被用户取消时抛哨兵错误，让各处 catch 能区分「取消」与「失败」 */
  private assertActive(): void {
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
    new ConfirmModal(
      this.app,
      "删除会话",
      `确定删除「${session.title}」？该操作不可撤销。`,
      () => {
        this.store.remove(session.id);
        this.renderAll();
        void this.saveSessions();
      },
    ).open();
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
    try {
      await navigator.clipboard.writeText(text);
      new Notice("已复制");
    } catch {
      new Notice("复制失败，请手动选择文本");
    }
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
  private saveSessions(): Promise<void> {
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


