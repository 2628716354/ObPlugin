/**
 * 自研日期选择组件（替代原生 `<input type="date">`）。
 *
 * 原生日期输入框弹出的是 Chromium / 系统日历：样式不跟 Obsidian 主题，打开 / 关闭时
 * 容易白闪，选择日期后还只能靠 change 事件被动同步。这里改成「按钮 + 挂在 body 上的
 * 日历面板」：面板样式全用 Obsidian 主题变量，构建后同步测量定位（先 hidden 再 visible），
 * 不带动画 / 过渡，避免闪烁；支持上/下月、上/下年、今天、可选清除、点外部与 Esc 收起。
 */
const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

export interface DatePickerOptions {
  /** 是否显示底部「清除」按钮，默认 false */
  clearable?: boolean;
  /** 空值时的占位文案 */
  placeholder?: string;
}

export interface CalendarDay {
  /** YYYY-MM-DD */
  date: string;
  day: number;
  inMonth: boolean;
}

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

export function formatIsoDate(year: number, monthIndex: number, day: number): string {
  const date = new Date(year, monthIndex, day);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseIsoDate(value: string): { year: number; month: number; day: number } | null {
  if (!isIsoDate(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  return { year, month: month - 1, day };
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

/** 生成某月日历格（周一为第一列，前后补齐整周） */
export function buildMonthDays(year: number, monthIndex: number): CalendarDay[] {
  const offset = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
  const total = offset + daysInMonth(year, monthIndex);
  const cellCount = Math.ceil(total / 7) * 7;
  const days: CalendarDay[] = [];
  for (let index = 0; index < cellCount; index += 1) {
    const date = new Date(year, monthIndex, index - offset + 1);
    days.push({
      date: formatIsoDate(date.getFullYear(), date.getMonth(), date.getDate()),
      day: date.getDate(),
      inMonth: date.getMonth() === monthIndex,
    });
  }
  return days;
}

function todayIsoDate(): string {
  const now = new Date();
  return formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
}

export class DatePicker {
  readonly containerEl: HTMLElement;
  readonly buttonEl: HTMLButtonElement;

  private readonly doc: Document;
  private readonly labelEl: HTMLSpanElement;
  private readonly clearable: boolean;
  private readonly placeholder: string;
  private value = "";
  private viewYear = new Date().getFullYear();
  private viewMonth = new Date().getMonth();
  private open = false;
  private disabled = false;
  private changeCallback: ((value: string) => void) | null = null;
  private panelEl: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private gridEl: HTMLElement | null = null;

  constructor(containerEl: HTMLElement, options: DatePickerOptions = {}) {
    const doc = containerEl.ownerDocument;
    this.doc = doc;
    this.clearable = options.clearable ?? false;
    this.placeholder = options.placeholder ?? "选择日期";

    this.containerEl = doc.createElement("div");
    this.containerEl.className = "obplugin-datepicker";

    this.buttonEl = doc.createElement("button");
    this.buttonEl.type = "button";
    this.buttonEl.className = "obplugin-datepicker-btn";
    this.buttonEl.setAttribute("aria-haspopup", "dialog");
    this.buttonEl.setAttribute("aria-expanded", "false");

    const icon = doc.createElement("span");
    icon.className = "obplugin-datepicker-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="3" y="4.5" width="18" height="16" rx="2"></rect>' +
      '<path d="M8 2.5v4M16 2.5v4M3 9.5h18"></path></svg>';

    this.labelEl = doc.createElement("span");
    this.labelEl.className = "obplugin-datepicker-label";
    this.buttonEl.append(icon, this.labelEl);
    this.containerEl.appendChild(this.buttonEl);
    containerEl.appendChild(this.containerEl);
    this.refreshLabel();

    this.buttonEl.addEventListener("click", () => {
      if (this.disabled) return;
      if (this.open) this.closePanel();
      else this.openPanel();
    });
    this.buttonEl.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.open) {
        event.preventDefault();
        event.stopPropagation();
        this.closePanel(true);
      } else if (event.key === "ArrowDown" && !this.open) {
        event.preventDefault();
        this.openPanel();
      }
    });
  }

  setValue(value: string): this {
    this.value = isIsoDate(value) ? value : "";
    this.refreshLabel();
    if (this.open) {
      this.syncViewToValue();
      this.renderGrid();
    }
    return this;
  }

  getValue(): string {
    return this.value;
  }

  onChange(callback: (value: string) => void): this {
    this.changeCallback = callback;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.buttonEl.disabled = disabled;
    this.containerEl.classList.toggle("is-disabled", disabled);
    if (disabled) this.closePanel();
    return this;
  }

  focus(): void {
    this.buttonEl.focus({ preventScroll: true });
  }

  destroy(): void {
    this.closePanel();
    this.containerEl.remove();
  }

  private refreshLabel(): void {
    this.labelEl.textContent = this.value || this.placeholder;
    this.containerEl.classList.toggle("is-empty", !this.value);
  }

  private syncViewToValue(): void {
    const parsed = parseIsoDate(this.value);
    if (parsed) {
      this.viewYear = parsed.year;
      this.viewMonth = parsed.month;
      return;
    }
    const now = new Date();
    this.viewYear = now.getFullYear();
    this.viewMonth = now.getMonth();
  }

  private openPanel(): void {
    if (this.open || this.disabled) return;
    this.open = true;
    this.syncViewToValue();
    this.buildPanel();
    this.buttonEl.setAttribute("aria-expanded", "true");
    this.containerEl.classList.add("is-open");
    this.positionPanel();
    this.doc.addEventListener("pointerdown", this.onDocPointerDown, true);
    this.doc.addEventListener("keydown", this.onDocKeyDown, true);
    const win = this.doc.defaultView;
    win?.addEventListener("resize", this.onViewportChange);
    win?.addEventListener("scroll", this.onViewportChange, true);
  }

  private closePanel(restoreFocus = false): void {
    if (!this.open) return;
    this.open = false;
    this.buttonEl.setAttribute("aria-expanded", "false");
    this.containerEl.classList.remove("is-open");
    this.panelEl?.remove();
    this.panelEl = null;
    this.titleEl = null;
    this.gridEl = null;
    this.doc.removeEventListener("pointerdown", this.onDocPointerDown, true);
    this.doc.removeEventListener("keydown", this.onDocKeyDown, true);
    const win = this.doc.defaultView;
    win?.removeEventListener("resize", this.onViewportChange);
    win?.removeEventListener("scroll", this.onViewportChange, true);
    if (restoreFocus) this.buttonEl.focus({ preventScroll: true });
  }

  private buildPanel(): void {
    const doc = this.doc;
    const panel = doc.createElement("div");
    panel.className = "obplugin-datepicker-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "选择日期");
    panel.style.visibility = "hidden";

    const head = doc.createElement("div");
    head.className = "obplugin-datepicker-head";
    const prevYear = this.navButton("«", "上一年", -12);
    const prevMonth = this.navButton("‹", "上个月", -1);
    const title = doc.createElement("div");
    title.className = "obplugin-datepicker-title";
    const nextMonth = this.navButton("›", "下个月", 1);
    const nextYear = this.navButton("»", "下一年", 12);
    head.append(prevYear, prevMonth, title, nextMonth, nextYear);

    const weekdays = doc.createElement("div");
    weekdays.className = "obplugin-datepicker-weekdays";
    for (const label of WEEKDAY_LABELS) {
      const span = doc.createElement("span");
      span.textContent = label;
      weekdays.appendChild(span);
    }

    const grid = doc.createElement("div");
    grid.className = "obplugin-datepicker-grid";

    const foot = doc.createElement("div");
    foot.className = "obplugin-datepicker-foot";
    if (this.clearable) {
      foot.appendChild(this.footButton("清除", () => this.selectValue("")));
    }
    const todayButton = this.footButton("今天", () => this.selectValue(todayIsoDate()));
    todayButton.classList.add("obplugin-datepicker-today-btn");
    foot.appendChild(todayButton);

    panel.append(head, weekdays, grid, foot);
    this.panelEl = panel;
    this.titleEl = title;
    this.gridEl = grid;
    doc.body.appendChild(panel);
    this.renderGrid();
  }

  private navButton(text: string, label: string, monthDelta: number): HTMLButtonElement {
    const button = this.doc.createElement("button");
    button.type = "button";
    button.className = "obplugin-datepicker-nav";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", () => {
      const date = new Date(this.viewYear, this.viewMonth + monthDelta, 1);
      this.viewYear = date.getFullYear();
      this.viewMonth = date.getMonth();
      this.renderGrid();
    });
    return button;
  }

  private footButton(text: string, onClick: () => void): HTMLButtonElement {
    const button = this.doc.createElement("button");
    button.type = "button";
    button.className = "obplugin-datepicker-foot-btn";
    button.textContent = text;
    button.addEventListener("click", onClick);
    return button;
  }

  private renderGrid(): void {
    if (!this.titleEl || !this.gridEl) return;
    this.titleEl.textContent = `${this.viewYear}年${this.viewMonth + 1}月`;
    const grid = this.gridEl;
    grid.replaceChildren();
    const today = todayIsoDate();
    for (const day of buildMonthDays(this.viewYear, this.viewMonth)) {
      const button = this.doc.createElement("button");
      button.type = "button";
      button.className = "obplugin-datepicker-day";
      button.textContent = String(day.day);
      button.dataset.date = day.date;
      if (!day.inMonth) button.classList.add("is-outside");
      if (day.date === today) button.classList.add("is-today");
      if (day.date === this.value) {
        button.classList.add("is-selected");
        button.setAttribute("aria-current", "date");
      }
      button.addEventListener("click", () => this.selectValue(day.date));
      grid.appendChild(button);
    }
  }

  private selectValue(next: string): void {
    const changed = next !== this.value;
    this.value = isIsoDate(next) ? next : "";
    this.refreshLabel();
    this.closePanel(true);
    if (changed) this.changeCallback?.(this.value);
  }

  private positionPanel(): void {
    const panel = this.panelEl;
    const win = this.doc.defaultView;
    if (!panel || !win) return;
    const rect = this.buttonEl.getBoundingClientRect();
    const margin = 8;
    const gap = 4;
    panel.style.left = `${margin}px`;
    panel.style.top = `${margin}px`;
    const panelRect = panel.getBoundingClientRect();
    const width = panelRect.width;
    const height = panelRect.height;
    const maxLeft = Math.max(margin, win.innerWidth - width - margin);
    panel.style.left = `${Math.round(Math.min(Math.max(margin, rect.left), maxLeft))}px`;
    const spaceBelow = win.innerHeight - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const placeBelow = spaceBelow >= height || spaceBelow >= spaceAbove;
    const top = placeBelow ? rect.bottom + gap : Math.max(margin, rect.top - gap - height);
    panel.style.top = `${Math.round(top)}px`;
    panel.style.visibility = "visible";
  }

  private readonly onDocPointerDown = (event: PointerEvent): void => {
    if (!this.open) return;
    const target = event.target as Node | null;
    if (target && (this.buttonEl.contains(target) || this.panelEl?.contains(target))) return;
    // 点弹窗遮罩时只收起日期面板，不连带把弹窗也关了
    if ((target as HTMLElement | null)?.classList?.contains("obplugin-modal-backdrop")) {
      event.stopPropagation();
    }
    this.closePanel();
  };

  private readonly onDocKeyDown = (event: KeyboardEvent): void => {
    if (!this.open || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.closePanel(true);
  };

  private readonly onViewportChange = (): void => {
    if (!this.open) return;
    if (!this.buttonEl.isConnected) {
      this.closePanel();
      return;
    }
    const win = this.doc.defaultView;
    if (!win) return;
    const rect = this.buttonEl.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > win.innerHeight) {
      this.closePanel();
      return;
    }
    this.positionPanel();
  };
}
