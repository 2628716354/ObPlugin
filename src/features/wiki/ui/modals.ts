/**
 * LLM 对话面板用到的轻量弹窗：
 * - 文本输入（重命名会话）
 * - 笔记选择（附加 @ 上下文）
 *
 * 二次确认统一走 core/ui/confirm-modal.ts，不要在这里另写一份。
 */
import { App, Modal, SuggestModal, TFile } from "obsidian";
import { addActionButton, addConfirmButtons } from "../../../core/ui/modal-actions";
import { createIconButton } from "../../../core/ui/icon-button";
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
    const { confirm: submit } = addConfirmButtons(actions, {
      cancelClass: "",
      onCancel: () => this.close(),
      confirmText: "确定",
      confirmClass: "mod-cta",
      onConfirm: () => {
        this.onSubmit(input.value);
        this.close();
      },
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        // IME 选字时的 Enter 是确认候选，不能提交（Safari 需 keyCode 229 兜底）
        if (event.isComposing || event.keyCode === 229) return;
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

/** 一个待填写的问题输入项 */
export interface QuestionField {
  label: string;
  placeholder?: string;
}

export interface QuestionsModalOptions {
  heading: string;
  hint: string;
  fields: QuestionField[];
  submitLabel: string;
  /** 打开时预填的答案（grill 未提交题目恢复草稿用） */
  initialValues?: string[];
  /** 取消 / Esc / 点外部关闭时回传当前输入；提交或点击额外动作时不触发 */
  onDismiss?: (values: string[]) => void;
  /** 在取消 / 提交左侧追加的次级动作（例如 grill 的「换一组题」）；提供 icon 时渲染为图标按钮，text 作为悬浮提示 */
  extraAction?: { text: string; icon?: string; onClick: () => void };
}

/** ask 提问 / grill me 作答共用的多行输入弹窗 */
export class QuestionsModal extends Modal {
  private readonly inputs: HTMLTextAreaElement[] = [];
  /** 多题模式（grill）：左列题目、右列当前题作答；切题时各自保留草稿 */
  private splitValues: string[] = [];
  private splitInput: HTMLTextAreaElement | null = null;
  private splitTabs: HTMLButtonElement[] = [];
  private splitActive = 0;
  /** 左侧列表底部的作答进度（如「已答 1/3」）；单题时为 null */
  private splitMeta: HTMLElement | null = null;
  /** 提交或点「换一组题」而关闭时不算误关，不触发 onDismiss */
  private skipDismiss = false;

  constructor(
    app: App,
    private readonly options: QuestionsModalOptions,
    private readonly onSubmit: (values: string[]) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.skipDismiss = false;
    this.inputs.length = 0;
    this.splitValues = [];
    this.splitInput = null;
    this.splitTabs = [];
    this.splitActive = 0;
    this.splitMeta = null;
    this.titleEl.setText(this.options.heading);
    const split = this.options.fields.length >= 2;
    const header = this.modalEl.querySelector<HTMLElement>(".modal-header");
    // 多题弹窗把提示收进左侧列表底部的进度行，标题栏不再堆说明文字；
    // 单题或旧版无 .modal-header（无法放标题栏控件）才保留提示行。
    if (!split || !header) {
      this.contentEl.createDiv({
        cls: "obplugin-chat-branch-hint",
        text: this.options.hint,
      });
    }
    if (split) {
      this.renderSplitQuestions();
    } else {
      this.renderSingleQuestion();
    }

    const actions = this.contentEl.createDiv({ cls: "obplugin-chat-modal-actions" });
    const extra = this.options.extraAction;
    const headerMounted = extra?.icon
      ? this.mountHeaderAction({ text: extra.text, icon: extra.icon, onClick: extra.onClick })
      : false;
    if (split) this.removeCloseControls();
    if (extra && !headerMounted) {
      const run = (): void => {
        this.skipDismiss = true;
        extra.onClick();
        this.close();
      };
      if (extra.icon) {
        createIconButton(actions, {
          icon: extra.icon,
          tooltip: extra.text,
          cls: "obplugin-modal-extra-action",
          onClick: run,
        });
      } else {
        addActionButton(actions, {
          text: extra.text,
          cls: "obplugin-modal-extra-action",
          onClick: run,
        });
      }
    }
    addConfirmButtons(actions, {
      onCancel: () => this.close(),
      confirmText: this.options.submitLabel,
      onConfirm: () => {
        this.skipDismiss = true;
        this.onSubmit(this.currentValues());
        this.close();
      },
    });

    window.setTimeout(() => {
      if (split) {
        this.removeCloseControls();
        this.splitInput?.focus();
      } else {
        this.inputs[0]?.focus();
      }
    }, 0);
  }

  /** 把图标动作放进弹窗标题栏右上角；旧版 Obsidian 没有 `.modal-header` 时回退到底部按钮行 */
  private mountHeaderAction(extra: { text: string; icon: string; onClick: () => void }): boolean {
    const header = this.modalEl.querySelector<HTMLElement>(".modal-header");
    if (!header) return false;
    header.querySelectorAll(".obplugin-modal-header-action").forEach((el) => el.remove());
    const button = createIconButton(header, {
      baseClass: "clickable-icon",
      icon: extra.icon,
      tooltip: extra.text,
      cls: "obplugin-modal-header-action",
      attach: false,
      onClick: () => {
        this.skipDismiss = true;
        extra.onClick();
        this.close();
      },
    });
    header.appendChild(button);
    return true;
  }

  /**
   * 移除多题弹窗的关闭按钮：不只认 `.modal-close-button`，
   * Obsidian 不同版本 / 主题可能换类名或延后插入，按结构兜底。
   */
  private removeCloseControls(): void {
    const header = this.modalEl.querySelector<HTMLElement>(".modal-header");
    header
      ?.querySelectorAll<HTMLElement>(
        ":scope > *:not(.modal-title):not(.obplugin-modal-header-action)",
      )
      .forEach((el) => el.remove());
    // Obsidian 1.15 的关闭 × 是 .modal 直属的 .modal-header-button.mod-raised.clickable-icon（内含 lucide-x），
    // 既不带 close 字样也没有 aria-label，必须单独认这个类名。
    this.modalEl
      .querySelectorAll<HTMLElement>(
        ":scope > .modal-header-button, :scope > .modal-close-button, :scope > .clickable-icon:not(.obplugin-modal-header-action)",
      )
      .forEach((el) => el.remove());
    // 再扫整个 modal-container：其他版本可能把关闭 × 挂在 .modal 之外
    this.containerEl
      .querySelectorAll<HTMLElement>(
        ".modal-close-button, .modal-header-button, [class*='modal-close'], [aria-label='Close'], [aria-label='关闭'], [data-tip='Close'], [data-tip='关闭'], :scope > button, :scope > [role='button'], :scope > .clickable-icon",
      )
      .forEach((el) => el.remove());
  }

  /** 单题（ask）：沿用上下结构 */
  private renderSingleQuestion(): void {
    const list = this.contentEl.createDiv({ cls: "obplugin-chat-questions" });
    for (const [index, field] of this.options.fields.entries()) {
      const row = list.createDiv({ cls: "obplugin-chat-question-field" });
      row.createDiv({ cls: "obplugin-chat-question-label", text: field.label });
      const input = row.createEl("textarea", {
        cls: "obplugin-textarea",
        placeholder: field.placeholder ?? "",
      });
      const initial = this.options.initialValues?.[index];
      if (initial) input.value = initial;
      this.inputs.push(input);
    }
  }

  /** 多题（grill）：左边题目列表，点击某题后右边显示该题的回答区 */
  private renderSplitQuestions(): void {
    this.modalEl.addClass("obplugin-questions-modal--split");
    this.containerEl.addClass("obplugin-questions-container--split");
    // 多题弹窗去掉右上角关闭 ×（DOM 层移除，不依赖具体类名 / CSS 加载顺序）：
    // 底部「取消」/ Esc / 点击弹窗外部仍可关闭，误关仍保存草稿。
    this.removeCloseControls();
    const fields = this.options.fields;
    this.splitValues = fields.map((_, index) => this.options.initialValues?.[index] ?? "");
    const layout = this.contentEl.createDiv({
      cls: "obplugin-chat-questions obplugin-chat-questions--split",
    });
    const listEl = layout.createDiv({ cls: "obplugin-q-list" });
    const pane = layout.createDiv({ cls: "obplugin-q-pane" });
    const paneHead = pane.createDiv({ cls: "obplugin-q-pane-head" });
    const paneTitle = paneHead.createSpan({ cls: "obplugin-q-pane-title" });
    const paneQuestion = paneHead.createDiv({ cls: "obplugin-q-pane-question" });
    const input = pane.createEl("textarea", {
      cls: "obplugin-textarea obplugin-q-answer",
      placeholder: fields[0]?.placeholder ?? "",
    });
    input.value = this.splitValues[0] ?? "";
    this.splitInput = input;

    const paintTabs = (): void => {
      const answered: boolean[] = [];
      this.splitTabs.forEach((tab, index) => {
        const value =
          index === this.splitActive && this.splitInput
            ? this.splitInput.value
            : (this.splitValues[index] ?? "");
        const hasAnswer = value.trim().length > 0;
        answered.push(hasAnswer);
        tab.classList.toggle("is-active", index === this.splitActive);
        tab.classList.toggle("is-answered", hasAnswer);
        tab.setAttribute("aria-selected", index === this.splitActive ? "true" : "false");
      });
      if (this.splitMeta) {
        this.splitMeta.setText(
          `已答 ${answered.filter(Boolean).length}/${this.splitTabs.length}`,
        );
      }
    };
    const select = (index: number): void => {
      if (index < 0 || index >= fields.length) return;
      if (this.splitActive !== index) {
        this.splitValues[this.splitActive] = input.value;
        this.splitActive = index;
        input.value = this.splitValues[index] ?? "";
        input.placeholder = fields[index]?.placeholder ?? "";
      }
      paneTitle.setText(`第 ${index + 1} 题 / 共 ${fields.length} 题`);
      paneQuestion.setText(fields[index]?.label ?? "");
      paintTabs();
      input.focus();
      const end = input.value.length;
      input.setSelectionRange(end, end);
    };

    fields.forEach((field, index) => {
      const tab = listEl.createEl("button", { cls: "obplugin-q-tab", type: "button" });
      tab.setAttribute("role", "tab");
      const head = tab.createDiv({ cls: "obplugin-q-tab-head" });
      head.createSpan({ cls: "obplugin-q-tab-num", text: `${index + 1}` });
      head.createSpan({ cls: "obplugin-q-tab-status", text: "已答" });
      tab.createDiv({ cls: "obplugin-q-tab-text", text: field.label });
      tab.addEventListener("click", () => select(index));
      this.splitTabs.push(tab);
    });
    // 进度放左列底部：顶部只保留标题与右上角图标，左列大片留白也有明确用途
    this.splitMeta = listEl.createDiv({
      cls: "obplugin-q-progress",
      text: `已答 0/${fields.length}`,
    });
    input.addEventListener("input", paintTabs);
    select(0);
  }

  private currentValues(): string[] {
    if (this.splitInput) {
      this.splitValues[this.splitActive] = this.splitInput.value;
      return [...this.splitValues];
    }
    return this.inputs.map((input) => input.value);
  }

  onClose(): void {
    if (!this.skipDismiss) {
      this.options.onDismiss?.(this.currentValues());
    }
    this.modalEl.querySelectorAll(".obplugin-modal-header-action").forEach((el) => el.remove());
    this.splitMeta = null;
    this.modalEl.removeClass("obplugin-questions-modal--split");
    this.containerEl.removeClass("obplugin-questions-container--split");
    this.contentEl.empty();
  }
}

/** 只读差异弹窗：逐行高亮「改前 / 改后」 */
export class DiffModal extends Modal {
  private readonly hunks: DiffHunk[];

  constructor(
    app: App,
    private readonly heading: string,
    before: string,
    after: string,
  ) {
    super(app);
    this.hunks = diffLines(before, after);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-diff-modal");
    const stat = diffStat(this.hunks);
    this.titleEl.setText(`${this.heading}（+${stat.added} / -${stat.removed}）`);

    const body = this.contentEl.createDiv({ cls: "obplugin-diff-body" });
    if (this.hunks.length === 0) {
      body.createDiv({ cls: "obplugin-diff-hunk", text: "（内容无变化）" });
      return;
    }
    const pre = body.createDiv({ cls: "obplugin-diff-pre" });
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
    this.contentEl.empty();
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
    addActionButton(actions, {
      text: "拒绝",
      onClick: () => {
        this.decide("reject");
      },
    });
    addActionButton(actions, {
      text: "仅本次允许",
      onClick: () => {
        this.decide("once");
      },
    });
    if (this.options.allowAlways !== false) {
      addActionButton(actions, {
        text: "本会话始终允许",
        cls: "mod-cta",
        onClick: () => this.decide("always"),
      });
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
    for (const point of this.points.toReversed()) {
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
