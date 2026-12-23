/**
 * GP复盘二级界面：由命令触发，按数据源表格动态生成录入表单，
 * 把目标 Markdown 当作「候选 / 持有中 / 归档」的数据源，支持编辑与状态搬移。
 */
import { TFile, type App } from "obsidian";
import { errorMessage } from "../../core/errors";
import { ensureParentFolder } from "../../core/vault-fs";
import { Modal } from "../../core/ui/modal";
import { Notice } from "../../core/ui/notice";
import { confirmAction } from "../../core/ui/confirm-modal";
import { Dropdown } from "../../core/ui/dropdown";
import type { GpReviewModuleSettings } from "../../core/settings/config";
import {
  GP_STATUSES,
  deleteReviewEntry,
  ensureReviewTemplate,
  listReviewEntries,
  moveReviewEntry,
  parseGpDataSource,
  renderReviewDocument,
  upsertReviewEntry,
  type GpDataSource,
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
    if (targetFile instanceof TFile) {
      targetContent = await app.vault.cachedRead(targetFile);
    } else if (await app.vault.adapter.exists(targetPath)) {
      targetContent = await app.vault.adapter.read(targetPath);
    } else {
      await ensureParentFolder(app, targetPath);
      targetContent = renderReviewDocument(ensureReviewTemplate(""));
      await app.vault.create(targetPath, targetContent);
      new Notice(`已创建复盘文件：${targetPath}`, 3000);
    }

    const doc = ensureReviewTemplate(targetContent);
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
  private listEl!: HTMLElement;
  private formEl!: HTMLElement;
  private nameInput!: HTMLInputElement;
  private statusSelect!: Dropdown;
  private fieldControls = new Map<string, Dropdown | HTMLTextAreaElement>();
  private dropdowns: Dropdown[] = [];
  private busy = false;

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
    this.formEl = layout.createDiv({ cls: "obplugin-gp-form" });
    this.render();
  }

  onClose(): void {
    this.disposeDropdowns();
    this.contentEl.empty();
  }

  private disposeDropdowns(): void {
    for (const dropdown of this.dropdowns) dropdown.destroy();
    this.dropdowns = [];
    this.fieldControls.clear();
  }

  private render(): void {
    // 重绘前先销毁旧下拉：展开层的菜单挂在 body 上，不能随表单节点一起残留
    this.disposeDropdowns();
    this.listEl.empty();
    this.formEl.empty();
    this.renderList();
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
        const btn = group.createEl("button", {
          cls: `obplugin-gp-item${item.name === this.selected ? " is-selected" : ""}`,
          text: item.name,
          attr: { type: "button" },
        });
        btn.addEventListener("click", () => {
          this.selected = item.name;
          this.status = status;
          this.render();
        });
      }
    }
  }

  private renderForm(): void {
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    const view = this.selected ? views.find((item) => item.name === this.selected) : undefined;
    const status = view?.status ?? this.status;
    const values = view?.fields ?? {};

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

    const actions = this.formEl.createDiv({ cls: "obplugin-gp-actions" });
    const saveBtn = actions.createEl("button", {
      cls: "obplugin-btn mod-cta",
      text: "保存",
      attr: { type: "button" },
    });
    saveBtn.addEventListener("click", () => void this.save());
    if (view) {
      const deleteBtn = actions.createEl("button", {
        cls: "obplugin-btn mod-warning",
        text: "删除",
        attr: { type: "button" },
      });
      deleteBtn.addEventListener("click", () => this.remove());
    }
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
    this.render();
    this.nameInput.focus();
  }

  private async changeStatus(next: GpStatus): Promise<void> {
    if (this.busy) return;
    if (!this.selected || !GP_STATUSES.includes(next)) {
      this.status = next;
      return;
    }
    const views = listReviewEntries(this.doc, this.dataSource.fields);
    const current = views.find((item) => item.name === this.selected);
    if (!current || current.status === next) return;
    this.busy = true;
    try {
      const nextDoc = moveReviewEntry(this.doc, this.selected, next);
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.render();
      new Notice(`「${this.selected}」已移到「${next}」`, 2000);
    } catch (error) {
      new Notice(`状态切换失败：${errorMessage(error)}`, 5000);
      this.status = current.status ?? "候选";
      this.statusSelect.setValue(this.status);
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
      const nextDoc = upsertReviewEntry(this.doc, {
        status,
        name,
        values,
        fields: this.dataSource.fields,
        previousName: this.selected ?? undefined,
      });
      await writeTarget(this.app, this.targetPath, nextDoc);
      this.doc = nextDoc;
      this.selected = name;
      this.status = status;
      this.render();
      new Notice(`已保存「${name}」到「${status}」`, 2000);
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
      message: `确定从「${this.targetPath}」删除「${name}」的小节吗？`,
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
