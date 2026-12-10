/** 侧边栏样式设置视图（自研实现）。 */
import { ItemView, WorkspaceLeaf } from "obsidian";
import type { StyleSettingsRuntime } from "../runtime";
import type { StyleIssue, StyleSection } from "../core/types";
import { StyleSettingsPanel } from "./panel";
import { closeColorPickers } from "./color-picker";
import { StyleSettingsPreviewModal } from "./preview-modal";
import { hideTooltip } from "../../../core/ui/tooltip";

export const viewType = "obplugin-style-settings";

export class StyleSettingsView extends ItemView {
  private panel: StyleSettingsPanel | null = null;
  private sections: StyleSection[] = [];
  private issues: StyleIssue[] = [];
  private previewModal: StyleSettingsPreviewModal | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly runtime: StyleSettingsRuntime,
  ) {
    super(leaf);
  }

  onload(): void {
    this.panel = new StyleSettingsPanel(this.contentEl, {
      app: this.app,
      store: this.runtime.store,
      getCSSVar: (id) => this.runtime.getCSSVar(id),
      importValues: (values) => this.runtime.importValues(values),
      rerenderPanels: () => this.runtime.rerenderPanels(),
      openPreview: (sections) => {
        // 侧边栏里反复点预览不要叠出多个 Markdown 渲染实例（滚动会互相抢）
        if (this.previewModal?.containerEl?.isConnected) return;
        this.previewModal = new StyleSettingsPreviewModal(this.app, sections);
        this.previewModal.open();
      },
      getSchemes: () => this.runtime.schemes,
      reloadSchemes: () => this.runtime.reloadSchemes(),
      saveScheme: (name) => this.runtime.saveScheme(name),
      createScheme: (name, values) => this.runtime.createScheme(name, values),
      updateScheme: (id, name, values) => this.runtime.updateScheme(id, name, values),
      deleteScheme: (id) => this.runtime.deleteScheme(id),
      applyScheme: (id) => this.runtime.applyScheme(id),
      getGridColumns: () => this.runtime.getGridColumns(),
      setGridColumns: (columns) => this.runtime.setGridColumns(columns),
    });
    this.panel.setSettings(this.sections, this.issues);
  }

  onunload(): void {
    this.previewModal?.close();
    this.previewModal = null;
    this.panel?.dispose();
    this.panel = null;
    closeColorPickers(this.contentEl.ownerDocument);
    hideTooltip(this.contentEl.ownerDocument);
  }

  setSettings(sections: StyleSection[], issues: StyleIssue[]): void {
    this.sections = sections;
    this.issues = issues;
    this.panel?.setSettings(sections, issues);
  }

  rerender(): void {
    this.panel?.rerender();
  }

  getViewType(): string {
    return viewType;
  }

  getIcon(): string {
    return "gear";
  }

  getDisplayText(): string {
    return "Style Settings";
  }
}
