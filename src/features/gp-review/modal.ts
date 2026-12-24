/**
 * GP复盘二级界面：由命令触发，按数据源表格动态生成字段，
 * 把目标 Markdown 当作「候选 / 持有中 / 归档」的时间流水本。
 *
 * 每只股票是一个 `## 股票名称` 小节，记录按时间流水追加成 Markdown 表格
 * （`| 时间 | 字段… |`，时间为 `YYYY-MM-DD HH:mm`，按时间正序、最新在最下面，同一天可多条）：
 * - 左栏股票列表按状态分组，点选股票；条目可拖到其它分组直接搬移（整只含全部流水）；
 * - 左栏「＋」图标按钮弹 `GpNewStockModal` 对话框填名称 + 状态，建完自动选中并聚焦快速记录；
 * - 右栏只有「记一条」快速表单：填字段点记录（或 Ctrl/Cmd+Enter）自动打上当前时间追加；
 * - 左栏每个股票条目带流水图标（`history`），点图标弹 `GpTimelineModal` 按时间倒序看该股票全部流水，
 *   卡片上的图标直接在卡片内展开字段编辑保存 / 删除（不再嵌套明细弹窗）；
 * - 同一分钟连续记录由 `resolveRecordTime` 顺延 1 分钟，避免撞时间键；
 * - 状态为「归档」时状态下拉框左侧出现 `image` 图标，上传操作截图到 Obsidian 附件目录并嵌入该股票小节。
 */
import { TFile, normalizePath, type App } from "obsidian";
import { errorMessage } from "../../core/errors";
import { ensureParentFolder } from "../../core/vault-fs";
import { Modal } from "../../core/ui/modal";
import { Notice } from "../../core/ui/notice";
import { confirmAction } from "../../core/ui/confirm-modal";
import { Dropdown } from "../../core/ui/dropdown";
import { createIconButton } from "../../core/ui/icon-button";
import { attachTooltip } from "../../core/ui/tooltip";
import type { GpReviewModuleSettings } from "../../core/settings/config";
import { resolveAttachmentFolder } from "../zip-import/core";
import {
  GP_STATUSES,
  addReviewEntry,
  appendReviewEntryLines,
  appendReviewRecordRevision,
  addReviewRecord,
  deleteReviewEntry,
  deleteReviewRecord,
  ensureReviewTemplate,
  formatGpDate,
  formatGpDateTime,
  hasReviewEntryScreenshot,
  listReviewEntries,
  migrateLegacyReviewEntries,
  moveReviewEntry,
  normalizeGpScreenshotWidths,
  parseGpDataSource,
  recordClockPart,
  recordDatePart,
  renderReviewDocument,
  resolveGpFieldSpan,
  resolveRecordTime,
  sortReviewEntriesByOpenTime,
  syncGpRecordColumns,
  updateReviewRecord,
  withGpImageWidth,
  type GpDataSource,
  type GpEntryView,
  type GpReviewDocument,
  type GpStatus,
} from "./core";
import { GpNewStockModal } from "./new-stock-modal";
import { GpScreenshotModal, imageExtension } from "./screenshot-modal";
import { GpTimelineModal } from "./timeline-modal";

/** 读 Obsidian 的「附件默认存放路径」，与压缩包导入保持同一套规则 */
async function readGpAttachmentFolder(app: App): Promise<string> {
  const vault = app.vault as unknown as { getConfig?: (key: string) => unknown };
  let raw: unknown;
  if (typeof vault.getConfig === "function") {
    try {
      raw = vault.getConfig("attachmentFolderPath");
    } catch {
      raw = undefined;
    }
  }
  if (typeof raw !== "string" || !raw.trim()) {
    try {
      const parsed = JSON.parse(await app.vault.adapter.read(".obsidian/app.json")) as Record<
        string,
        unknown
      >;
      if (typeof parsed.attachmentFolderPath === "string") raw = parsed.attachmentFolderPath;
    } catch {
      /* 读不到就按 Vault 根目录处理 */
    }
  }
  return resolveAttachmentFolder(typeof raw === "string" ? raw : "");
}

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
    // 数据源改了「左列」展示别名时，按 ID 原地改列名，避免新旧别名各留一列
    doc = syncGpRecordColumns(doc, dataSource.fields);
    // 旧版已插入的复盘截图补 |500 宽度限制
    doc = normalizeGpScreenshotWidths(doc);
    // 各状态下按建仓时间升序排列，不再按切换先后追加到末尾
    doc = sortReviewEntriesByOpenTime(doc, dataSource.fields);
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
    createIconButton(head, {
      icon: "plus",
      tooltip: "新增股票",
      onClick: () => this.startNew(),
    });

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
        if (item.openedTime) {
          const opened = btn.createSpan({
            cls: "obplugin-gp-item-opened",
            text: `建仓 ${item.openedTime.slice(5, 10)}`,
          });
          attachTooltip(opened, `建仓时间：${item.openedTime}`);
        }
        if (item.records.length > 0) {
          btn.createSpan({
            cls: "obplugin-gp-item-count",
            text: `${item.records.length} 条`,
          });
        }
        createIconButton(btn, {
          icon: "history",
          tooltip: item.records.length
            ? `查看流水记录（${item.records.length} 条）`
            : "查看流水记录（暂无）",
          cls: "obplugin-gp-item-open",
          preventDefault: true,
          stopPropagation: true,
          onClick: () => this.openTimelineModal(item.name),
        });
        const selectItem = (): void => {
          this.selected = item.name;
          this.status = status;
          this.render();
        };
        btn.addEventListener("click", selectItem);
        btn.addEventListener("keydown", (event) => {
          if (event.target !== btn) return;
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
      text: "从左侧选一只股票开始记录；点左栏「＋」图标会弹出对话框填写股票名称和状态。",
    });
  }

  private renderStock(view: GpEntryView): void {
    const head = this.mainEl.createDiv({ cls: "obplugin-gp-main-head" });
    const titleWrap = head.createDiv({ cls: "obplugin-gp-stock" });
    titleWrap.createSpan({ cls: "obplugin-gp-stock-name", text: view.name });
    const badgeStatus = view.status ?? "候选";

    const tools = titleWrap.createDiv({ cls: "obplugin-gp-stock-tools" });
    if (badgeStatus === "归档") {
      const hasScreenshot = hasReviewEntryScreenshot(this.doc, view.name);
      createIconButton(tools, {
        icon: "image",
        tooltip: hasScreenshot ? "已上传复盘截图" : "上传操作截图（归档复盘用，仅一张）",
        disabled: hasScreenshot,
        onClick: () => {
          new GpScreenshotModal(this.app, {
            stockName: view.name,
            onPick: (files) => void this.uploadScreenshots(view.name, files),
          }).open();
        },
      });
    }
    const statusSelect = this.createDropdown(
      tools,
      this.dropdowns,
      GP_STATUSES.map((item) => [item, item]),
    );
    statusSelect.setValue(badgeStatus);
    statusSelect.onChange((value) => {
      void this.changeStatus(value as GpStatus);
    });
    createIconButton(tools, {
      icon: "trash-2",
      tooltip: "删除股票",
      danger: true,
      onClick: () => this.remove(),
    });
    titleWrap.createSpan({
      cls: `obplugin-gp-badge is-${Math.max(0, GP_STATUSES.indexOf(badgeStatus))}`,
      text: badgeStatus,
    });

    this.renderComposer(view.name);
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

    const useWidths = this.dataSource.fields.some((field) => field.width !== undefined);
    const grid = composer.createDiv({
      cls: `obplugin-gp-composer-grid${useWidths ? " has-widths" : ""}`,
    });
    for (const field of this.dataSource.fields) {
      const row = grid.createDiv({
        cls: `obplugin-gp-field${field.type === "enum" ? "" : " is-wide"}`,
      });
      if (useWidths) row.style.gridColumn = `span ${resolveGpFieldSpan(field)}`;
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
      cls: "obplugin-btn mod-cta obplugin-gp-record-btn",
      text: "记录",
      attr: { type: "button" },
    });
    recordBtn.addEventListener("click", () => void this.record(viewName));
  }

  private openTimelineModal(name: string): void {
    new GpTimelineModal(this.app, {
      stockName: name,
      fields: this.dataSource.fields,
      getEntry: () =>
        listReviewEntries(this.doc, this.dataSource.fields).find((item) => item.name === name),
      onSaveRecord: (time, values) => this.saveRecord(name, time, values),
      onAppendRecord: (time, values) => this.appendRecord(name, time, values),
      onDeleteRecord: (time) => this.deleteRecord(name, time),
    }).open();
  }

  private async saveRecord(
    name: string,
    time: string,
    values: Record<string, string>,
  ): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const nextDoc = updateReviewRecord(this.doc, {
        name,
        time,
        values,
        fields: this.dataSource.fields,
      });
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.refreshList();
      new Notice("已保存修改", 1800);
      return true;
    } catch (error) {
      new Notice(`保存失败：${errorMessage(error)}`, 5000);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private async appendRecord(
    name: string,
    time: string,
    values: Record<string, string>,
  ): Promise<boolean> {
    if (this.busy) return false;
    if (!Object.values(values).some((value) => value.trim() !== "")) {
      new Notice("至少填一个字段再追加", 2500);
      return false;
    }
    this.busy = true;
    try {
      const nextDoc = appendReviewRecordRevision(this.doc, {
        name,
        time,
        values,
        fields: this.dataSource.fields,
      });
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.refreshList();
      new Notice("已追加修订行（原记录保留）", 1800);
      return true;
    } catch (error) {
      new Notice(`追加失败：${errorMessage(error)}`, 5000);
      return false;
    } finally {
      this.busy = false;
    }
  }

  private async deleteRecord(name: string, time: string): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const nextDoc = deleteReviewRecord(this.doc, name, time);
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      const label = recordClockPart(time) ? time : recordDatePart(time);
      this.refreshList();
      new Notice(`已删除 ${label} 的记录`, 2000);
      return true;
    } catch (error) {
      new Notice(`删除失败：${errorMessage(error)}`, 5000);
      return false;
    } finally {
      this.busy = false;
    }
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

  /** 记录 / 修改 / 删除后只刷新左栏计数，保留右栏上方未提交的草稿 */
  private refreshList(): void {
    this.listEl.empty();
    this.renderList();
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
      this.refreshList();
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
      const nextDoc = sortReviewEntriesByOpenTime(
        moveReviewEntry(this.doc, name, next),
        this.dataSource.fields,
      );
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

  /** 归档股票上传唯一一张复盘截图：写入附件目录，带 |500 宽度嵌入目标复盘文件对应小节 */
  private async uploadScreenshots(name: string, files: readonly File[]): Promise<void> {
    if (this.busy || files.length === 0) return;
    if (hasReviewEntryScreenshot(this.doc, name)) {
      new Notice("该股票已有复盘截图，无需重复上传", 2500);
      return;
    }
    const file = files.find((item) => imageExtension(item) !== null);
    if (!file) {
      new Notice("请选择图片文件", 2500);
      return;
    }
    this.busy = true;
    try {
      const ext = imageExtension(file);
      if (!ext) return;
      const folder = await readGpAttachmentFolder(this.app);
      const stamp = formatGpDateTime().replace(/[-: ]/g, "");
      const base = `${folder ? `${folder}/` : ""}GP截图-${stamp}`;
      let path = `${base}.${ext}`;
      let seq = 1;
      while (await this.app.vault.adapter.exists(path)) path = `${base}-${seq++}.${ext}`;
      await ensureParentFolder(this.app, path);
      const created = await this.app.vault.createBinary(
        normalizePath(path),
        await file.arrayBuffer(),
      );
      const link = this.app.fileManager.generateMarkdownLink(created, this.targetPath);
      const embed = withGpImageWidth(link.startsWith("!") ? link : `!${link}`);
      const nextDoc = appendReviewEntryLines(this.doc, name, [embed]);
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.render();
      new Notice("已上传复盘截图", 2500);
    } catch (error) {
      new Notice(`上传操作截图失败：${errorMessage(error)}`, 5000);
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
