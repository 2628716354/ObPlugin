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
 */
export const SORT_ROW_CLASS = "obplugin-sort-row";
export const SORT_HANDLE_CLASS = "obplugin-sort-handle";

export interface SortableListOptions {
  /** 默认 `.obplugin-sort-handle` */
  handleSelector?: string;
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

export class SortableList {
  private drag: DragState | null = null;
  private readonly handleSelector: string;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: SortableListOptions = {},
  ) {
    this.handleSelector = options.handleSelector ?? `.${SORT_HANDLE_CLASS}`;
    container.addEventListener("pointerdown", this.onPointerDown);
    container.addEventListener("pointermove", this.onPointerMove);
    container.addEventListener("pointerup", this.onPointerUp);
    container.addEventListener("pointercancel", this.onPointerUp);
    container.addEventListener("keydown", this.onKeyDown);
  }

  destroy(): void {
    this.container.removeEventListener("pointerdown", this.onPointerDown);
    this.container.removeEventListener("pointermove", this.onPointerMove);
    this.container.removeEventListener("pointerup", this.onPointerUp);
    this.container.removeEventListener("pointercancel", this.onPointerUp);
    this.container.removeEventListener("keydown", this.onKeyDown);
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

  private findHandle(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    const handle = target.closest(this.handleSelector);
    if (!(handle instanceof HTMLElement) || !this.container.contains(handle)) return null;
    return handle;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.drag || event.button !== 0) return;
    const handle = this.findHandle(event.target);
    if (!handle) return;
    const row = handle.closest<HTMLElement>("[data-sort-key]");
    if (!row || row.parentElement !== this.container) return;

    event.preventDefault();
    const fromIndex = this.rows().indexOf(row);
    if (fromIndex < 0) return;
    const gap = Number.parseFloat(getComputedStyle(this.container).rowGap) || 6;
    this.drag = {
      row,
      handle,
      pointerId: event.pointerId,
      startY: event.clientY,
      fromIndex,
      targetIndex: fromIndex,
      step: row.offsetHeight + gap,
    };
    handle.setPointerCapture(event.pointerId);
    row.classList.add("is-dragging");
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const min = -drag.fromIndex * drag.step;
    const max = (this.rows().length - 1 - drag.fromIndex) * drag.step;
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
    if (drag.handle.hasPointerCapture(event.pointerId)) {
      drag.handle.releasePointerCapture(event.pointerId);
    }
    this.drag = null;
    this.clearVisuals();
    if (drag.fromIndex !== drag.targetIndex) this.reorder(drag.fromIndex, drag.targetIndex);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const handle = this.findHandle(event.target);
    if (!handle) return;
    const row = handle.closest<HTMLElement>("[data-sort-key]");
    if (!row) return;
    const from = this.rows().indexOf(row);
    const to = from + (event.key === "ArrowUp" ? -1 : 1);
    if (from < 0 || to < 0 || to >= this.rows().length) return;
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
