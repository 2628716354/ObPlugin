/**
 * LLM 对话面板用到的轻量弹窗：
 * - 文本输入（重命名会话）
 * - 二次确认（删除会话）
 * - 笔记选择（附加 @ 上下文）
 */
import { App, Component, MarkdownRenderer, Modal, SuggestModal, TFile } from "obsidian";
import { diffLines, diffStat, type DiffHunk } from "../llm/diff";

/** 单行文本输入弹窗 */
export class TextPromptModal extends Modal {
  constructor(
    app: App,
    private readonly heading: string,
    private readonly initial: string,
    private readonly onSubmit: (value: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    const input = this.contentEl.createEl("input", {
      type: "text",
      value: this.initial,
      cls: "obplugin-input",
    });
    input.style.width = "100%";

    const actions = this.contentEl.createDiv({ cls: "obplugin-chat-modal-actions" });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    const submit = actions.createEl("button", { text: "确定", cls: "mod-cta" });
    submit.addEventListener("click", () => {
      this.onSubmit(input.value);
      this.close();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        this.onSubmit(input.value);
        this.close();
      }
    });

    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 二次确认弹窗 */
export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly heading: string,
    private readonly message: string,
    private readonly onConfirm: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.createEl("p", { text: this.message });

    const actions = this.contentEl.createDiv({ cls: "obplugin-chat-modal-actions" });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    const confirm = actions.createEl("button", { text: "删除", cls: "mod-warning" });
    confirm.addEventListener("click", () => {
      this.onConfirm();
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 只读差异弹窗：可切换「改后 / 改前（Markdown 渲染）」与「差异（逐行高亮）」 */
export class DiffModal extends Modal {
  private readonly hunks: DiffHunk[];
  private readonly component = new Component();
  private bodyEl: HTMLElement | null = null;
  private readonly tabs: { id: string; el: HTMLButtonElement }[] = [];

  constructor(
    app: App,
    private readonly heading: string,
    private readonly before: string,
    private readonly after: string,
  ) {
    super(app);
    this.hunks = diffLines(before, after);
  }

  onOpen(): void {
    this.component.load();
    this.modalEl.addClass("obplugin-diff-modal");
    const stat = diffStat(this.hunks);
    this.titleEl.setText(`${this.heading}（+${stat.added} / -${stat.removed}）`);

    const tabBar = this.contentEl.createDiv({ cls: "obplugin-diff-tabs" });
    this.bodyEl = this.contentEl.createDiv({ cls: "obplugin-diff-body" });

    const hasBefore = this.before.trim().length > 0;
    const tabs: { id: string; label: string; render: () => void }[] = [
      { id: "after", label: "改后", render: () => this.renderMarkdown(this.after) },
    ];
    if (hasBefore) {
      tabs.push({ id: "before", label: "改前", render: () => this.renderMarkdown(this.before) });
    }
    if (this.hunks.length > 0) {
      tabs.push({ id: "diff", label: "差异", render: () => this.renderDiff() });
    }

    for (const tab of tabs) {
      const button = tabBar.createEl("button", {
        cls: "obplugin-diff-tab",
        text: tab.label,
      });
      button.addEventListener("click", () => this.activate(tab));
      this.tabs.push({ id: tab.id, el: button });
    }

    // 新建页面没有「改前」，直接看渲染后的正文；更新时默认看差异
    const initial = hasBefore && this.hunks.length > 0 ? tabs.find((tab) => tab.id === "diff") : tabs[0];
    this.activate(initial ?? tabs[0]);
  }

  private activate(tab: { id: string; render: () => void }): void {
    for (const item of this.tabs) item.el.classList.toggle("is-active", item.id === tab.id);
    tab.render();
  }

  private renderMarkdown(text: string): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();
    const pane = this.bodyEl.createDiv({ cls: "markdown-rendered obplugin-diff-markdown" });
    void MarkdownRenderer.render(this.app, text || "（空）", pane, "", this.component);
  }

  private renderDiff(): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();
    const pre = this.bodyEl.createDiv({ cls: "obplugin-diff-pre" });
    for (const hunk of this.hunks) {
      pre.createDiv({
        cls: "obplugin-diff-hunk",
        text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      });
      for (const line of hunk.lines) {
        const row = pre.createDiv({ cls: `obplugin-diff-line is-${line.kind}` });
        row.createSpan({
          cls: "obplugin-diff-sign",
          text: line.kind === "add" ? "+" : line.kind === "delete" ? "-" : " ",
        });
        row.createSpan({ cls: "obplugin-diff-text", text: line.text || " " });
      }
    }
  }

  onClose(): void {
    this.bodyEl?.empty();
    this.contentEl.empty();
    this.component.unload();
  }
}

export type ApprovalChoice = "once" | "always" | "reject";
export interface ApprovalOptions {
  heading: string;
  message: string;
  /** 详情：diff、命令或原始参数，等宽滚动展示 */
  detail?: string;
  /** 是否提供「本会话始终允许」 */
  allowAlways?: boolean;
}

/**
 * 危险操作确认：ACP 写文件 / 执行命令 / 申请权限时使用。
 * 关闭弹窗视为拒绝。
 */
export class ApprovalModal extends Modal {
  private decided = false;

  constructor(
    app: App,
    private readonly options: ApprovalOptions,
    private readonly onChoice: (choice: ApprovalChoice) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.options.heading);
    this.contentEl.createEl("p", { text: this.options.message });
    if (this.options.detail) {
      const pre = this.contentEl.createEl("pre", { cls: "obplugin-chat-diff" });
      pre.setText(this.options.detail);
    }

    const actions = this.contentEl.createDiv({ cls: "obplugin-chat-modal-actions" });
    actions.createEl("button", { text: "拒绝" }).addEventListener("click", () => {
      this.decide("reject");
    });
    actions.createEl("button", { text: "仅本次允许" }).addEventListener("click", () => {
      this.decide("once");
    });
    if (this.options.allowAlways !== false) {
      const always = actions.createEl("button", { text: "本会话始终允许", cls: "mod-cta" });
      always.addEventListener("click", () => this.decide("always"));
    }
  }

  onClose(): void {
    this.contentEl.empty();
    // 用户直接关闭弹窗按拒绝处理，避免请求永久挂起
    if (!this.decided) {
      this.decided = true;
      this.onChoice("reject");
    }
  }

  private decide(choice: ApprovalChoice): void {
    if (this.decided) return;
    this.decided = true;
    this.onChoice(choice);
    this.close();
  }
}

/** 会话分支的可选切点 */
export interface BranchPoint {
  /** 该消息在会话中的下标（0 起） */
  index: number;
  role: "user" | "assistant";
  preview: string;
}

/** 选择从哪条消息开始分支：新会话复制到该消息为止 */
export class BranchModal extends Modal {
  constructor(
    app: App,
    private readonly points: BranchPoint[],
    private readonly onPick: (cut: number) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("从哪条消息开始分支？");
    this.contentEl.createEl("p", {
      cls: "obplugin-chat-branch-hint",
      text: "新会话会复制到选中的这条消息为止，之后可以继续新的问法；原会话不受影响。",
    });

    const list = this.contentEl.createDiv({ cls: "obplugin-chat-branch-list" });
    for (const point of [...this.points].reverse()) {
      const item = list.createEl("button", { cls: "obplugin-chat-branch-item", type: "button" });
      item.createSpan({
        cls: "obplugin-chat-branch-role",
        text: point.role === "user" ? "你" : "助手",
      });
      item.createSpan({ cls: "obplugin-chat-branch-preview", text: point.preview });
      item.addEventListener("click", () => {
        this.onPick(point.index + 1);
        this.close();
      });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 笔记选择器：按路径模糊过滤 Markdown 文件 */
export class NoteSuggestModal extends SuggestModal<TFile> {
  constructor(
    app: App,
    private readonly onPick: (file: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder("选择要附加的笔记…");
  }

  getSuggestions(query: string): TFile[] {
    const keyword = query.trim().toLowerCase();
    return this.app.vault
      .getMarkdownFiles()
      .filter((file) => !keyword || file.path.toLowerCase().includes(keyword))
      .slice(0, 30);
  }

  renderSuggestion(file: TFile, el: HTMLElement): void {
    el.createDiv({ cls: "obplugin-chat-suggest-title", text: file.basename });
    el.createDiv({ cls: "obplugin-chat-suggest-path", text: file.path });
  }

  onChooseSuggestion(file: TFile): void {
    this.onPick(file);
  }
}
