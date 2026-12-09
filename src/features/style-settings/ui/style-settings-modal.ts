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
  /** 铺满时写过内联样式的记录，还原时逐条写回（内联 + important 压过任何主题规则） */
  private inlineBackup: Array<{
    el: HTMLElement;
    prop: string;
    value: string;
    priority: string;
  }> = [];
  /** 全屏被外部退出（ESC / F11）时同步回普通大小 */
  private fullscreenListener: (() => void) | null = null;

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
    // 全屏被 ESC / F11 / 系统手势退出时，把弹窗还原回普通大小，避免图标和实际状态对不上
    const doc = this.modalEl.ownerDocument;
    this.fullscreenListener = () => {
      if (doc.fullscreenElement) return;
      if (!this.modalEl.hasClass("is-maximized")) return;
      this.setMaximized(false);
    };
    doc.addEventListener("fullscreenchange", this.fullscreenListener);
  }

  /**
   * 标题栏的放大 / 还原按钮。
   *
   * 直接用 Obsidian 原生关闭按钮那一套类（`modal-header-button mod-raised clickable-icon`）：
   * 位置、内边距、图标尺寸、悬浮背景全部继承原生规则，天然和关闭按钮同一行同高。
   * 唯一需要改的是横向位置 —— CSS 里用 `translateX(-100% - 8px)` 按自身宽度往左让一格，
   * 不写死像素，主题把图标改大改小都不会错位。
   */
  private addSizeButton(): void {
    const button = this.modalEl.ownerDocument.createElement("div");
    button.className = "modal-header-button mod-raised clickable-icon obplugin-style-settings-size";
    button.setAttribute("role", "button");
    button.setAttribute("tabindex", "0");
    button.setAttribute("title", "最大化");
    setIcon(button, "maximize");
    // 插到最前面：和原生关闭按钮同级、同几何，DOM 顺序也保持“关闭在最右”
    this.modalEl.insertBefore(button, this.modalEl.firstElementChild);

    const toggle = (): void => this.setMaximized(!this.modalEl.hasClass("is-maximized"));
    button.addEventListener("click", toggle);
    button.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle();
    });
  }

  /**
   * 全屏 / 还原。
   *
   * 只有「铺满应用窗口」是不够的（Obsidian 窗口本身没最大化时，看起来还是没全屏），
   * 所以这里做两层：
   * ① 先把 `.modal` 写成 `position: fixed; inset: 0` 铺满应用窗口（主题规则压不掉，见 styles.css）；
   * ② 再调浏览器的 `requestFullscreen()` —— Electron 会把整个窗口切到全屏，弹窗因此吃满**整块屏幕**，
   *    连 Obsidian 自己的标题栏 / 侧栏都会被让出。全屏被拒时（版本或权限限制）静默降级，只剩 ①。
   */
  private setMaximized(on: boolean): void {
    if (on) {
      if (this.inlineBackup.length) return;
      const container = this.containerEl ?? this.modalEl.parentElement;
      const write = (el: HTMLElement | null, props: Record<string, string>): void => {
        if (!el) return;
        for (const [prop, value] of Object.entries(props)) {
          this.inlineBackup.push({
            el,
            prop,
            value: el.style.getPropertyValue(prop),
            priority: el.style.getPropertyPriority(prop),
          });
          el.style.setProperty(prop, value, "important");
        }
      };
      // 父容器：只切 class，由 CSS 清 padding（popout 里父节点是 body，一样命中）
      container?.addClass("obplugin-modal-fullscreen");
      // 弹窗本体：fixed + inset 0 直接贴着视口四边，
      // 不依赖父容器的 flex / padding，也不会被主题的 width / max-width 限制。
      write(this.modalEl, {
        position: "fixed",
        inset: "0",
        width: "auto",
        height: "auto",
        "max-width": "none",
        "max-height": "none",
        margin: "0",
        "border-radius": "0",
      });
      this.modalEl.addClass("is-maximized");
      this.enterFullscreen();
    } else {
      this.leaveFullscreen();
      for (const item of this.inlineBackup.reverse()) {
        if (item.value) item.el.style.setProperty(item.prop, item.value, item.priority);
        else item.el.style.removeProperty(item.prop);
      }
      this.inlineBackup = [];
      this.modalEl.removeClass("is-maximized");
      (this.containerEl ?? this.modalEl.parentElement)?.removeClass("obplugin-modal-fullscreen");
    }

    const button = this.modalEl.querySelector<HTMLElement>(".obplugin-style-settings-size");
    if (!button) return;
    button.setAttribute("title", on ? "还原大小" : "全屏");
    setIcon(button, on ? "minimize" : "maximize");
  }

  /** 让整个窗口进入全屏（弹窗占满整块屏幕）。失败就静默保留“铺满应用窗口”。 */
  private enterFullscreen(): void {
    const doc = this.modalEl.ownerDocument;
    if (doc.fullscreenElement) return;
    const el = this.modalEl as HTMLElement & { requestFullscreen?: () => Promise<void> };
    if (typeof el.requestFullscreen !== "function") return;
    try {
      const pending = el.requestFullscreen();
      if (pending && typeof pending.catch === "function") pending.catch(() => undefined);
    } catch {
      // 被拒绝（旧版本 / 权限限制）：已经铺满应用窗口，不再打扰用户
    }
  }

  private leaveFullscreen(): void {
    const doc = this.modalEl.ownerDocument;
    if (!doc.fullscreenElement) return;
    try {
      const pending = doc.exitFullscreen();
      if (pending && typeof pending.catch === "function") pending.catch(() => undefined);
    } catch {
      // 忽略：退出失败时后续 class / 内联还原仍会把弹窗恢复成普通大小
    }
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
    if (this.fullscreenListener) {
      this.modalEl.ownerDocument.removeEventListener("fullscreenchange", this.fullscreenListener);
      this.fullscreenListener = null;
    }
    // 关窗前先退出全屏，否则窗口会停在全屏状态、只剩桌面
    this.leaveFullscreen();
    this.panel?.dispose();
    this.preview?.destroy();
    this.panel = null;
    this.preview = null;
    // 关窗前若还处于铺满状态，把内联样式还原，避免污染下一个弹窗 / 下一个视图
    if (this.inlineBackup.length) this.setMaximized(false);
    this.contentEl.empty();
  }
}
