/**
 * LLM 对话面板用到的轻量弹窗：
 * - 文本输入（重命名会话）
 * - 二次确认（删除会话）
 * - 笔记选择（附加 @ 上下文）
 */
import { App, Modal, SuggestModal, TFile } from "obsidian";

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
