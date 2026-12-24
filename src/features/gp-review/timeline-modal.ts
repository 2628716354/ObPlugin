/**
 * GP复盘「流水记录」弹窗：点左栏股票条目上的流水图标打开。
 *
 * 布局参考常见竖向时间轴：左栏竖向轴线 + 每条记录一个节点（头行按「完整时间 / 星期 / 主动作 / 右侧编辑图标」，
 * 下方按宽度百分比只列其余字段内容），右栏是所选记录的编辑区（点头行图标在右栏打开表单，不再内联挤占时间轴）。
 * 保存 / 删除回调父界面写盘，仍保持「主界面 → 流水弹窗」两层。
 */
import type { App } from "obsidian";
import { confirmAction } from "../../core/ui/confirm-modal";
import { Dropdown } from "../../core/ui/dropdown";
import { createIconButton } from "../../core/ui/icon-button";
import { addActionButton } from "../../core/ui/modal-actions";
import { Modal } from "../../core/ui/modal";
import {
  GP_STATUSES,
  isGpDate,
  recordClockPart,
  recordDatePart,
  resolveGpFieldSpan,
  type GpEntryView,
  type GpField,
  type GpRecordView,
} from "./core";

export interface TimelineModalOptions {
  stockName: string;
  fields: readonly GpField[];
  /** 每次渲染取最新条目（保存 / 删除后父界面已更新 doc） */
  getEntry: () => GpEntryView | undefined;
  onSaveRecord: (time: string, values: Record<string, string>) => Promise<boolean>;
  /** 追加：保留原记录，在下方追加不带时间的修订行 */
  onAppendRecord: (time: string, values: Record<string, string>) => Promise<boolean>;
  onDeleteRecord: (time: string) => Promise<boolean>;
}

type FieldControl = Dropdown | HTMLTextAreaElement;

const WEEKDAYS = "日一二三四五六";

export class GpTimelineModal extends Modal {
  private editingTime: string | null = null;
  private busy = false;
  private listEl!: HTMLElement;
  private editorEl!: HTMLElement;
  private editControls = new Map<string, FieldControl>();
  private editDropdowns: Dropdown[] = [];
  private actionButtons: HTMLButtonElement[] = [];

  constructor(
    app: App,
    private readonly options: TimelineModalOptions,
  ) {
    super(app);
    this.modalEl.classList.add("obplugin-gp-timeline-modal");
  }

  onOpen(): void {
    this.titleEl.setText("流水记录");
    this.render();
  }

  onClose(): void {
    this.disposeEditControls();
    this.actionButtons = [];
    this.editingTime = null;
    this.busy = false;
    this.contentEl.empty();
  }

  private disposeEditControls(): void {
    for (const dropdown of this.editDropdowns) dropdown.destroy();
    this.editDropdowns = [];
    this.editControls.clear();
  }

  private weekdayLabel(date: string): string {
    if (!isGpDate(date)) return "";
    const [year, month, day] = date.split("-").map(Number);
    return `周${WEEKDAYS[new Date(year, month - 1, day).getDay()]}`;
  }

  private usesFieldWidths(): boolean {
    return this.options.fields.some((field) => field.width !== undefined);
  }

  private render(): void {
    this.disposeEditControls();
    this.actionButtons = [];
    this.contentEl.empty();

    const entry = this.options.getEntry();
    if (!entry) {
      this.contentEl.createDiv({
        cls: "obplugin-gp-empty",
        text: `股票「${this.options.stockName}」已不存在`,
      });
      return;
    }

    const head = this.contentEl.createDiv({ cls: "obplugin-gp-timeline-modal-head" });
    head.createSpan({ cls: "obplugin-gp-stock-name", text: entry.name });
    const status = entry.status ?? "候选";
    head.createSpan({
      cls: `obplugin-gp-badge is-${Math.max(0, GP_STATUSES.indexOf(status))}`,
      text: status,
    });
    head.createSpan({
      cls: "obplugin-gp-count",
      text: `共 ${entry.records.length} 条`,
    });

    if (entry.records.length === 0) {
      this.contentEl.createDiv({
        cls: "obplugin-gp-empty",
        text: "还没有流水记录，回到复盘界面在「记一条」里记录",
      });
      return;
    }

    const layout = this.contentEl.createDiv({ cls: "obplugin-gp-timeline-layout" });
    this.listEl = layout.createDiv({ cls: "obplugin-gp-timeline-pane" });
    this.editorEl = layout.createDiv({ cls: "obplugin-gp-editor-pane" });
    if (!this.editingTime || !entry.records.some((record) => record.time === this.editingTime)) {
      this.editingTime = null;
    }
    this.renderList(entry);
    this.renderEditor(entry);
  }

  /** 渲染左侧竖向时间轴：每条记录一个节点，头行集中放日期 / 星期 / 动作 / 时刻 / 编辑图标 */
  private renderList(entry: GpEntryView): void {
    this.listEl.empty();
    const timeline = this.listEl.createDiv({ cls: "obplugin-gp-timeline" });
    const records = [...entry.records].sort((a, b) => b.time.localeCompare(a.time));
    for (const record of records) {
      const card = timeline.createDiv({
        cls: `obplugin-gp-card${record.time === this.editingTime ? " is-active" : ""}`,
        attr: { "data-gp-time": record.time },
      });
      this.renderCard(card, record);
    }
  }

  /** 只切换左栏高亮，不重建列表，保住时间轴滚动位置 */
  private updateListSelection(): void {
    for (const card of Array.from(this.listEl.querySelectorAll(".obplugin-gp-card"))) {
      card.classList.toggle("is-active", card.getAttribute("data-gp-time") === this.editingTime);
    }
  }

  /** 主动作字段：数据源 ID 为 action 或列名含「动作」优先，否则取第一个枚举字段 */
  private actionField(): GpField | undefined {
    const fields = this.options.fields;
    return (
      fields.find((field) => field.id?.toLowerCase() === "action") ??
      fields.find((field) => field.label.includes("动作")) ??
      fields.find((field) => field.type === "enum") ??
      fields[0]
    );
  }

  private renderCard(card: HTMLElement, record: GpRecordView): void {
    const action = this.actionField();
    const date = recordDatePart(record.time);
    const clock = recordClockPart(record.time);
    const head = card.createDiv({ cls: "obplugin-gp-card-head" });
    head.createSpan({
      cls: `obplugin-gp-card-time${clock ? "" : " is-legacy"}`,
      text: clock ? `${date} ${clock}` : `${date} 时间未记`,
    });
    const weekday = this.weekdayLabel(date);
    if (weekday) head.createSpan({ cls: "obplugin-gp-count", text: weekday });
    if (action) {
      const original = record.originalFields[action.label] ?? "";
      const current = record.fields[action.label] ?? "";
      if (original.trim() || current.trim()) {
        this.fillValue(head.createSpan({ cls: "obplugin-gp-card-action" }), original, current);
      }
    }
    createIconButton(head, {
      icon: "file-text",
      tooltip: "在右侧查看 / 修改这条记录",
      cls: "obplugin-gp-card-open",
      preventDefault: true,
      onClick: () => this.startEdit(record.time),
    });

    // 主动作已在头行展示，其余字段只写内容；与原始值不同的画删除线并并排显示新值
    const useWidths = this.usesFieldWidths();
    const others = this.options.fields.filter((field) => field !== action);
    if (
      !others.some(
        (field) => (record.fields[field.label] ?? "").trim() || (record.originalFields[field.label] ?? "").trim(),
      )
    ) {
      return;
    }
    const details = card.createDiv({
      cls: `obplugin-gp-card-details${useWidths ? " has-widths" : ""}`,
    });
    for (const field of others) {
      const original = record.originalFields[field.label] ?? "";
      const current = record.fields[field.label] ?? "";
      if (!useWidths && !current.trim() && !original.trim()) continue;
      const cell = details.createDiv({ cls: "obplugin-gp-card-detail" });
      if (useWidths) cell.style.gridColumn = `span ${resolveGpFieldSpan(field)}`;
      this.fillValue(cell, original, current);
    }
  }

  /** 过时值画删除线、旁边显示新值；未变化时只写当前值 */
  private fillValue(el: HTMLElement, original: string, current: string): void {
    const oldText = original.trim().replace(/\s+/g, " ");
    const newText = current.trim().replace(/\s+/g, " ");
    if (oldText && oldText !== newText) {
      el.createEl("del", { text: oldText });
      if (newText) el.createSpan({ cls: "obplugin-gp-revised-new", text: newText });
    } else {
      el.setText(newText);
    }
  }

  /** 渲染右侧编辑区：未选中时给提示，选中后显示该记录的全部字段 */
  private renderEditor(entry: GpEntryView): void {
    this.disposeEditControls();
    this.actionButtons = [];
    this.editorEl.empty();
    const record = this.editingTime
      ? entry.records.find((item) => item.time === this.editingTime)
      : undefined;
    if (!record) {
      this.editorEl.createDiv({ cls: "obplugin-gp-editor-title", text: "记录详情" });
      this.editorEl.createDiv({
        cls: "obplugin-gp-hint",
        text: "点左侧时间轴某条记录右侧的图标，在这里查看和修改。",
      });
      return;
    }

    const head = this.editorEl.createDiv({ cls: "obplugin-gp-editor-head" });
    const title = head.createDiv({ cls: "obplugin-gp-editor-title", text: "编辑记录" });
    title.createSpan({
      cls: "obplugin-gp-editor-time",
      text: `${recordDatePart(record.time)}${recordClockPart(record.time) ? ` · ${recordClockPart(record.time)}` : ""}`,
    });
    createIconButton(head, {
      icon: "x",
      tooltip: "收起编辑区",
      cls: "obplugin-gp-editor-close",
      onClick: () => this.cancelEdit(),
    });

    const useWidths = this.usesFieldWidths();
    const form = this.editorEl.createDiv({
      cls: `obplugin-gp-record-edit${useWidths ? " has-widths" : ""}`,
    });
    for (const field of this.options.fields) {
      const row = form.createDiv({ cls: "obplugin-gp-field" });
      if (useWidths) row.style.gridColumn = `span ${resolveGpFieldSpan(field)}`;
      row.createEl("label", { text: field.label });
      const value = record.fields[field.label] ?? "";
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

    const actions = this.editorEl.createDiv({ cls: "obplugin-gp-record-actions" });
    this.addButton(actions, "删除", "obplugin-btn mod-warning obplugin-gp-record-delete", () =>
      this.confirmDelete(record.time),
    );
    this.addButton(actions, "取消", "obplugin-btn", () => this.cancelEdit());
    this.addButton(actions, "追加", "obplugin-btn obplugin-gp-append-btn", () => {
      void this.append(record.time);
    });
    this.addButton(actions, "保存修改", "obplugin-btn mod-cta", () => {
      void this.save(record.time);
    });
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

  private startEdit(time: string): void {
    if (this.busy) return;
    this.editingTime = time;
    this.updateListSelection();
    const entry = this.options.getEntry();
    if (entry) this.renderEditor(entry);
  }

  private cancelEdit(): void {
    if (this.busy) return;
    this.editingTime = null;
    this.updateListSelection();
    const entry = this.options.getEntry();
    if (entry) this.renderEditor(entry);
  }

  private focusFirstControl(): void {
    const first = this.editControls.values().next().value as FieldControl | undefined;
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

  private async save(time: string): Promise<void> {
    if (this.busy) return;
    const values = this.collectValues();
    this.setBusy(true);
    try {
      const ok = await this.options.onSaveRecord(time, values);
      if (ok) {
        this.editingTime = null;
        this.render();
      }
    } finally {
      this.setBusy(false);
    }
  }

  private async append(time: string): Promise<void> {
    if (this.busy) return;
    const values = this.collectValues();
    this.setBusy(true);
    try {
      const ok = await this.options.onAppendRecord(time, values);
      if (ok) {
        this.editingTime = null;
        this.render();
      }
    } finally {
      this.setBusy(false);
    }
  }

  private confirmDelete(time: string): void {
    if (this.busy) return;
    const label = recordClockPart(time) ? time : recordDatePart(time);
    confirmAction(this.app, {
      title: "删除该条记录",
      message: `确定删除「${this.options.stockName}」在 ${label} 的这条记录吗？其它记录不受影响。`,
      cta: "删除",
      onConfirm: () => void this.deleteRecord(time),
    });
  }

  private async deleteRecord(time: string): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      const ok = await this.options.onDeleteRecord(time);
      if (ok) {
        this.editingTime = null;
        this.render();
      }
    } finally {
      this.setBusy(false);
    }
  }
}
