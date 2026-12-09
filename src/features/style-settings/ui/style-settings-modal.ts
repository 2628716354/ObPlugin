/** 「样式设置」弹窗：承载自研面板，关闭时不销毁 store。 */
import { App, Modal } from "obsidian";
import type { StyleIssue, StyleSection } from "../core/types";
import type { StyleSettingsRuntime } from "../runtime";
import { StyleSettingsPanel } from "./panel";

export class StyleSettingsModal extends Modal {
  private panel: StyleSettingsPanel | null = null;
  private sections: StyleSection[] = [];
  private issues: StyleIssue[] = [];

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
    this.panel = new StyleSettingsPanel(this.contentEl, {
      app: this.app,
      store: this.runtime.store,
      getCSSVar: (id) => this.runtime.getCSSVar(id),
      importValues: (values) => this.runtime.importValues(values),
      openPaletteLab: () => this.runtime.openPaletteLab(),
      rerenderPanels: () => this.runtime.rerenderPanels(),
    });
    this.panel.setSettings(this.sections, this.issues);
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
    this.panel = null;
    this.contentEl.empty();
  }
}
