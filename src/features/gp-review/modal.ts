/**
 * GP复盘二级界面：由命令触发，按数据源表格动态生成字段，
 * 把目标 Markdown 当作「候选 / 持有中 / 归档」的时间流水本。
 *
 * 每只股票是一个 `## 股票名称` 小节，记录按时间流水追加成 Markdown 表格
 * （`| 时间 | 字段… |`，时间为 `YYYY-MM-DD HH:mm`，按时间倒序，同一天可多条）：
 * - 左栏股票列表按状态分组，点选股票；条目可拖到其它分组直接搬移（整只含全部流水）；
 * - 「＋ 新增」弹 `GpNewStockModal` 对话框填名称 + 状态，建完自动选中并聚焦快速记录；
 * - 右栏上方「记一条」快速表单：填字段点记录（或 Ctrl/Cmd+Enter）自动打上当前时间追加；
 * - 右栏下方按日期分组展示该股票的流水卡片（紧凑摘要 + 详情图标），
 *   点图标弹 `GpRecordModal` 查看整条记录，可在弹窗内编辑保存 / 删除；
 * - 同一分钟连续记录由 `resolveRecordTime` 顺延 1 分钟，避免撞时间键。
 */
import { TFile, type App } from "obsidian";
import { errorMessage } from "../../core/errors";
import { ensureParentFolder } from "../../core/vault-fs";
import { Modal } from "../../core/ui/modal";
import { Notice } from "../../core/ui/notice";
import { confirmAction } from "../../core/ui/confirm-modal";
import { Dropdown } from "../../core/ui/dropdown";
import { createIconButton } from "../../core/ui/icon-button";
import type { GpReviewModuleSettings } from "../../core/settings/config";
import {
  GP_STATUSES,
  addReviewEntry,
  addReviewRecord,
  deleteReviewEntry,
  deleteReviewRecord,
  ensureReviewTemplate,
  formatGpDate,
  formatGpDateTime,
  isGpDate,
  listReviewEntries,
  migrateLegacyReviewEntries,
  moveReviewEntry,
  parseGpDataSource,
  recordClockPart,
  recordDatePart,
  renderReviewDocument,
  resolveRecordTime,
  updateReviewRecord,
  type GpDataSource,
  type GpEntryView,
  type GpRecordView,
  type GpReviewDocument,
  type GpStatus,
} from "./core";
import { GpNewStockModal } from "./new-stock-modal";
import { GpRecordModal } from "./record-modal";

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
    // 旧格式（## 下直接写字段）迁移到文件最后修改那天的记录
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

type FieldControl = Dropdown | HTMLTextAreaElement;

class GpReviewModal extends Modal {
  private doc: GpReviewDocument;
  private selected: string | null = null;
  private status: GpStatus = "候选";
  private listEl!: HTMLElement;
  private mainEl!: HTMLElement;
  private timelineEl: HTMLElement | null = null;
  private dropdowns: Dropdown[] = [];
  private composerDropdowns: Dropdown[] = [];
  private composerControls = new Map<string, FieldControl>();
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
    this.mainEl = layout.createDiv({ cls: "obplugin-gp-main" });

    // 打开时优先落在「持有中」第一只股票，早上 9 点直接就能记
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    const initial = views.find((item) => item.status === "持有中") ?? views[0] ?? null;
    if (initial) {
      this.selected = initial.name;
      this.status = initial.status ?? "候选";
    }
    this.render();
  }

  onClose(): void {
    this.disposeAllControls();
    this.endItemDrag();
    this.contentEl.empty();
  }

  private disposeAllControls(): void {
    this.disposeDropdowns(this.dropdowns);
    this.disposeDropdowns(this.composerDropdowns);
    this.composerControls.clear();
    this.timelineEl = null;
  }

  private disposeDropdowns(list: Dropdown[]): void {
    for (const dropdown of list) dropdown.destroy();
    list.length = 0;
  }

  private render(): void {
    this.disposeAllControls();
    this.endItemDrag();
    this.listEl.empty();
    this.mainEl.empty();
    this.renderList();
    this.renderMain();
  }

  private currentView(): GpEntryView | undefined {
    if (!this.selected) return undefined;
    return listReviewEntries(this.doc, this.dataSource.fields).find(
      (item) => item.name === this.selected,
    );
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
            text: `${item.records.length} 条`,
          });
        }
        const selectItem = (): void => {
          this.selected = item.name;
          this.status = status;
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

  private renderMain(): void {
    const view = this.currentView();
    if (!view) {
      this.renderEmptyState();
      return;
    }
    this.renderStock(view);
  }

  private renderEmptyState(): void {
    const panel = this.mainEl.createDiv({ cls: "obplugin-gp-panel" });
    panel.createDiv({ cls: "obplugin-gp-form-title", text: "未选择股票" });
    panel.createDiv({
      cls: "obplugin-gp-hint",
      text: "从左侧选一只股票开始记录；新增点左栏「＋ 新增」会弹出对话框填写名称和状态。",
    });
  }

  private renderStock(view: GpEntryView): void {
    const head = this.mainEl.createDiv({ cls: "obplugin-gp-main-head" });
    const titleWrap = head.createDiv({ cls: "obplugin-gp-stock" });
    titleWrap.createSpan({ cls: "obplugin-gp-stock-name", text: view.name });
    const badgeStatus = view.status ?? "候选";
    titleWrap.createSpan({
      cls: `obplugin-gp-badge is-${Math.max(0, GP_STATUSES.indexOf(badgeStatus))}`,
      text: badgeStatus,
    });

    const tools = head.createDiv({ cls: "obplugin-gp-stock-tools" });
    const statusSelect = this.createDropdown(
      tools,
      this.dropdowns,
      GP_STATUSES.map((item) => [item, item]),
    );
    statusSelect.setValue(badgeStatus);
    statusSelect.onChange((value) => {
      void this.changeStatus(value as GpStatus);
    });
    const deleteBtn = tools.createEl("button", {
      cls: "obplugin-btn mod-warning",
      text: "删除股票",
      attr: { type: "button" },
    });
    deleteBtn.addEventListener("click", () => this.remove());

    this.renderComposer(view.name);
    this.timelineEl = this.mainEl.createDiv({ cls: "obplugin-gp-timeline" });
    this.renderTimeline(view);
  }

  /** 右栏上方：快速记一条；时间在点「记录」时取当前时刻 */
  private renderComposer(viewName: string): void {
    const composer = this.mainEl.createDiv({ cls: "obplugin-gp-composer" });
    const head = composer.createDiv({ cls: "obplugin-gp-composer-head" });
    head.createSpan({ cls: "obplugin-gp-form-title", text: "记一条" });
    head.createSpan({
      cls: "obplugin-gp-composer-hint",
      text: "自动记当前时间 · Ctrl/Cmd+Enter 保存",
    });

    const grid = composer.createDiv({ cls: "obplugin-gp-composer-grid" });
    for (const field of this.dataSource.fields) {
      const row = grid.createDiv({
        cls: `obplugin-gp-field${field.type === "enum" ? "" : " is-wide"}`,
      });
      row.createEl("label", { text: field.label });
      if (field.type === "enum") {
        const select = this.createDropdown(row, this.composerDropdowns, [
          ["", "（未填）"],
          ...field.options.map((option) => [option, option] as [string, string]),
        ]);
        select.setValue("");
        this.composerControls.set(field.label, select);
      } else {
        const textarea = row.createEl("textarea", {
          cls: "obplugin-textarea",
          attr: { rows: "2", placeholder: "记下今天的打算 / 复盘" },
        });
        textarea.value = "";
        this.composerControls.set(field.label, textarea);
      }
    }

    composer.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      void this.record(viewName);
    });

    const actions = composer.createDiv({ cls: "obplugin-gp-actions" });
    const recordBtn = actions.createEl("button", {
      cls: "obplugin-btn mod-cta",
      text: "记录",
      attr: { type: "button" },
    });
    recordBtn.addEventListener("click", () => void this.record(viewName));
  }

  /** 右栏下方：按日期分组的流水卡片（倒序），点图标弹详情弹窗 */
  private renderTimeline(view: GpEntryView): void {
    if (!this.timelineEl) return;
    this.timelineEl.empty();

    const head = this.timelineEl.createDiv({ cls: "obplugin-gp-timeline-head" });
    head.createSpan({ cls: "obplugin-gp-form-title", text: "记录流水" });
    head.createSpan({ cls: "obplugin-gp-count", text: `${view.records.length} 条` });

    if (view.records.length === 0) {
      this.timelineEl.createDiv({
        cls: "obplugin-gp-empty",
        text: "还没有记录，填好上方字段点「记录」",
      });
      return;
    }

    const records = [...view.records].sort((a, b) => b.time.localeCompare(a.time));
    let currentDate = "";
    for (const record of records) {
      const date = recordDatePart(record.time);
      if (date !== currentDate) {
        currentDate = date;
        const heading = this.timelineEl.createDiv({ cls: "obplugin-gp-day" });
        heading.createSpan({ cls: "obplugin-gp-day-title", text: date });
        heading.createSpan({ cls: "obplugin-gp-count", text: this.weekdayLabel(date) });
      }
      const card = this.timelineEl.createDiv({ cls: "obplugin-gp-card" });
      this.renderCard(card, view, record);
    }
  }

  private renderCard(card: HTMLElement, view: GpEntryView, record: GpRecordView): void {
    const head = card.createDiv({ cls: "obplugin-gp-card-head" });
    const clock = recordClockPart(record.time);
    head.createSpan({
      cls: `obplugin-gp-card-time${clock ? "" : " is-legacy"}`,
      text: clock || "时间未记",
    });
    const summary: string[] = [];
    for (const field of this.dataSource.fields) {
      const value = record.fields[field.label]?.trim() ?? "";
      if (value) summary.push(`${field.label}：${value.replace(/\s+/g, " ")}`);
    }
    head.createSpan({
      cls: `obplugin-gp-card-summary${summary.length ? "" : " is-empty"}`,
      text: summary.length ? summary.join(" · ") : "（未填字段）",
    });
    createIconButton(head, {
      icon: "file-text",
      tooltip: "查看记录详情",
      cls: "obplugin-gp-card-open",
      preventDefault: true,
      onClick: () => this.openRecordModal(view, record),
    });
  }

  private openRecordModal(view: GpEntryView, record: GpRecordView): void {
    new GpRecordModal(this.app, {
      stockName: view.name,
      time: record.time,
      fields: this.dataSource.fields,
      values: { ...record.fields },
      onSave: async (values) => {
        if (this.busy) return false;
        this.busy = true;
        try {
          const nextDoc = updateReviewRecord(this.doc, {
            name: view.name,
            time: record.time,
            values,
            fields: this.dataSource.fields,
          });
          await writeTarget(this.app, this.targetPath, nextDoc);
          this.doc = nextDoc;
          this.refreshTimeline();
          new Notice("已保存修改", 1800);
          return true;
        } catch (error) {
          new Notice(`保存失败：${errorMessage(error)}`, 5000);
          return false;
        } finally {
          this.busy = false;
        }
      },
      onDelete: async () => {
        if (this.busy) return false;
        this.busy = true;
        try {
          const nextDoc = deleteReviewRecord(this.doc, view.name, record.time);
          await writeTarget(this.app, this.targetPath, nextDoc);
          this.doc = nextDoc;
          const label = recordClockPart(record.time) ? record.time : recordDatePart(record.time);
          this.refreshTimeline();
          new Notice(`已删除 ${label} 的记录`, 2000);
          return true;
        } catch (error) {
          new Notice(`删除失败：${errorMessage(error)}`, 5000);
          return false;
        } finally {
          this.busy = false;
        }
      },
    }).open();
  }

  private weekdayLabel(date: string): string {
    if (!isGpDate(date)) return "";
    const [year, month, day] = date.split("-").map(Number);
    return `周${"日一二三四五六"[new Date(year, month - 1, day).getDay()]}`;
  }

  private createDropdown(
    parent: HTMLElement,
    registry: Dropdown[],
    options: [string, string][],
  ): Dropdown {
    const dropdown = new Dropdown(parent);
    for (const [value, label] of options) dropdown.addOption(value, label);
    registry.push(dropdown);
    return dropdown;
  }

  private controlValue(control: FieldControl): string {
    return control instanceof Dropdown ? control.getValue() : control.value;
  }

  private collectValues(controls: Map<string, FieldControl>): Record<string, string> {
    const values: Record<string, string> = {};
    for (const [label, control] of controls) values[label] = this.controlValue(control);
    return values;
  }

  private resetComposerControls(): void {
    for (const control of this.composerControls.values()) {
      if (control instanceof Dropdown) control.setValue("");
      else control.value = "";
    }
  }

  private focusComposer(): void {
    const first = this.composerControls.values().next().value as FieldControl | undefined;
    if (!first) return;
    if (first instanceof Dropdown) first.buttonEl.focus({ preventScroll: true });
    else first.focus({ preventScroll: true });
  }

  /** 记录或删除单条后只刷新左栏计数与流水，保留上方未提交的草稿 */
  private refreshTimeline(): void {
    const view = this.currentView();
    if (!view) {
      this.render();
      return;
    }
    this.listEl.empty();
    this.renderList();
    this.renderTimeline(view);
  }

  private startNew(): void {
    const existingNames = listReviewEntries(this.doc, this.dataSource.fields).map(
      (item) => item.name,
    );
    new GpNewStockModal(this.app, {
      existingNames,
      initialStatus: "候选",
      onSubmit: (name, status) => this.createStock(name, status),
    }).open();
  }

  private async createStock(name: string, status: GpStatus): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const nextDoc = addReviewEntry(this.doc, name, status);
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.selected = name;
      this.status = status;
      this.render();
      this.focusComposer();
      new Notice(`已新增「${name}」`, 2000);
      return true;
    } catch (error) {
      new Notice(`新增失败：${errorMessage(error)}`, 5000);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private async record(viewName: string): Promise<void> {
    if (this.busy) return;
    const view = this.currentView();
    if (!view || view.name !== viewName) return;
    const values = this.collectValues(this.composerControls);
    if (!Object.values(values).some((value) => value.trim() !== "")) {
      new Notice("至少填一个字段再记录", 2500);
      return;
    }
    const time = resolveRecordTime(view.records, formatGpDateTime());
    this.busy = true;
    try {
      const nextDoc = addReviewRecord(this.doc, {
        status: view.status ?? this.status,
        name: view.name,
        time,
        values,
        fields: this.dataSource.fields,
      });
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.resetComposerControls();
      this.refreshTimeline();
      this.focusComposer();
      new Notice(`已记录 ${recordClockPart(time)}`, 1800);
    } catch (error) {
      new Notice(`记录失败：${errorMessage(error)}`, 5000);
    } finally {
      this.busy = false;
    }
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
      this.render();
    } finally {
      this.busy = false;
    }
  }

  private remove(): void {
    if (!this.selected || this.busy) return;
    const name = this.selected;
    confirmAction(this.app, {
      title: "删除股票条目",
      message: `确定从「${this.targetPath}」删除「${name}」的全部流水记录吗？`,
      cta: "删除",
      onConfirm: () => {
        const nextDoc = deleteReviewEntry(this.doc, name);
        void writeTarget(this.app, this.targetPath, nextDoc)
          .then(() => {
            this.doc = nextDoc;
            this.selected = null;
            this.render();
            new Notice(`已删除「${name}」`, 2000);
          })
          .catch((error) => new Notice(`删除失败：${errorMessage(error)}`, 5000));
      },
    });
  }
}
