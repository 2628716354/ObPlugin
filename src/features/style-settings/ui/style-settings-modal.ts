/** 「样式设置」弹窗：左侧配置项 + 右侧实时预览，关闭时不销毁 store。 */
import { App, Modal, setIcon } from "obsidian";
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
  /** 铺满时被改过 padding 的模态框父容器，关闭时负责还原 */
  private fullscreenHost: HTMLElement | null = null;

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

    const layout = this.contentEl.createDiv({ cls: "obplugin-style-settings-layout" });
    const controls = layout.createDiv({ cls: "obplugin-style-settings-controls" });
    const stage = layout.createDiv({ cls: "obplugin-style-settings-stage" });

    // 预览先建、面板后建：面板渲染最重，放最后一步，出问题也只影响左侧。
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
    try {
      this.panel.setSettings(this.sections, this.issues);
    } catch (error) {
      // 渲染出错也要留下可排查的痕迹，而不是一个永远空白的面板
      console.error("[obplugin] 样式设置面板渲染失败", error);
      controls.createDiv({
        cls: "style-settings-error",
        text: `面板渲染失败：${error instanceof Error ? error.message : String(error)}`,
      });
    }
    this.updatePreview();
    this.addSizeButton();
  }

  /**
   * 标题栏的放大 / 还原按钮。
   *
   * 用 Obsidian 自己的 `.modal-header-button` 类，几何位置（top / 内边距 / z-index）
   * 和原生关闭按钮同一套规则，再由 CSS 把它挪到关闭按钮左侧一格。
   */
  private addSizeButton(): void {
    const button = this.modalEl.ownerDocument.createElement("div");
    button.className = "clickable-icon modal-header-button obplugin-style-settings-size";
    button.setAttribute("role", "button");
    button.setAttribute("tabindex", "0");
    button.setAttribute("title", "最大化");
    setIcon(button, "maximize");
    this.modalEl.appendChild(button);

    const toggle = (): void => this.setMaximized(!this.fullscreenHost);
    button.addEventListener("click", toggle);
    button.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle();
    });
  }

  /** 铺满 = 100% 视口，并把父容器 padding 归零，否则四周会留一条缝。 */
  private setMaximized(on: boolean): void {
    const host = this.modalEl.parentElement;
    this.fullscreenHost = on ? host : null;
    this.modalEl.toggleClass("is-maximized", on);
    host?.toggleClass("obplugin-modal-fullscreen", on);
    const button = this.modalEl.querySelector<HTMLElement>(".obplugin-style-settings-size");
    if (!button) return;
    button.setAttribute("title", on ? "还原大小" : "最大化");
    setIcon(button, on ? "minimize" : "maximize");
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
    // 预览用真实 CSS 变量，值变了浏览器自动重绘；这里只更新预览标题。
    this.preview?.update(this.sections);
  }

  onClose(): void {
    this.runtime.unregisterPanel(this);
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.panel?.dispose();
    this.preview?.destroy();
    this.panel = null;
    this.preview = null;
    this.fullscreenHost?.removeClass("obplugin-modal-fullscreen");
    this.fullscreenHost = null;
    this.contentEl.empty();
  }
}
