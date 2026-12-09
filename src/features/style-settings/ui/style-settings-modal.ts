/** 「样式设置」弹窗：左侧配置项 + 右侧实时预览，关闭时不销毁 store。 */
import { App, Modal } from "obsidian";
import type { StyleIssue, StyleSection } from "../core/types";
import type { StyleSettingsRuntime } from "../runtime";
import { StyleSettingsPanel } from "./panel";
import { StyleSettingsPreview } from "./preview";

export class StyleSettingsModal extends Modal {
  private panel: StyleSettingsPanel | null = null;
  private preview: StyleSettingsPreview | null = null;
  private sections: StyleSection[] = [];
  private issues: StyleIssue[] = [];
  private unsubscribe: (() => void) | null = null;

  constructor(
    app: App,
    private readonly runtime: StyleSettingsRuntime,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-style-settings-modal");
    this.titleEl.setText("样式设置");
    this.runtime.registerPanel(this);

    const layout = this.contentEl.createDiv({ cls: "obplugin-style-settings-layout" });
    const controls = layout.createDiv({ cls: "obplugin-style-settings-controls" });
    const stage = layout.createDiv({ cls: "obplugin-style-settings-stage" });

    this.preview = new StyleSettingsPreview(stage);
    this.panel = new StyleSettingsPanel(controls, {
      app: this.app,
      store: this.runtime.store,
      getCSSVar: (id) => this.runtime.getCSSVar(id),
      importValues: (values) => this.runtime.importValues(values),
      rerenderPanels: () => this.runtime.rerenderPanels(),
    });

    // 任何设置值变化都刷新右侧预览，不需要等整窗重渲染。
    this.unsubscribe = this.runtime.store.subscribe(() => this.updatePreview());
    this.panel.setSettings(this.sections, this.issues);
    this.updatePreview();
  }

  setSettings(sections: StyleSection[], issues: StyleIssue[]): void {
    this.sections = sections;
    this.issues = issues;
    this.panel?.setSettings(sections, issues);
    this.updatePreview();
  }

  rerender(): void {
    this.panel?.rerender();
    this.updatePreview();
  }

  private updatePreview(): void {
    this.preview?.update(
      this.sections,
      this.runtime.store.values,
      (id) => this.runtime.getCSSVar(id).current,
    );
  }

  onClose(): void {
    this.runtime.unregisterPanel(this);
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.panel = null;
    this.preview = null;
    this.contentEl.empty();
  }
}
