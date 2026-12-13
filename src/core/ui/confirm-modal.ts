/**
 * 通用二次确认弹窗：删除 / 移除这类不可撤销的动作统一走这里，
 * 不要用「点两次」或 `window.confirm`（前者容易误触，后者在 Electron 里样式割裂）。
 */
import { App, Modal } from "obsidian";

export interface ConfirmOptions {
  title: string;
  /** 正文，支持多行（\n 会按段落渲染） */
  message: string;
  /** 确认按钮文案，默认「确定」 */
  cta?: string;
  /** 取消按钮文案，默认「取消」 */
  cancel?: string;
  /** 确认后执行；弹窗会先关闭 */
  onConfirm: () => void;
  /** 取消 / Esc / 点遮罩关闭时执行；确认时不触发 */
  onCancel?: () => void;
}

export class ConfirmModal extends Modal {
  /** 已经点过确认：关闭时不再当成取消 */
  private settled = false;

  constructor(
    app: App,
    private readonly options: ConfirmOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.options.title);

    for (const line of this.options.message.split("\n")) {
      this.contentEl.createEl("p", { text: line, cls: "obplugin-confirm-text" });
    }

    const actions = this.contentEl.createDiv({ cls: "obplugin-confirm-actions" });
    const cancel = actions.createEl("button", {
      text: this.options.cancel ?? "取消",
      cls: "obplugin-btn",
      attr: { type: "button" },
    });
    cancel.addEventListener("click", () => this.close());

    const confirm = actions.createEl("button", {
      text: this.options.cta ?? "确定",
      cls: "obplugin-btn mod-warning",
      attr: { type: "button" },
    });
    confirm.addEventListener("click", () => {
      this.settled = true;
      this.close();
      this.options.onConfirm();
    });

    // 默认焦点给取消，避免顺手回车把东西删了
    cancel.focus();
  }

  onClose(): void {
    if (!this.settled) this.options.onCancel?.();
    this.contentEl.empty();
  }
}

/** 弹出二次确认；返回的 Promise 在确认时 resolve，取消时不做任何事 */
export function confirmAction(app: App, options: ConfirmOptions): void {
  new ConfirmModal(app, options).open();
}
