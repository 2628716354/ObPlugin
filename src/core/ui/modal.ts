/**
 * 自研弹窗基础组件：替代 Obsidian 的 `Modal`。
 *
 * 为什么要自研：Obsidian 的 Modal DOM（`.modal-header` / `.modal-close-button` /
 * `.modal-container`）属于宿主内部结构，不同版本与主题会变；此前为了调整弹窗
 * 布局、隐藏关闭按钮、挂标题栏图标，已经在多处 `querySelector` 宿主结构。
 *
 * 这里提供与 `Modal` 近似的用法（`app` / `modalEl` / `titleEl` / `contentEl` /
 * `containerEl` / `onOpen` / `onClose` / `open` / `close`），但 DOM、遮罩、关闭、
 * 焦点陷阱与层级全部由插件自己控制；样式只使用 Obsidian 的 CSS 变量。
 */
import type { App } from "obsidian";
import { setIcon } from "obsidian";
import { focusedDocument } from "./active-document";
import { enhanceTooltips } from "./tooltip";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const stacks = new WeakMap<Document, Modal[]>();

function stackFor(doc: Document): Modal[] {
  let stack = stacks.get(doc);
  if (!stack) {
    stack = [];
    stacks.set(doc, stack);
  }
  return stack;
}

function activeDocumentFor(app?: App): Document {
  const doc = focusedDocument(app);
  if (doc) return doc;
  throw new Error("没有可用的 Document，无法创建弹窗");
}

/** 当前容器是不是该文档最上层的弹窗（上面叠着别的弹窗时不要抢 Enter / Esc）。 */
export function isTopmostModal(containerEl: HTMLElement): boolean {
  const stack = stacks.get(containerEl.ownerDocument);
  return !!stack && stack.length > 0 && stack[stack.length - 1].containerEl === containerEl;
}

export class Modal {
  readonly containerEl: HTMLElement;
  readonly backdropEl: HTMLElement;
  readonly modalEl: HTMLElement;
  readonly headerEl: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly contentEl: HTMLElement;
  readonly closeButton: HTMLButtonElement;

  private opened = false;
  private previousFocus: HTMLElement | null = null;
  /** 只有键盘打开（焦点原元素带 :focus-visible）才归还焦点，鼠标点击不要留下高亮 */
  private restoreFocus = false;
  private keydownHandler: ((event: KeyboardEvent) => void) | null = null;
  /** 是否允许 Esc / 点遮罩关闭；子类需要强制确认时可改为 false */
  protected closeOnEscape = true;
  protected closeOnBackdrop = true;
  /** 拖动标题栏移动弹窗的偏移（transform，不改布局与遮罩） */
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  private dragState: {
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    left: number;
    top: number;
    width: number;
    height: number;
  } | null = null;

  constructor(public readonly app: App) {
    const doc = activeDocumentFor(app);

    this.containerEl = doc.createElement("div");
    this.containerEl.className = "obplugin-modal-container";

    this.backdropEl = doc.createElement("div");
    this.backdropEl.className = "obplugin-modal-backdrop";

    this.modalEl = doc.createElement("div");
    // 保留 `modal` 类名作为宿主 / 主题兼容钩子（如 `.modal:not(.mod-settings) .setting-item`、
    // `.modal .checkbox-container`、`.modal button:hover`），布局与外观仍由 `.obplugin-modal` 控制
    this.modalEl.className = "modal obplugin-modal";
    this.modalEl.setAttribute("role", "dialog");
    this.modalEl.setAttribute("aria-modal", "true");
    this.modalEl.tabIndex = -1;

    this.headerEl = doc.createElement("div");
    this.headerEl.className = "obplugin-modal-header";

    this.titleEl = doc.createElement("div");
    this.titleEl.className = "obplugin-modal-title";

    this.closeButton = doc.createElement("button");
    this.closeButton.type = "button";
    this.closeButton.className = "obplugin-modal-close";
    this.closeButton.setAttribute("data-tip", "关闭");
    setIcon(this.closeButton, "x");
    this.closeButton.addEventListener("click", () => this.close());

    this.headerEl.append(this.titleEl, this.closeButton);
    // 标题栏可按住拖动整窗（按钮 / 输入框不触发）
    this.headerEl.addEventListener("pointerdown", this.onHeaderPointerDown);

    this.contentEl = doc.createElement("div");
    this.contentEl.className = "obplugin-modal-content";

    this.modalEl.append(this.headerEl, this.contentEl);
    this.containerEl.append(this.backdropEl, this.modalEl);

    this.backdropEl.addEventListener("pointerdown", (event) => {
      if (event.target === this.backdropEl && this.closeOnBackdrop) this.close();
    });
  }

  /** 子类可重写：弹窗 DOM 已挂到 body，开始渲染内容 */
  onOpen(): void | Promise<void> {}

  /** 子类可重写：弹窗即将关闭，清理自己的资源 */
  onClose(): void {}

  open(): void {
    if (this.opened) return;
    this.opened = true;
    const doc = this.containerEl.ownerDocument;
    this.previousFocus = (doc.activeElement as HTMLElement | null) ?? null;
    this.restoreFocus = !!this.previousFocus?.matches?.(":focus-visible");

    this.dragOffsetX = 0;
    this.dragOffsetY = 0;
    this.modalEl.style.transform = "";
    doc.body.appendChild(this.containerEl);
    const stack = stackFor(doc);
    stack.push(this);
    doc.body.classList.add("obplugin-modal-open");

    this.keydownHandler = (event: KeyboardEvent) => this.handleKeydown(event);
    doc.addEventListener("keydown", this.keydownHandler, true);

    this.containerEl.classList.add("is-open");
    void this.onOpen();
    enhanceTooltips(this.modalEl);

    // 默认把焦点放在弹窗容器上；子类在 onOpen 里主动聚焦输入框时会被保留
    if (!this.modalEl.contains(doc.activeElement)) {
      this.modalEl.focus({ preventScroll: true });
    }
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.stopHeaderDrag();
    const doc = this.containerEl.ownerDocument;
    if (this.keydownHandler) {
      doc.removeEventListener("keydown", this.keydownHandler, true);
      this.keydownHandler = null;
    }
    const stack = stackFor(doc);
    const index = stack.indexOf(this);
    if (index >= 0) stack.splice(index, 1);
    if (stack.length === 0) doc.body.classList.remove("obplugin-modal-open");

    this.onClose();
    this.containerEl.remove();
    if (this.restoreFocus && this.previousFocus?.isConnected) {
      this.previousFocus.focus({ preventScroll: true });
    }
    this.previousFocus = null;
    this.restoreFocus = false;
  }

  /** 多题弹窗等场景需要隐藏右上角关闭 ×（仍可 Esc / 点遮罩 / 底部按钮关闭） */
  protected setCloseButtonVisible(visible: boolean): void {
    this.closeButton.classList.toggle("is-hidden", !visible);
  }

  /** 把动作按钮插到标题栏右上角（关闭 × 之前） */
  protected addHeaderAction(button: HTMLElement): void {
    this.headerEl.insertBefore(button, this.closeButton);
  }

  private readonly onHeaderPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest?.(
        "button, a, input, textarea, select, [contenteditable='true'], .obplugin-modal-header-action, .obplugin-modal-close",
      )
    ) {
      return;
    }
    const doc = this.modalEl.ownerDocument;
    const rect = this.modalEl.getBoundingClientRect();
    this.dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: this.dragOffsetX,
      originY: this.dragOffsetY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    this.modalEl.classList.add("is-dragging");
    doc.addEventListener("pointermove", this.onHeaderPointerMove, true);
    doc.addEventListener("pointerup", this.onHeaderPointerUp, true);
    doc.addEventListener("pointercancel", this.onHeaderPointerUp, true);
    event.preventDefault();
  };

  private readonly onHeaderPointerMove = (event: PointerEvent): void => {
    const drag = this.dragState;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const view = this.modalEl.ownerDocument.defaultView;
    const viewWidth = view?.innerWidth ?? drag.width;
    const viewHeight = view?.innerHeight ?? drag.height;
    const maxLeft = Math.max(0, viewWidth - drag.width);
    const maxTop = Math.max(0, viewHeight - drag.height);
    const left = Math.min(Math.max(drag.left + (event.clientX - drag.startX), 0), maxLeft);
    const top = Math.min(Math.max(drag.top + (event.clientY - drag.startY), 0), maxTop);
    this.dragOffsetX = drag.originX + (left - drag.left);
    this.dragOffsetY = drag.originY + (top - drag.top);
    this.modalEl.style.transform = `translate(${this.dragOffsetX}px, ${this.dragOffsetY}px)`;
  };

  private readonly onHeaderPointerUp = (event: PointerEvent): void => {
    const drag = this.dragState;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.stopHeaderDrag();
  };

  private stopHeaderDrag(): void {
    if (!this.dragState) return;
    this.dragState = null;
    this.modalEl.classList.remove("is-dragging");
    const doc = this.modalEl.ownerDocument;
    doc.removeEventListener("pointermove", this.onHeaderPointerMove, true);
    doc.removeEventListener("pointerup", this.onHeaderPointerUp, true);
    doc.removeEventListener("pointercancel", this.onHeaderPointerUp, true);
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (!isTopmostModal(this.containerEl)) return;
    if (event.key === "Escape") {
      if (!this.closeOnEscape) return;
      // 弹窗里展开着自研下拉时，Esc 先收起下拉，不关闭弹窗
      if (this.modalEl.querySelector(".obplugin-select.is-open")) return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = Array.from(this.modalEl.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => !el.classList.contains("is-hidden") && el.tabIndex !== -1,
    );
    if (focusables.length === 0) {
      event.preventDefault();
      this.modalEl.focus({ preventScroll: true });
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = this.containerEl.ownerDocument.activeElement;
    if (event.shiftKey && (active === first || active === this.modalEl)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
