/**
 * 自研右上角轻提示（替代 Obsidian 的 `Notice`）。
 *
 * 行为保持与原来一致：`new Notice(message, duration)`，`duration` 为 0 表示常驻，
 * 支持 `setMessage()` / `hide()`（长任务进度提示依赖）。DOM 与样式由插件自己控制，
 * 只使用 Obsidian 的 CSS 变量。
 */

const containers = new WeakMap<Document, HTMLElement>();

function activeDocument(): Document | null {
  const scope = globalThis as { activeDocument?: Document; document?: Document };
  if (scope.activeDocument) return scope.activeDocument;
  if (scope.document) return scope.document;
  return null;
}

function ensureContainer(doc: Document): HTMLElement {
  const existing = containers.get(doc);
  if (existing && existing.isConnected) return existing;
  const container = doc.createElement("div");
  container.className = "obplugin-notice-container";
  doc.body.appendChild(container);
  containers.set(doc, container);
  return container;
}

export class Notice {
  readonly noticeEl: HTMLElement | null = null;
  private messageEl: HTMLElement | null = null;
  private timer: number | null = null;
  private duration: number;

  constructor(message: string, duration = 5000) {
    this.duration = duration;
    const doc = activeDocument();
    if (!doc || !doc.body) return;

    const container = ensureContainer(doc);
    const el = doc.createElement("div");
    el.className = "obplugin-notice";
    el.setAttribute("role", "status");
    const text = doc.createElement("div");
    text.className = "obplugin-notice-message";
    text.textContent = message;
    el.appendChild(text);
    el.addEventListener("click", () => this.hide());
    container.appendChild(el);

    this.noticeEl = el;
    this.messageEl = text;
    this.schedule();
  }

  setMessage(message: string): void {
    if (this.messageEl) this.messageEl.textContent = message;
  }

  hide(): void {
    if (this.timer !== null) {
      const win = this.noticeEl?.ownerDocument.defaultView;
      win?.clearTimeout(this.timer);
      this.timer = null;
    }
    const el = this.noticeEl;
    if (!el) return;
    const doc = el.ownerDocument;
    const container = el.parentElement;
    el.remove();
    if (container && container.childElementCount === 0 && containers.get(doc) === container) {
      container.remove();
      containers.delete(doc);
    }
  }

  private schedule(): void {
    if (this.duration <= 0 || !this.noticeEl) return;
    const win = this.noticeEl.ownerDocument.defaultView;
    if (!win) return;
    this.timer = win.setTimeout(() => this.hide(), this.duration);
  }
}
