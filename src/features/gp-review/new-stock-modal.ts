/**
 * GP复盘「新增股票」弹窗：点左栏「＋ 新增」后弹出，只收股票名称 + 初始状态。
 * 创建成功后由二级界面负责写盘、选中新条目并聚焦右侧「记一条」。
 */
import type { App } from "obsidian";
import { Dropdown } from "../../core/ui/dropdown";
import { Modal } from "../../core/ui/modal";
import { addConfirmButtons } from "../../core/ui/modal-actions";
import { Notice } from "../../core/ui/notice";
import { GP_STATUSES, type GpStatus } from "./core";

export interface NewStockModalOptions {
  /** 已存在的股票名（重名直接提示、不关闭弹窗） */
  existingNames: readonly string[];
  initialStatus?: GpStatus;
  /** 提交：写盘并选中新股票，成功返回 true（弹窗随后关闭） */
  onSubmit: (name: string, status: GpStatus) => Promise<boolean>;
}

export class GpNewStockModal extends Modal {
  private nameInput: HTMLInputElement | null = null;
  private statusSelect: Dropdown | null = null;
  private confirmButton: HTMLButtonElement | null = null;
  private busy = false;

  constructor(
    app: App,
    private readonly options: NewStockModalOptions,
  ) {
    super(app);
    this.modalEl.classList.add("obplugin-gp-new-modal");
  }

  onOpen(): void {
    this.titleEl.setText("新增股票");
    this.contentEl.createDiv({
      cls: "obplugin-gp-hint",
      text: "只需名称和状态；创建后在右侧直接「记一条」，也可以从左侧拖到其它分组。",
    });

    const nameRow = this.contentEl.createDiv({ cls: "obplugin-gp-field" });
    nameRow.createEl("label", { text: "股票名称" });
    const nameInput = nameRow.createEl("input", {
      cls: "obplugin-input",
      attr: { type: "text", placeholder: "名称或代码 + 名称" },
    });
    nameInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      void this.submit();
    });
    this.nameInput = nameInput;

    const statusRow = this.contentEl.createDiv({ cls: "obplugin-gp-field" });
    statusRow.createEl("label", { text: "状态" });
    const statusSelect = new Dropdown(statusRow);
    for (const status of GP_STATUSES) statusSelect.addOption(status, status);
    statusSelect.setValue(this.options.initialStatus ?? "候选");
    this.statusSelect = statusSelect;

    const actions = this.contentEl.createDiv({ cls: "obplugin-gp-actions" });
    const { confirm } = addConfirmButtons(actions, {
      cancelText: "取消",
      cancelClass: "obplugin-btn",
      onCancel: () => this.close(),
      confirmText: "创建股票",
      confirmClass: "obplugin-btn mod-cta",
      onConfirm: () => void this.submit(),
    });
    this.confirmButton = confirm;

    nameInput.focus({ preventScroll: true });
  }

  onClose(): void {
    this.statusSelect?.destroy();
    this.statusSelect = null;
    this.nameInput = null;
    this.confirmButton = null;
    this.busy = false;
    this.contentEl.empty();
  }

  private async submit(): Promise<void> {
    if (this.busy) return;
    const name = this.nameInput?.value.trim() ?? "";
    if (!name) {
      new Notice("请填写股票名称", 3000);
      this.nameInput?.focus({ preventScroll: true });
      return;
    }
    if (this.options.existingNames.includes(name)) {
      new Notice(`已存在同名条目「${name}」`, 3000);
      this.nameInput?.focus({ preventScroll: true });
      return;
    }
    const status = (this.statusSelect?.getValue() ?? "候选") as GpStatus;
    this.busy = true;
    if (this.confirmButton) this.confirmButton.disabled = true;
    try {
      const ok = await this.options.onSubmit(name, status);
      if (ok) this.close();
    } finally {
      this.busy = false;
      if (this.confirmButton) this.confirmButton.disabled = false;
    }
  }
}
