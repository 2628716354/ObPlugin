/**
 * 对话消息区渲染器：消息行的增量重绘、执行中状态行、流式节点与滚动跟随。
 *
 * 从 `LlmChatView` 抽出来的纯界面部分：只碰 DOM，会话数据与业务动作都通过
 * `ChatRenderHost` 取（同样的数据在别处也有用途，不在这里复制一份状态）。
 * 比较规则仍在 `message-row.ts`（纯逻辑、可单测）。
 */
import { App, Component, MarkdownRenderer } from "obsidian";
import type { ChatMessage, ChatRole } from "../llm/types";
import type { SessionStore } from "../llm/sessions";
import { createIconButton } from "../../../core/ui/icon-button";
import { formatMessageTime, type IngestChange } from "./chat-utils";
import { DiffModal } from "./modals";
import { messageRowState, sameRowState, type MessageRowState } from "./message-row";
import type { IngestSnapshotRecord } from "./vault-git";

const ROLE_LABELS: Record<ChatRole, string> = {
  system: "系统",
  user: "你",
  assistant: "助手",
};

/**
 * 已渲染的消息行：状态快照 + DOM 节点。
 * 比较规则在 `message-row.ts`（纯逻辑、可单测），这里只管节点。
 */
interface RenderedRow extends MessageRowState {
  el: HTMLElement;
}

/**
 * 渲染层需要视图提供的数据与动作。
 * 全部惰性取（方法而非字段）：`store` 会被 `loadSessions()` 整体替换，
 * 流式 / 指令状态也会在渲染之间变化。
 */
export interface ChatRenderHost {
  app(): App;
  /** MarkdownRenderer 的生命周期宿主（视图本身） */
  component(): Component;
  store(): SessionStore;
  isStreaming(): boolean;
  isIngesting(): boolean;
  /** 流式节点刷新后同步吞吐统计 */
  onStreamTick(content: string): void;
  onCopy(text: string): void;
  onInsert(text: string): void;
  onRegenerate(index: number): void;
  onWikiLink(href: string): void;
  /** 用落盘的 Git 快照查看某页改动 */
  onGitDiff(record: IngestSnapshotRecord, path: string): void;
  onExploreMenu(event: MouseEvent, message: ChatMessage): void;
}

export class ChatRenderer {
  private readonly host: ChatRenderHost;
  private container: HTMLElement | null = null;
  /** 已渲染的消息行（增量重绘用） */
  private renderedRows: RenderedRow[] = [];
  private renderedSessionId: string | null = null;
  /** 空会话提示；有消息后要移除 */
  private emptyEl: HTMLElement | null = null;
  /** 用户是否停在消息底部；否时流式输出不再抢占滚动条 */
  private pinnedToBottom = true;

  private streamingEl: HTMLElement | null = null;
  private streamTimer: number | null = null;

  /** 执行中状态行：显示「正在启动代理 / 执行工具 X / 生成中」并带秒数 */
  private pendingText = "";
  private pendingSince = 0;
  private pendingTimer: number | null = null;
  /** 进度事件合帧用：ACP 一秒可能推上百条状态，不能每条都写 DOM + 触发一次滚动布局 */
  private pendingFrame: number | null = null;
  private pendingLabel = "";
  private pendingEl: HTMLElement | null = null;

  /** 消息内容 → 本次 ingest 各页面改动（仅内存，重开面板后不再提供） */
  private readonly ingestChanges = new Map<string, IngestChange[]>();
  /** 落盘的 ingest 快照记录：重启后仍可用 Git 查看历史改动 */
  private ingestHistory: IngestSnapshotRecord[] = [];

  constructor(host: ChatRenderHost) {
    this.host = host;
  }

  /** 接管消息容器：滚动位置决定之后要不要跟随新内容 */
  attach(container: HTMLElement): void {
    this.container = container;
    container.addEventListener("scroll", () => {
      this.pinnedToBottom = this.isNearBottom();
    });
  }

  /** 同步落盘的 Wiki 指令快照记录（启动时读取、每次指令结束后追加） */
  setHistory(records: IngestSnapshotRecord[]): void {
    this.ingestHistory = records;
  }

  /** 整视图重绘都是用户主动操作（发送、切会话、开流），此时回到最新 */
  resetPin(): void {
    this.pinnedToBottom = true;
  }

  /**
   * 重绘消息区。
   * 长会话（几百条）每次全量重建会重跑所有 Markdown 渲染、丢滚动位置并明显卡顿，
   * 所以默认增量：只替换状态变化的消息行、追加新行；仅在会话切换、消息变少
   * （删除 / 分支）或 DOM 已被清空时整体重建。
   */
  renderMessages(): void {
    const container = this.container;
    if (!container) return;
    const session = this.host.store().active();
    const messages = session?.messages ?? [];
    const patchable =
      session !== null &&
      messages.length > 0 &&
      session.id === this.renderedSessionId &&
      messages.length >= this.renderedRows.length &&
      this.renderedRows.every((row) => row.el.isConnected);
    if (patchable) this.patchMessages(container, messages);
    else this.rebuildMessages(container, messages);
    // 流式中途若发生过重绘，必须重新抓流式节点，否则后续增量写进已移除的元素
    if (this.host.isStreaming()) this.captureStreamingEl();
    this.renderPending();
    this.scrollToBottom();
  }

  /** 增量：只重建变化的行，新增行插在状态行之前 */
  private patchMessages(container: HTMLElement, messages: ChatMessage[]): void {
    if (this.emptyEl) {
      this.emptyEl.remove();
      this.emptyEl = null;
    }
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      const row = this.renderedRows[index];
      if (row && this.sameRow(row, message, index, messages)) continue;
      const holder = document.createElement("div");
      const el = this.renderMessage(holder, message, index);
      const pending = this.pendingEl;
      if (row) row.el.replaceWith(el);
      else if (pending && pending.parentElement === container) {
        container.insertBefore(el, pending);
      } else {
        container.appendChild(el);
      }
      this.renderedRows[index] = { el, ...this.rowState(message, index, messages) };
    }
    this.renderedRows.length = messages.length;
  }

  /** 全量重建：重置行缓存与空会话提示 */
  private rebuildMessages(container: HTMLElement, messages: ChatMessage[]): void {
    const session = this.host.store().active();
    this.renderedSessionId = session?.id ?? null;
    this.renderedRows = [];
    this.emptyEl = null;
    container.empty();
    this.pendingEl = null;
    if (!session || messages.length === 0) {
      this.emptyEl = container.createDiv({
        cls: "obplugin-chat-empty",
        text: "开始一段新对话。输入问题，或用 @[[笔记]] 引用笔记作为上下文。",
      });
      return;
    }
    for (const [index, message] of messages.entries()) {
      const el = this.renderMessage(container, message, index);
      this.renderedRows.push({ el, ...this.rowState(message, index, messages) });
    }
  }

  /** 一行的可比较状态：任一字段变化就重建这一行 */
  private rowState(
    message: ChatMessage,
    index: number,
    messages: ChatMessage[],
  ): Omit<RenderedRow, "el"> {
    return messageRowState(message, messages[index + 1], this.rowEnv(message));
  }

  private sameRow(
    row: RenderedRow,
    message: ChatMessage,
    index: number,
    messages: ChatMessage[],
  ): boolean {
    return sameRowState(row, this.rowState(message, index, messages));
  }

  /**
   * 影响这一行的外部因素：
   * - 用户消息的操作按钮受「本次是否在生成」影响
   * - ingest 结果消息的「查看改动」按钮受快照历史影响
   */
  private rowEnv(message: ChatMessage): string {
    if (message.role === "user") {
      return `${this.host.isStreaming() ? 1 : 0}${this.host.isIngesting() ? 1 : 0}`;
    }
    if (this.isIngestMessage(message)) {
      return `${this.ingestHistory.length}/${this.ingestChanges.size}`;
    }
    return "";
  }

  /** 设置执行中状态（空串表示清除）；相同文本不重置计时 */
  setPending(text: string): void {
    if (!text) {
      this.clearPending();
      return;
    }
    if (this.pendingText !== text) {
      this.pendingText = text;
      this.pendingSince = Date.now();
    }
    // 进度事件一秒可能上百条：首次立即画出来，之后合并成 ~8fps
    if (!this.pendingEl || !this.pendingEl.isConnected) this.renderPending();
    else this.schedulePendingRender();
    if (this.pendingTimer === null) {
      this.pendingTimer = window.setInterval(() => this.renderPending(), 1000);
    }
  }

  /** 只改状态文本、不重置计时：用于「已收到 N 字」这类高频进度 */
  updatePendingText(text: string): void {
    if (!text || text === this.pendingText) return;
    this.pendingText = text;
    if (!this.pendingEl || !this.pendingEl.isConnected) this.renderPending();
    else this.schedulePendingRender();
  }

  /**
   * 合并高频状态刷新。
   * 每条进度都写 DOM + 读一次 scrollHeight（强制布局）会让长会话明显卡顿，
   * 尤其 ACP 代理执行工具时状态变化非常密集。
   */
  private schedulePendingRender(): void {
    if (this.pendingFrame !== null) return;
    this.pendingFrame = window.setTimeout(() => {
      this.pendingFrame = null;
      this.renderPending();
    }, 120);
  }

  /** 状态行是否正在显示（正文开始输出后要清掉） */
  hasPending(): boolean {
    return this.pendingText !== "";
  }

  clearPending(): void {
    this.pendingText = "";
    this.pendingSince = 0;
    this.pendingLabel = "";
    if (this.pendingTimer !== null) {
      window.clearInterval(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.pendingFrame !== null) {
      window.clearTimeout(this.pendingFrame);
      this.pendingFrame = null;
    }
    this.pendingEl?.remove();
    this.pendingEl = null;
  }

  private renderPending(): void {
    const container = this.container;
    if (!container) return;
    if (!this.pendingText) {
      this.pendingEl?.remove();
      this.pendingEl = null;
      this.pendingLabel = "";
      return;
    }
    if (!this.pendingEl || !this.pendingEl.isConnected) {
      this.pendingEl = container.createDiv({ cls: "obplugin-chat-pending" });
      this.pendingLabel = "";
    } else if (this.pendingEl.parentElement !== container) {
      container.appendChild(this.pendingEl);
    }
    const seconds = this.pendingSince ? Math.round((Date.now() - this.pendingSince) / 1000) : 0;
    const label = `⏳ ${this.pendingText}（${seconds}s）`;
    // 文本没变就不要碰 DOM，更不要为了滚动去读 scrollHeight
    if (label === this.pendingLabel) return;
    this.pendingLabel = label;
    this.pendingEl.setText(label);
    this.scrollToBottom();
  }

  private renderMessage(container: HTMLElement, message: ChatMessage, index: number): HTMLElement {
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
        this.host.onExploreMenu(event, message);
      });
    }

    const content = row.createDiv({ cls: "obplugin-chat-content" });
    if (message.role === "assistant" && message.content) {
      content.addClass("markdown-rendered");
      void MarkdownRenderer.render(
        this.host.app(),
        message.content,
        content,
        "",
        this.host.component(),
      ).then(() => {
        this.bindInternalLinks(content);
        this.bindIngestChanges(content, message.content);
      });
    } else {
      // 流式输出期间用纯文本 + pre-wrap，结束后再统一走 Markdown
      content.addClass("obplugin-chat-content--plain");
      content.setText(message.content);
    }

    if (message.role === "user") {
      const session = this.host.store().active();
      const reply = session?.messages[index + 1];
      if (
        reply &&
        reply.role === "assistant" &&
        reply.content &&
        !this.host.isStreaming() &&
        !this.host.isIngesting() &&
        reply.kind !== "explore" &&
        !this.isIngestMessage(reply)
      ) {
        const actions = head.createDiv({ cls: "obplugin-chat-msg-actions" });
        this.createMessageButton(actions, "复制", () => this.host.onCopy(reply.content));
        this.createMessageButton(actions, "插入", () => this.host.onInsert(reply.content));
        this.createMessageButton(actions, "重新生成", () => this.host.onRegenerate(index + 1));
      }

      // 时间戳只标在用户消息上，放在头部最右侧（旧会话没有 at 字段则不显示）
      if (message.at) {
        const time = formatMessageTime(message.at);
        if (time) head.createDiv({ cls: "obplugin-chat-time", text: time });
      }
    }
    return row;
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
        if (href) this.host.onWikiLink(href);
      });
    });
  }

  /** 记住某条消息的 ingest 改动；最多保留 20 条，避免长会话占满内存 */
  rememberChanges(content: string, changes: IngestChange[]): void {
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

      const button = createIconButton(anchor, {
        icon: "eye",
        tooltip: "查看本次改动",
        baseClass: "obplugin-chat-diff-btn",
        attach: false,
        preventDefault: true,
        stopPropagation: true,
        onClick: () => {
          if (record && historyPath) {
            this.host.onGitDiff(record, historyPath);
            return;
          }
          if (!memoryChange) return;
          new DiffModal(
            this.host.app(),
            memoryChange.path,
            memoryChange.before,
            memoryChange.after,
          ).open();
        },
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

  private createMessageButton(parent: HTMLElement, label: string, handler: () => void): void {
    const button = parent.createEl("button", {
      cls: "obplugin-chat-msg-btn",
      text: label,
      type: "button",
    });
    button.addEventListener("click", handler);
  }

  private isNearBottom(): boolean {
    const el = this.container;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  }

  /** 只有用户本来就停在底部时才跟随新内容；否则让他自由查看旧消息 */
  scrollToBottom(): void {
    if (!this.container || !this.pinnedToBottom) return;
    this.container.scrollTop = this.container.scrollHeight;
  }

  /** 抓住「当前正在流式写入」的那个助手消息正文节点 */
  captureStreamingEl(): void {
    const nodes = this.container?.querySelectorAll<HTMLElement>(
      ".obplugin-chat-msg--assistant .obplugin-chat-content",
    );
    this.streamingEl = nodes && nodes.length > 0 ? nodes[nodes.length - 1] : null;
  }

  /** 流式增量按 ~20fps 合帧写入，避免每个 token 都排版一次 */
  scheduleStreamRender(): void {
    if (this.streamTimer !== null) return;
    this.streamTimer = window.setTimeout(() => {
      this.streamTimer = null;
      const session = this.host.store().active();
      const last = session?.messages[session.messages.length - 1];
      if (this.streamingEl && last) {
        this.streamingEl.setText(last.content);
        this.host.onStreamTick(last.content);
      }
      this.scrollToBottom();
    }, 50);
  }

  /** 结束 / 中断流式：清掉排队中的合帧与节点引用 */
  resetStream(): void {
    this.streamingEl = null;
    if (this.streamTimer !== null) {
      window.clearTimeout(this.streamTimer);
      this.streamTimer = null;
    }
  }
}
