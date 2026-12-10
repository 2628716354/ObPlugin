/**
 * 通用拖拽排序列表（原生 DOM，不依赖 obsidian / Alpine）。
 *
 * 约定：
 * - 容器直接子元素里的可排序行带 `data-sort-key`（唯一 id）与 `.obplugin-sort-row`
 * - 行内拖拽手柄带 `.obplugin-sort-handle`，可读屏名称用 `.obplugin-sr-only`
 * - 手柄不要写 `aria-label`：Obsidian 会生成 tooltip，指针捕获后提示会钉在原地
 *
 * 拖动期间只改 transform（合成层），不插 DOM、不量坐标；松手才重排一次。
 * 也支持手柄聚焦后按 ↑ / ↓ 排序。
 *
 * 事件全部委托到**文档的捕获阶段**，不在手柄上逐个绑（2026-12-10 教训）：
 * 弹窗里的手柄能收到 pointerdown，却常常拿不到后续 pointermove / pointerup
 * （指针一旦移出手柄那一小块就断流），看起来就是「拖不动」。文档捕获阶段
 * 既不受行重建影响，也不怕别处的监听器半路截走事件。
 */
export const SORT_ROW_CLASS = "obplugin-sort-row";
export const SORT_HANDLE_CLASS = "obplugin-sort-handle";

export interface SortableListOptions {
  /** 默认 `.obplugin-sort-handle`；可以传逗号选择器让整行也能起拖 */
  handleSelector?: string;
  /** 命中的元素不启动拖拽（例如眼睛开关），即使它落在可拖拽行内 */
  ignoreSelector?: string;
  /** DOM 重排完成后回调，参数为新的 id 顺序 */
  onReorder?: (keys: string[]) => void;
}

interface DragState {
  row: HTMLElement;
  handle: HTMLElement;
  pointerId: number;
  startY: number;
  fromIndex: number;
  targetIndex: number;
  step: number;
}

/** 跨 popout 窗口不能用 instanceof：只看有没有 closest */
function closestOf(target: EventTarget | null, selector: string): HTMLElement | null {
  const node = target as { closest?: (selector: string) => HTMLElement | null } | null;
  if (!node || typeof node.closest !== "function") return null;
  return node.closest(selector);
}

export class SortableList {
  private drag: DragState | null = null;
  private readonly handleSelector: string;
  private readonly doc: Document;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: SortableListOptions = {},
  ) {
    this.handleSelector = options.handleSelector ?? `.${SORT_HANDLE_CLASS}`;
    this.doc = container.ownerDocument ?? document;
    // capture: true —— 事件先到文档，再冒泡去元素；被谁 stopPropagation 都不影响
    this.doc.addEventListener("pointerdown", this.onPointerDown, true);
    this.doc.addEventListener("pointermove", this.onPointerMove, true);
    this.doc.addEventListener("pointerup", this.onPointerUp, true);
    this.doc.addEventListener("pointercancel", this.onPointerUp, true);
    this.doc.addEventListener("keydown", this.onKeyDown, true);
  }

  destroy(): void {
    this.doc.removeEventListener("pointerdown", this.onPointerDown, true);
    this.doc.removeEventListener("pointermove", this.onPointerMove, true);
    this.doc.removeEventListener("pointerup", this.onPointerUp, true);
    this.doc.removeEventListener("pointercancel", this.onPointerUp, true);
    this.doc.removeEventListener("keydown", this.onKeyDown, true);
    this.drag = null;
    this.clearVisuals();
  }

  /** 当前 DOM 顺序 */
  getKeys(): string[] {
    return this.rows().map((row) => row.dataset.sortKey ?? "").filter(Boolean);
  }

  private rows(): HTMLElement[] {
    return Array.from(this.container.querySelectorAll<HTMLElement>("[data-sort-key]")).filter(
      (row) => row.parentElement === this.container,
    );
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // 列表被整块换掉（面板重排 / 弹窗关闭）后实例已无意义：文档级监听会把它留住，
    // 在这里自清理，别让每次重开设置都积一份监听
    if (!this.container.isConnected) {
      this.destroy();
      return;
    }
    if (event.button !== 0) return;
    const target = event.target;
    if (!this.container.contains(target as Node | null)) return;
    if (!closestOf(target, this.handleSelector)) return;
    const ignore = this.options.ignoreSelector;
    if (ignore && closestOf(target, ignore)) return;
    const row = closestOf(target, "[data-sort-key]");
    if (!row || row.parentElement !== this.container) return;
    const fromIndex = this.rows().indexOf(row);
    if (fromIndex < 0) return;

    // 上一次的 pointerup 丢了（拖出窗口 / 系统截走）时先把旧状态丢掉，别永久锁死
    if (this.drag) {
      if (this.drag.pointerId !== event.pointerId) return;
      this.drag = null;
      this.clearVisuals();
    }

    event.preventDefault();
    const gap = Number.parseFloat(getComputedStyle(this.container).rowGap) || 6;
    const handle = closestOf(target, this.handleSelector) ?? row;
    this.drag = {
      row,
      handle,
      pointerId: event.pointerId,
      startY: event.clientY,
      fromIndex,
      targetIndex: fromIndex,
      step: row.offsetHeight + gap,
    };
    // 触摸要靠指针捕获才能持续收 move；鼠标有文档级监听兜底，失败也无所谓
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // 合成事件 / 指针刚抬起时可能抛错，忽略即可
    }
    row.classList.add("is-dragging");
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rows = this.rows();
    const min = -drag.fromIndex * drag.step;
    const max = (rows.length - 1 - drag.fromIndex) * drag.step;
    const offset = Math.max(min, Math.min(max, event.clientY - drag.startY));
    drag.row.style.transform = `translateY(${offset}px)`;

    const target = drag.fromIndex + Math.round(offset / drag.step);
    if (target === drag.targetIndex) return;
    drag.targetIndex = target;
    this.applyShift(drag.fromIndex, target, drag.step);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    try {
      if (drag.handle.hasPointerCapture(event.pointerId)) {
        drag.handle.releasePointerCapture(event.pointerId);
      }
    } catch {
      // 捕获可能已被系统释放，照常完成排序
    }
    this.drag = null;
    this.clearVisuals();
    if (drag.fromIndex !== drag.targetIndex) this.reorder(drag.fromIndex, drag.targetIndex);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const target = event.target;
    if (!this.container.contains(target as Node | null)) return;
    const handle = closestOf(target, this.handleSelector);
    if (!handle) return;
    const row = handle.closest<HTMLElement>("[data-sort-key]");
    if (!row) return;
    const rows = this.rows();
    const from = rows.indexOf(row);
    const to = from + (event.key === "ArrowUp" ? -1 : 1);
    if (from < 0 || to < 0 || to >= rows.length) return;
    event.preventDefault();
    this.reorder(from, to);
  };

  /** 让被跨过的行用 transform 让位；不碰 DOM 顺序 */
  private applyShift(from: number, to: number, step: number): void {
    const rows = this.rows();
    for (let i = 0; i < rows.length; i += 1) {
      if (i === from) continue;
      const el = rows[i];
      let shift = 0;
      if (from < to && i > from && i <= to) shift = -step;
      else if (from > to && i >= to && i < from) shift = step;
      if (shift === 0) {
        el.classList.remove("is-shifted");
        el.style.transform = "";
      } else {
        el.classList.add("is-shifted");
        el.style.transform = `translateY(${shift}px)`;
      }
    }
  }

  private clearVisuals(): void {
    for (const row of this.rows()) {
      row.classList.remove("is-dragging", "is-shifted");
      row.style.transform = "";
    }
  }

  /** 松手时才真正重排一次 DOM；视觉位置已与最终顺序一致，无需补动画 */
  private reorder(from: number, to: number): void {
    const rows = this.rows();
    const [moved] = rows.splice(from, 1);
    if (!moved) return;
    rows.splice(to, 0, moved);
    for (const row of rows) this.container.appendChild(row);
    this.options.onReorder?.(this.getKeys());
  }
}
