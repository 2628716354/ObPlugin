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
 * 监听器直接绑在每个手柄上（不用容器事件委托）：弹窗里的 pointer 事件未必稳定
 * 冒泡到列表容器，直接绑定最可靠；用 MutationObserver 自动接管 x-for / 重建的行。
 */
export const SORT_ROW_CLASS = "obplugin-sort-row";
export const SORT_HANDLE_CLASS = "obplugin-sort-handle";

export interface SortableListOptions {
  /** 默认 `.obplugin-sort-handle` */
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

export class SortableList {
  private drag: DragState | null = null;
  private readonly handleSelector: string;
  private readonly boundHandles = new WeakSet<HTMLElement>();
  private readonly observer: MutationObserver | null;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: SortableListOptions = {},
  ) {
    this.handleSelector = options.handleSelector ?? `.${SORT_HANDLE_CLASS}`;
    this.bindHandles();
    this.observer = new MutationObserver(() => this.bindHandles());
    this.observer.observe(container, { childList: true, subtree: true });
  }

  destroy(): void {
    this.observer?.disconnect();
    this.drag = null;
    this.clearVisuals();
  }

  /** 当前 DOM 顺序 */
  getKeys(): string[] {
    return this.rows().map((row) => row.dataset.sortKey ?? "").filter(Boolean);
  }

  /**
   * 行是同步重建时立刻补绑手柄（MutationObserver 要等微任务，用户可能抢在回调前拖）。
   * 弹窗初始化顺序应当是「先建行，再 new SortableList」；「恢复默认」等重建后调本方法。
   */
  refresh(): void {
    this.bindHandles();
  }

  private rows(): HTMLElement[] {
    return Array.from(this.container.querySelectorAll<HTMLElement>("[data-sort-key]")).filter(
      (row) => row.parentElement === this.container,
    );
  }

  /** 给新增的手柄补绑事件；WeakSet 保证重复调用不会重复绑定 */
  private bindHandles(): void {
    const handles = Array.from(this.container.querySelectorAll<HTMLElement>(this.handleSelector));
    for (const handle of handles) {
      if (this.boundHandles.has(handle)) continue;
      this.boundHandles.add(handle);
      handle.addEventListener("pointerdown", this.onPointerDown);
      handle.addEventListener("pointermove", this.onPointerMove);
      handle.addEventListener("pointerup", this.onPointerUp);
      handle.addEventListener("pointercancel", this.onPointerUp);
      handle.addEventListener("lostpointercapture", this.onLostPointerCapture);
      handle.addEventListener("keydown", this.onKeyDown);
    }
  }

  private findHandle(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    const handle = target.closest(this.handleSelector);
    if (!(handle instanceof HTMLElement) || !this.container.contains(handle)) return null;
    return handle;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.drag || event.button !== 0) return;
    const ignore = this.options.ignoreSelector;
    if (ignore && event.target instanceof Element && event.target.closest(ignore)) return;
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
    // 合成事件 / 指针刚抬起时 setPointerCapture 可能抛错；不能让一次失败把 drag 卡死
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // 没有捕获也能靠手柄自身监听继续拖，忽略即可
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

  /** 捕获意外丢失（拖出窗口等）时复位，避免之后所有拖拽都被 this.drag 挡住 */
  private readonly onLostPointerCapture = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.drag = null;
    this.clearVisuals();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const handle = this.findHandle(event.target);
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
