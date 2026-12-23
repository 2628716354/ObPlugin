/**
 * GP复盘「流水记录」详情弹窗：点流水卡片上的图标打开，
 * 显示该条记录的完整字段（含未填项），可在弹窗内编辑保存或删除这条。
 */
import type { App } from "obsidian";
import { confirmAction } from "../../core/ui/confirm-modal";
import { Dropdown } from "../../core/ui/dropdown";
import { addActionButton } from "../../core/ui/modal-actions";
import { Modal } from "../../core/ui/modal";
import { Notice } from "../../core/ui/notice";
import {
  isGpDate,
  parseGpRecordTime,
  recordClockPart,
  recordDatePart,
  type GpField,
} from "./core";

export interface RecordModalOptions {
  stockName: string;
  /** 记录时间（`YYYY-MM-DD HH:mm`；旧数据可能是纯日期） */
  time: string;
  fields: readonly GpField[];
  /** 记录字段值（按数据源字段名） */
  values: Record<string, string>;
  /** 保存修改：写盘并刷新流水，成功返回 true（弹窗随后关闭） */
  onSave: (values: Record<string, string>) => Promise<boolean>;
  /** 删除这条记录（二次确认在本弹窗内做）；成功返回 true（弹窗随后关闭） */
  onDelete: () => Promise<boolean>;
}

const WEEKDAYS = "日一二三四五六";

export class GpRecordModal extends Modal {
  private editing = false;
  private busy = false;
  private editControls = new Map<string, Dropdown | HTMLTextAreaElement>();
  private editDropdowns: Dropdown[] = [];
  private actionButtons: HTMLButtonElement[] = [];

  constructor(
    app: App,
    private readonly options: RecordModalOptions,
  ) {
    super(app);
    this.modalEl.classList.add("obplugin-gp-record-modal");
  }

  onOpen(): void {
    this.titleEl.setText("流水记录");
    this.render();
  }

  onClose(): void {
    this.disposeEditControls();
    this.actionButtons = [];
    this.busy = false;
    this.contentEl.empty();
  }

  private disposeEditControls(): void {
    for (const dropdown of this.editDropdowns) dropdown.destroy();
    this.editDropdowns = [];
    this.editControls.clear();
  }

  private normalizedTime(): string {
    return parseGpRecordTime(this.options.time) ?? this.options.time;
  }

  private whenLabel(): string {
    const time = this.normalizedTime();
    const date = recordDatePart(time);
    const clock = recordClockPart(time);
    if (!isGpDate(date)) return time;
    const [year, month, day] = date.split("-").map(Number);
    const weekday = `周${WEEKDAYS[new Date(year, month - 1, day).getDay()]}`;
    return `${date} ${weekday} · ${clock || "时间未记"}`;
  }

  private render(): void {
    this.disposeEditControls();
    this.actionButtons = [];
    this.contentEl.empty();

    const head = this.contentEl.createDiv({ cls: "obplugin-gp-record-head" });
    head.createSpan({ cls: "obplugin-gp-record-stock", text: this.options.stockName });
    head.createSpan({ cls: "obplugin-gp-record-time", text: this.whenLabel() });

    if (this.editing) this.renderEdit();
    else this.renderView();
  }

  private renderView(): void {
    const list = this.contentEl.createDiv({ cls: "obplugin-gp-record-fields" });
    let shown = 0;
    for (const field of this.options.fields) {
      shown += 1;
      const value = (this.options.values[field.label] ?? "").trim();
      const row = list.createDiv({ cls: "obplugin-gp-record-row" });
      row.createSpan({ cls: "obplugin-gp-record-label", text: field.label });
      row.createSpan({
        cls: `obplugin-gp-record-value${value ? "" : " is-empty"}`,
        text: value || "（未填）",
      });
    }
    if (shown === 0) {
      list.createDiv({ cls: "obplugin-gp-empty", text: "数据源里还没有字段" });
    }

    const actions = this.contentEl.createDiv({ cls: "obplugin-gp-record-actions" });
    this.addButton(actions, "删除", "obplugin-btn mod-warning obplugin-gp-record-delete", () =>
      this.confirmDelete(),
    );
    this.addButton(actions, "关闭", "obplugin-btn", () => this.close());
    this.addButton(actions, "编辑", "obplugin-btn mod-cta", () => this.startEdit());
  }

  private renderEdit(): void {
    const form = this.contentEl.createDiv({ cls: "obplugin-gp-record-edit" });
    for (const field of this.options.fields) {
      const row = form.createDiv({ cls: "obplugin-gp-field" });
      row.createEl("label", { text: field.label });
      const value = this.options.values[field.label] ?? "";
      if (field.type === "enum") {
        const select = new Dropdown(row);
        select.addOption("", "（未填）");
        for (const option of field.options) select.addOption(option, option);
        select.setValue(value);
        this.editDropdowns.push(select);
        this.editControls.set(field.label, select);
      } else {
        const textarea = row.createEl("textarea", {
          cls: "obplugin-textarea",
          attr: { rows: "3" },
        });
        textarea.value = value;
        this.editControls.set(field.label, textarea);
      }
    }

    const actions = this.contentEl.createDiv({ cls: "obplugin-gp-record-actions" });
    this.addButton(actions, "取消", "obplugin-btn", () => {
      this.editing = false;
      this.render();
    });
    this.addButton(actions, "保存修改", "obplugin-btn mod-cta", () => void this.save());
    this.focusFirstControl();
  }

  private addButton(
    parent: HTMLElement,
    text: string,
    cls: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = addActionButton(parent, { text, cls, onClick: () => onClick() });
    this.actionButtons.push(button);
    return button;
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    for (const button of this.actionButtons) button.disabled = busy;
  }

  private startEdit(): void {
    if (this.busy) return;
    this.editing = true;
    this.render();
  }

  private focusFirstControl(): void {
    const first = this.editControls.values().next().value as
      | Dropdown
      | HTMLTextAreaElement
      | undefined;
    if (!first) return;
    if (first instanceof Dropdown) first.buttonEl.focus({ preventScroll: true });
    else first.focus({ preventScroll: true });
  }

  private collectValues(): Record<string, string> {
    const values: Record<string, string> = {};
    for (const [label, control] of this.editControls) {
      values[label] = control instanceof Dropdown ? control.getValue() : control.value;
    }
    return values;
  }

  private async save(): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      const ok = await this.options.onSave(this.collectValues());
      if (ok) this.close();
    } finally {
      this.setBusy(false);
    }
  }

  private confirmDelete(): void {
    if (this.busy) return;
    const time = this.normalizedTime();
    const label = recordClockPart(time) ? time : recordDatePart(time);
    confirmAction(this.app, {
      title: "删除该条记录",
      message: `确定删除「${this.options.stockName}」在 ${label} 的这条记录吗？其它记录不受影响。`,
      cta: "删除",
      onConfirm: () => void this.deleteRecord(),
    });
  }

  private async deleteRecord(): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      const ok = await this.options.onDelete();
      if (ok) this.close();
    } finally {
      this.setBusy(false);
    }
  }
}
