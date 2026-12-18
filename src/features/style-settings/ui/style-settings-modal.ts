/** 「样式设置」弹窗：只放配置项；预览拆成独立弹窗，由工具栏的「预览」按钮打开。 */
import { App } from "obsidian";
import type { StyleIssue, StyleSection } from "../core/types";
import type { StyleSettingsRuntime } from "../runtime";
import { StyleSettingsPanel } from "./panel";
import { closeColorPickers } from "./color-picker";
import { StyleSettingsPreviewModal } from "./preview-modal";
import { hideTooltip } from "../../../core/ui/tooltip";
import { errorMessage } from "../../../core/errors";

import { Modal } from "../../../core/ui/modal";
export class StyleSettingsModal extends Modal {
  private panel: StyleSettingsPanel | null = null;
  private sections: StyleSection[] = [];
  private issues: StyleIssue[] = [];
  /** 预览弹窗挂在主弹窗下面：主弹窗关闭时一起关掉，避免留下孤儿窗口 */
  private previewModal: StyleSettingsPreviewModal | null = null;

  constructor(
    app: App,
    private readonly runtime: StyleSettingsRuntime,
  ) {
    super(app);
  }

  onOpen(): void {
    if (this.panel) return; // 防御：同一实例被重复 onOpen 时不要再建一套
    this.modalEl.addClass("obplugin-style-settings-modal");
    this.titleEl.setText("样式设置");
    this.runtime.registerPanel(this);

    const controls = this.contentEl.createDiv({ cls: "obplugin-style-settings-controls" });
    this.panel = new StyleSettingsPanel(controls, {
      app: this.app,
      store: this.runtime.store,
      getCSSVar: (id) => this.runtime.getCSSVar(id),
      importValues: (values) => this.runtime.importValues(values),
      rerenderPanels: () => this.runtime.rerenderPanels(),
      openPreview: (sections) => this.openPreview(sections),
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

    try {
      this.panel.setSettings(this.sections, this.issues);
    } catch (error) {
      // 渲染出错也要留下可排查的痕迹，而不是一个永远空白的面板
      console.error("[obplugin] 样式设置面板渲染失败", error);
      controls.createDiv({
        cls: "style-settings-error",
        text: `面板渲染失败：${errorMessage(error)}`,
      });
    }
  }

  /** 打开「实时预览」弹窗；已经开着就不重开（避免闪一下）。 */
  private openPreview(sections: StyleSection[]): void {
    const existing = this.previewModal;
    if (existing?.containerEl?.isConnected) return;
    this.previewModal = new StyleSettingsPreviewModal(this.app, sections);
    this.previewModal.open();
  }

  setSettings(sections: StyleSection[], issues: StyleIssue[]): void {
    this.sections = sections;
    this.issues = issues;
    this.panel?.setSettings(sections, issues);
  }

  rerender(): void {
    this.panel?.rerender();
  }

  onClose(): void {
    this.runtime.unregisterPanel(this);
    this.previewModal?.close();
    this.previewModal = null;
    this.panel?.dispose();
    this.panel = null;
    // 取色面板与悬浮提示都挂在文档 body 上（脱离弹窗层叠上下文），不会随弹窗
    // DOM 一起消失，这里统一清理，免得下次打开飘出几个幽灵面板 / 残留提示。
    closeColorPickers(this.modalEl.ownerDocument);
    hideTooltip(this.modalEl.ownerDocument);
    this.contentEl.empty();
  }
}
