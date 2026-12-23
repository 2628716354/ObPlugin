/**
 * GP复盘二级界面：由命令触发，按数据源表格动态生成录入表单，
 * 把目标 Markdown 当作「候选 / 持有中 / 归档」的数据源。
 *
 * 每只股票是一个 `## 股票名称` 小节，每日记录写成 Markdown 表格（首列日期 + 数据源字段列）：
 * - 三栏布局：左栏股票列表按状态分组、点选股票；中栏是所选股票的日期列表与日期选择；
 *   右栏是当天记录的详情表单；
 * - 记录日期用自研 DatePicker（放在中栏，替代原生 date input，不闪、跟随主题）；
 * - 切换日期只局部更新字段控件与日期高亮，不整块重建 DOM，避免闪烁；
 * - 中栏点某一天可回看 / 修订当天字段，日期选择器也可挑一个还没有记录的日期新增；
 * - 保存 = 新增或更新所选日期的记录行，不会覆盖其它日期；
 * - 左侧股票条目可拖到其它状态分组直接搬移（整只股票含全部历史一起搬）。
 */
import { TFile, type App } from "obsidian";
import { errorMessage } from "../../core/errors";
import { ensureParentFolder } from "../../core/vault-fs";
import { Modal } from "../../core/ui/modal";
import { Notice } from "../../core/ui/notice";
import { confirmAction } from "../../core/ui/confirm-modal";
import { DatePicker } from "../../core/ui/date-picker";
import { Dropdown } from "../../core/ui/dropdown";
import type { GpReviewModuleSettings } from "../../core/settings/config";
import {
  GP_STATUSES,
  deleteReviewEntry,
  deleteReviewRecord,
  ensureReviewTemplate,
  formatGpDate,
  isGpDate,
  listReviewEntries,
  migrateLegacyReviewEntries,
  moveReviewEntry,
  parseGpDataSource,
  renderReviewDocument,
  upsertReviewRecord,
  type GpDataSource,
  type GpEntryView,
  type GpRecordView,
  type GpReviewDocument,
  type GpStatus,
} from "./core";

/** 打开二级界面；设置不全或数据源格式不对时给出明确提示，不弹空窗 */
export async function openGpReview(app: App, settings: GpReviewModuleSettings): Promise<void> {
  const dataSourcePath = settings.dataSourcePath.trim();
  const targetPath = settings.targetPath.trim();
  if (!dataSourcePath || !targetPath) {
    new Notice("请先在 ObPlugin 设置 →「GP复盘」里选择数据源文件和目标复盘文件", 5000);
    return;
  }

  try {
    let dataSource: GpDataSource;
    try {
      const text = await app.vault.adapter.read(dataSourcePath);
      dataSource = parseGpDataSource(text);
    } catch (error) {
      new Notice(`GP复盘数据源读取失败：${errorMessage(error)}`, 8000);
      return;
    }

    const targetFile = app.vault.getAbstractFileByPath(targetPath);
    let targetContent = "";
    let targetMtime = Date.now();
    if (targetFile instanceof TFile) {
      targetContent = await app.vault.cachedRead(targetFile);
      targetMtime = targetFile.stat?.mtime ?? targetMtime;
    } else if (await app.vault.adapter.exists(targetPath)) {
      targetContent = await app.vault.adapter.read(targetPath);
      const stat = await app.vault.adapter.stat(targetPath);
      targetMtime = stat?.mtime ?? targetMtime;
    } else {
      await ensureParentFolder(app, targetPath);
      targetContent = renderReviewDocument(ensureReviewTemplate(""));
      await app.vault.create(targetPath, targetContent);
      new Notice(`已创建复盘文件：${targetPath}`, 3000);
    }

    let doc = ensureReviewTemplate(targetContent);
    // 旧格式（## 下直接写字段）迁移到文件最后修改那天的每日记录
    doc = migrateLegacyReviewEntries(doc, dataSource.fields, formatGpDate(new Date(targetMtime)));
    if (renderReviewDocument(doc) !== targetContent) {
      await writeTarget(app, targetPath, doc);
    }
    new GpReviewModal(app, dataSource, targetPath, doc).open();
  } catch (error) {
    new Notice(`打开GP复盘界面失败：${errorMessage(error)}`, 8000);
  }
}

async function writeTarget(app: App, targetPath: string, doc: GpReviewDocument): Promise<void> {
  const content = renderReviewDocument(doc);
  const file = app.vault.getAbstractFileByPath(targetPath);
  if (file instanceof TFile) await app.vault.modify(file, content);
  else await app.vault.adapter.write(targetPath, content);
}

class GpReviewModal extends Modal {
  private doc: GpReviewDocument;
  private selected: string | null = null;
  private status: GpStatus = "候选";
  private selectedDate = formatGpDate();
  private listEl!: HTMLElement;
  private datesEl!: HTMLElement;
  private formEl!: HTMLElement;
  private nameInput!: HTMLInputElement;
  private statusSelect!: Dropdown;
  private datePicker: DatePicker | null = null;
  private hintEl: HTMLElement | null = null;
  private deleteDayBtn: HTMLButtonElement | null = null;
  private fieldControls = new Map<string, Dropdown | HTMLTextAreaElement>();
  private dropdowns: Dropdown[] = [];
  private busy = false;
  private dragName: string | null = null;

  constructor(
    app: App,
    private readonly dataSource: GpDataSource,
    private readonly targetPath: string,
    doc: GpReviewDocument,
  ) {
    super(app);
    this.doc = doc;
    this.modalEl.classList.add("obplugin-gp-modal");
  }

  onOpen(): void {
    this.titleEl.setText("GP复盘");
    const meta = this.contentEl.createDiv({ cls: "obplugin-gp-meta" });
    meta.createSpan({ text: `数据源：${this.dataSource.title}` });
    meta.createSpan({ text: `目标：${this.targetPath}` });

    const layout = this.contentEl.createDiv({ cls: "obplugin-gp-layout" });
    this.listEl = layout.createDiv({ cls: "obplugin-gp-list" });
    this.datesEl = layout.createDiv({ cls: "obplugin-gp-dates" });
    this.formEl = layout.createDiv({ cls: "obplugin-gp-form" });
    this.render();
  }

  onClose(): void {
    this.disposeFormControls();
    this.endItemDrag();
    this.contentEl.empty();
  }

  private disposeFormControls(): void {
    for (const dropdown of this.dropdowns) dropdown.destroy();
    this.dropdowns = [];
    this.datePicker?.destroy();
    this.datePicker = null;
    this.fieldControls.clear();
    this.hintEl = null;
    this.deleteDayBtn = null;
  }

  private render(): void {
    // 重绘前先销毁旧控件：下拉 / 日历展开层挂在 body 上，不能随表单节点一起残留
    this.disposeFormControls();
    this.endItemDrag();
    this.listEl.empty();
    this.datesEl.empty();
    this.formEl.empty();
    this.renderList();
    this.renderDates();
    this.renderForm();
  }

  private renderList(): void {
    const head = this.listEl.createDiv({ cls: "obplugin-gp-list-head" });
    head.createSpan({ cls: "obplugin-gp-list-title", text: "股票列表" });
    const addBtn = head.createEl("button", {
      cls: "obplugin-btn",
      text: "＋ 新增",
      attr: { type: "button" },
    });
    addBtn.addEventListener("click", () => this.startNew());

    const views = listReviewEntries(this.doc, this.dataSource.fields);
    for (const status of GP_STATUSES) {
      const group = this.listEl.createDiv({ cls: "obplugin-gp-group" });
      group.dataset.gpStatus = status;
      group.addEventListener("dragover", (event) => {
        if (!this.dragName) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        group.classList.add("is-drop-target");
      });
      group.addEventListener("dragleave", (event) => {
        if (!group.contains(event.relatedTarget as Node | null)) {
          group.classList.remove("is-drop-target");
        }
      });
      group.addEventListener("drop", (event) => {
        if (!this.dragName) return;
        event.preventDefault();
        const name = this.dragName;
        this.endItemDrag();
        void this.changeStatus(status, name);
      });

      const title = group.createDiv({ cls: "obplugin-gp-group-title" });
      title.createSpan({ cls: `obplugin-gp-badge is-${GP_STATUSES.indexOf(status)}`, text: status });
      title.createSpan({
        cls: "obplugin-gp-count",
        text: String(views.filter((view) => view.status === status).length),
      });

      const items = views.filter((view) => view.status === status);
      if (items.length === 0) {
        group.createDiv({ cls: "obplugin-gp-empty", text: "（暂无）" });
        continue;
      }
      for (const item of items) {
        // 用 div 而不是 button：Chromium 里 button 设 draggable 后原生拖拽起不来
        const btn = group.createDiv({
          cls: `obplugin-gp-item${item.name === this.selected ? " is-selected" : ""}`,
          attr: { role: "button", tabindex: "0", draggable: "true" },
        });
        btn.createSpan({ cls: "obplugin-gp-item-name", text: item.name });
        if (item.records.length > 0) {
          btn.createSpan({
            cls: "obplugin-gp-item-count",
            text: `${item.records.length} 天`,
          });
        }
        const selectItem = (): void => {
          this.selected = item.name;
          this.status = status;
          // 选中股票默认回到今天，准备记今天的记录；历史在同一条目下点选
          this.selectedDate = formatGpDate();
          this.render();
        };
        btn.addEventListener("click", selectItem);
        btn.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          selectItem();
        });
        btn.addEventListener("dragstart", (event) => {
          this.dragName = item.name;
          btn.classList.add("is-dragging");
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", item.name);
          }
        });
        btn.addEventListener("dragend", () => this.endItemDrag());
      }
    }
  }

  private endItemDrag(): void {
    if (this.dragName !== null) this.dragName = null;
    for (const el of Array.from(this.listEl.querySelectorAll(".is-dragging, .is-drop-target"))) {
      el.classList.remove("is-dragging", "is-drop-target");
    }
  }

  /** 中栏：所选股票的日期选择 + 每日记录日期列表；新增股票时还没有可归属的日期 */
  private renderDates(): void {
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    const view = this.selected ? views.find((item) => item.name === this.selected) : undefined;

    const head = this.datesEl.createDiv({ cls: "obplugin-gp-list-head" });
    head.createSpan({ cls: "obplugin-gp-list-title", text: "记录日期" });
    if (view) head.createSpan({ cls: "obplugin-gp-count", text: `${view.records.length} 天` });

    if (!view) {
      this.datesEl.createDiv({
        cls: "obplugin-gp-empty",
        text: this.selected ? "股票不存在" : "选择或新增股票后按日期记录",
      });
      return;
    }

    const pickRow = this.datesEl.createDiv({ cls: "obplugin-gp-date-pick" });
    this.datePicker = new DatePicker(pickRow, { placeholder: "选择或新增日期" })
      .setValue(this.selectedDate)
      .onChange((value) => {
        if (!isGpDate(value) || value === this.selectedDate) return;
        this.applyDateSelection(value);
      });

    const records = [...view.records].sort((a, b) => b.date.localeCompare(a.date));
    if (records.length === 0) {
      this.datesEl.createDiv({ cls: "obplugin-gp-empty", text: "暂无记录，选个日期开始记录" });
      return;
    }
    const list = this.datesEl.createDiv({ cls: "obplugin-gp-date-list" });
    for (const record of records) {
      const row = list.createEl("button", {
        cls: `obplugin-gp-history-item${record.date === this.selectedDate ? " is-selected" : ""}`,
        attr: { type: "button" },
      });
      row.dataset.gpDate = record.date;
      row.createSpan({ cls: "obplugin-gp-history-date", text: record.date });
      row.createSpan({
        cls: "obplugin-gp-history-summary",
        text: this.recordSummary(record) || "（未填字段）",
      });
      row.addEventListener("click", () => {
        this.datePicker?.setValue(record.date);
        this.applyDateSelection(record.date);
      });
    }
  }

  private renderForm(): void {
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    const view = this.selected ? views.find((item) => item.name === this.selected) : undefined;
    const status = view?.status ?? this.status;
    const record = view?.records.find((item) => item.date === this.selectedDate);
    const values = record?.fields ?? {};

    this.formEl.createDiv({
      cls: "obplugin-gp-form-title",
      text: view ? `编辑：${view.name}` : "新增股票",
    });

    const nameRow = this.formEl.createDiv({ cls: "obplugin-gp-field" });
    nameRow.createEl("label", { text: "股票名称" });
    this.nameInput = nameRow.createEl("input", {
      cls: "obplugin-input",
      attr: { type: "text", placeholder: "名称或代码 + 名称" },
    });
    this.nameInput.value = view?.name ?? "";

    const statusRow = this.formEl.createDiv({ cls: "obplugin-gp-field" });
    statusRow.createEl("label", { text: "状态" });
    this.statusSelect = this.createDropdown(statusRow, GP_STATUSES.map((item) => [item, item]));
    this.statusSelect.setValue(status);
    this.statusSelect.onChange((value) => {
      void this.changeStatus(value as GpStatus);
    });

    for (const field of this.dataSource.fields) {
      const row = this.formEl.createDiv({ cls: "obplugin-gp-field" });
      row.createEl("label", { text: field.label });
      if (field.type === "enum") {
        const select = this.createDropdown(row, [
          ["", "（未填）"],
          ...field.options.map((option) => [option, option] as [string, string]),
        ]);
        select.setValue(values[field.label] ?? "");
        this.fieldControls.set(field.label, select);
      } else {
        const textarea = row.createEl("textarea", {
          cls: "obplugin-textarea",
          attr: { rows: "2", placeholder: "" },
        });
        textarea.value = values[field.label] ?? "";
        this.fieldControls.set(field.label, textarea);
      }
    }

    this.hintEl = this.formEl.createDiv({ cls: "obplugin-gp-hint" });

    const actions = this.formEl.createDiv({ cls: "obplugin-gp-actions" });
    const saveBtn = actions.createEl("button", {
      cls: "obplugin-btn mod-cta",
      text: "保存",
      attr: { type: "button" },
    });
    saveBtn.addEventListener("click", () => void this.save());
    if (view) {
      this.deleteDayBtn = actions.createEl("button", {
        cls: "obplugin-btn",
        text: "删除该日记录",
        attr: { type: "button" },
      });
      this.deleteDayBtn.addEventListener("click", () => {
        if (this.selectedDate) this.removeRecord(this.selectedDate);
      });
    }
    if (view) {
      const deleteBtn = actions.createEl("button", {
        cls: "obplugin-btn mod-warning",
        text: "删除股票",
        attr: { type: "button" },
      });
      deleteBtn.addEventListener("click", () => this.remove());
    }

    this.updateDateUi(view, record);
  }

  /** 切换日期时的局部刷新：只更新字段值、提示、删除按钮与历史高亮，不重建整块表单 */
  private applyDateSelection(date: string): void {
    this.selectedDate = date;
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    const view = this.selected ? views.find((item) => item.name === this.selected) : undefined;
    const record = view?.records.find((item) => item.date === date);
    const values = record?.fields ?? {};
    for (const [label, control] of this.fieldControls) {
      const value = values[label] ?? "";
      if (control instanceof Dropdown) control.setValue(value);
      else control.value = value;
    }
    this.datePicker?.setValue(date);
    this.updateDateUi(view, record);
  }

  private updateDateUi(view: GpEntryView | undefined, record: GpRecordView | undefined): void {
    if (this.hintEl) {
      const show = Boolean(view && !record);
      this.hintEl.hidden = !show;
      this.hintEl.textContent = show
        ? `${this.selectedDate} 还没有记录，保存后会新增这一天的记录`
        : "";
    }
    if (this.deleteDayBtn) this.deleteDayBtn.hidden = !record;
    for (const item of Array.from(
      this.datesEl.querySelectorAll<HTMLElement>(".obplugin-gp-history-item"),
    )) {
      item.classList.toggle("is-selected", item.dataset.gpDate === this.selectedDate);
    }
  }

  private recordSummary(record: GpRecordView): string {
    return this.dataSource.fields
      .map((field) => record.fields[field.label]?.replace(/\s+/g, " ").trim() ?? "")
      .filter(Boolean)
      .join(" · ");
  }

  /** 统一用插件自研下拉（避免 Electron / Windows 原生 select 展开时闪烁） */
  private createDropdown(parent: HTMLElement, options: [string, string][]): Dropdown {
    const dropdown = new Dropdown(parent);
    for (const [value, label] of options) dropdown.addOption(value, label);
    this.dropdowns.push(dropdown);
    return dropdown;
  }

  private controlValue(control: Dropdown | HTMLTextAreaElement): string {
    return control instanceof Dropdown ? control.getValue() : control.value;
  }

  private startNew(): void {
    this.selected = null;
    this.status = "候选";
    this.selectedDate = formatGpDate();
    this.render();
    this.nameInput.focus();
  }

  private async changeStatus(next: GpStatus, targetName?: string): Promise<void> {
    if (this.busy) return;
    const name = targetName ?? this.selected;
    if (!name) {
      this.status = next;
      return;
    }
    if (!GP_STATUSES.includes(next)) return;
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    const current = views.find((item) => item.name === name);
    if (!current || current.status === next) return;
    this.busy = true;
    try {
      const nextDoc = moveReviewEntry(this.doc, name, next);
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      if (this.selected === name) this.status = next;
      this.render();
      new Notice(`「${name}」已移到「${next}」`, 2000);
    } catch (error) {
      new Notice(`状态切换失败：${errorMessage(error)}`, 5000);
      if (this.selected === name) {
        this.status = current.status ?? "候选";
        this.statusSelect?.setValue(this.status);
      }
    } finally {
      this.busy = false;
    }
  }

  private async save(): Promise<void> {
    if (this.busy) return;
    const name = this.nameInput.value.trim();
    if (!name) {
      new Notice("请填写股票名称", 3000);
      this.nameInput.focus();
      return;
    }
    const date = this.selectedDate;
    if (!isGpDate(date)) {
      new Notice("请选择有效的记录日期（YYYY-MM-DD）", 3000);
      this.datePicker?.focus();
      return;
    }
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    if (views.some((item) => item.name === name && item.name !== this.selected)) {
      new Notice(`已存在同名条目「${name}」`, 3000);
      return;
    }
    const status = this.statusSelect.getValue() as GpStatus;
    const values: Record<string, string> = {};
    for (const [label, control] of this.fieldControls) {
      values[label] = this.controlValue(control);
    }

    this.busy = true;
    try {
      const nextDoc = upsertReviewRecord(this.doc, {
        status,
        name,
        date,
        values,
        fields: this.dataSource.fields,
        previousName: this.selected ?? undefined,
      });
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.selected = name;
      this.status = status;
      this.selectedDate = date;
      this.render();
      new Notice(`已保存「${name}」${date} 的记录（${status}）`, 2000);
    } catch (error) {
      new Notice(`保存失败：${errorMessage(error)}`, 5000);
    } finally {
      this.busy = false;
    }
  }

  private remove(): void {
    if (!this.selected || this.busy) return;
    const name = this.selected;
    confirmAction(this.app, {
      title: "删除股票条目",
      message: `确定从「${this.targetPath}」删除「${name}」的全部记录吗？`,
      cta: "删除",
      onConfirm: () => {
        const nextDoc = deleteReviewEntry(this.doc, name);
        void writeTarget(this.app, this.targetPath, nextDoc)
          .then(() => {
            this.doc = nextDoc;
            this.selected = null;
            this.selectedDate = formatGpDate();
            this.render();
            new Notice(`已删除「${name}」`, 2000);
          })
          .catch((error) => new Notice(`删除失败：${errorMessage(error)}`, 5000));
      },
    });
  }

  private removeRecord(date: string): void {
    if (!this.selected || this.busy) return;
    const name = this.selected;
    confirmAction(this.app, {
      title: "删除该日记录",
      message: `确定删除「${name}」在 ${date} 的记录吗？其它日期不受影响。`,
      cta: "删除",
      onConfirm: () => {
        const nextDoc = deleteReviewRecord(this.doc, name, date);
        void writeTarget(this.app, this.targetPath, nextDoc)
          .then(() => {
            this.doc = nextDoc;
            this.selectedDate = formatGpDate();
            this.render();
            new Notice(`已删除「${name}」${date} 的记录`, 2000);
          })
          .catch((error) => new Notice(`删除失败：${errorMessage(error)}`, 5000));
      },
    });
  }
}
