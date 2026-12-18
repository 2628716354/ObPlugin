/**
 * 自研下拉选择组件（替代原生 `<select>`）。
 *
 * 原生 select 的展开列表由浏览器 / 系统绘制，样式和弹出时机不可控，快速点击时
 * 容易出现焦点环 / 阴影闪一下。这里改成「按钮 + 挂在 body 上的 listbox」
 * （Headless UI Listbox / Radix Select 的经典做法）：收起态外观继续复用宿主
 * `.dropdown` 类，展开层完全由插件控制，并补齐键盘操作与点击外部收起。
 */
export interface DropdownComponent {
  readonly containerEl: HTMLElement;
  readonly buttonEl: HTMLButtonElement;
  addOption(value: string, label: string): DropdownComponent;
  addOptions(options: Record<string, string>): DropdownComponent;
  addDivider(label: string): DropdownComponent;
  clearOptions(): DropdownComponent;
  setValue(value: string): DropdownComponent;
  getValue(): string;
  onChange(cb: (value: string) => void): DropdownComponent;
  setDisabled(disabled: boolean): DropdownComponent;
}

interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
  divider?: boolean;
}

let nextMenuId = 0;

export class Dropdown implements DropdownComponent {
  readonly containerEl: HTMLElement;
  readonly buttonEl: HTMLButtonElement;

  private readonly labelEl: HTMLSpanElement;
  private readonly doc: Document;
  private readonly menuId = `obplugin-select-menu-${++nextMenuId}`;
  private options: DropdownOption[] = [];
  private value = "";
  private changeCallback: ((value: string) => void) | null = null;
  private disabled = false;
  private open = false;
  private activeIndex = -1;
  private menuEl: HTMLElement | null = null;
  private readonly itemEls = new Map<number, HTMLButtonElement>();

  constructor(containerEl: HTMLElement) {
    const doc = containerEl.ownerDocument;
    this.doc = doc;

    this.containerEl = doc.createElement("div");
    this.containerEl.className = "obplugin-select";

    this.buttonEl = doc.createElement("button");
    this.buttonEl.type = "button";
    this.buttonEl.className = "dropdown obplugin-select-btn";
    this.buttonEl.setAttribute("aria-haspopup", "listbox");
    this.buttonEl.setAttribute("aria-expanded", "false");
    this.buttonEl.setAttribute("aria-controls", this.menuId);

    this.labelEl = doc.createElement("span");
    this.labelEl.className = "obplugin-select-label";
    this.buttonEl.appendChild(this.labelEl);
    this.containerEl.appendChild(this.buttonEl);
    containerEl.appendChild(this.containerEl);

    this.buttonEl.addEventListener("click", () => {
      if (this.disabled) return;
      if (this.open) this.closeMenu();
      else this.openMenu();
    });
    this.buttonEl.addEventListener("keydown", (event) => this.onButtonKeyDown(event));
  }

  addOption(value: string, label: string): this {
    this.options.push({ value, label });
    this.refreshLabel();
    return this;
  }

  addOptions(options: Record<string, string>): this {
    for (const [value, label] of Object.entries(options)) this.addOption(value, label);
    return this;
  }

  addDivider(label: string): this {
    this.options.push({ value: "", label, disabled: true, divider: true });
    return this;
  }

  clearOptions(): this {
    this.options = [];
    this.value = "";
    this.refreshLabel();
    if (this.open) this.closeMenu();
    return this;
  }

  setValue(value: string): this {
    this.value = value;
    this.refreshLabel();
    if (this.open) this.closeMenu();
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
    if (disabled) this.closeMenu();
    return this;
  }

  private refreshLabel(): void {
    const option = this.options.find((item) => !item.divider && item.value === this.value);
    this.labelEl.textContent = option?.label ?? this.value;
  }

  private buildMenu(): HTMLElement {
    const doc = this.doc;
    const menu = doc.createElement("div");
    menu.className = "obplugin-select-menu";
    menu.id = this.menuId;
    menu.setAttribute("role", "listbox");
    menu.style.visibility = "hidden";
    // 保持焦点在按钮上：键盘事件统一由按钮处理，菜单项不抢焦点
    menu.addEventListener("mousedown", (event) => event.preventDefault());
    this.itemEls.clear();

    this.options.forEach((option, index) => {
      if (option.divider) {
        const divider = doc.createElement("div");
        divider.className = "obplugin-select-divider";
        divider.textContent = option.label;
        menu.appendChild(divider);
        return;
      }
      const item = doc.createElement("button");
      item.type = "button";
      item.className = "obplugin-select-item";
      item.setAttribute("role", "option");
      item.textContent = option.label;
      if (option.disabled) {
        item.disabled = true;
        item.classList.add("is-disabled");
      } else {
        item.addEventListener("click", () => this.selectValue(option.value));
        this.itemEls.set(index, item);
      }
      if (option.value === this.value) {
        item.classList.add("is-selected");
        item.setAttribute("aria-selected", "true");
      } else {
        item.setAttribute("aria-selected", "false");
      }
      menu.appendChild(item);
    });

    this.menuEl = menu;
    doc.body.appendChild(menu);
    return menu;
  }

  private openMenu(): void {
    if (this.open || this.disabled) return;
    this.open = true;
    this.buildMenu();
    this.buttonEl.setAttribute("aria-expanded", "true");
    this.containerEl.classList.add("is-open");
    this.positionMenu();
    this.setActive(this.selectedSelectableIndex());
    this.doc.addEventListener("pointerdown", this.onDocPointerDown, true);
    const win = this.doc.defaultView;
    win?.addEventListener("resize", this.onViewportChange);
    win?.addEventListener("scroll", this.onViewportChange, true);
  }

  private closeMenu(restoreFocus = false): void {
    if (!this.open) return;
    this.open = false;
    this.buttonEl.setAttribute("aria-expanded", "false");
    this.buttonEl.removeAttribute("aria-activedescendant");
    this.containerEl.classList.remove("is-open");
    this.menuEl?.remove();
    this.menuEl = null;
    this.itemEls.clear();
    this.activeIndex = -1;
    this.doc.removeEventListener("pointerdown", this.onDocPointerDown, true);
    const win = this.doc.defaultView;
    win?.removeEventListener("resize", this.onViewportChange);
    win?.removeEventListener("scroll", this.onViewportChange, true);
    if (restoreFocus) this.buttonEl.focus({ preventScroll: true });
  }

  private positionMenu(): void {
    const menu = this.menuEl;
    const win = this.doc.defaultView;
    if (!menu || !win) return;
    const rect = this.buttonEl.getBoundingClientRect();
    const margin = 8;
    const gap = 4;
    const maxMenuHeight = Math.min(320, Math.max(120, win.innerHeight - margin * 2));
    menu.style.minWidth = `${Math.round(rect.width)}px`;
    menu.style.maxWidth = `${Math.max(rect.width, Math.min(420, win.innerWidth - margin * 2))}px`;
    menu.style.maxHeight = `${maxMenuHeight}px`;

    const menuRect = menu.getBoundingClientRect();
    const desiredHeight = Math.min(menuRect.height, maxMenuHeight);
    const spaceBelow = win.innerHeight - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const placeBelow = spaceBelow >= desiredHeight || spaceBelow >= spaceAbove;
    const available = Math.max(80, placeBelow ? spaceBelow : spaceAbove);
    const height = Math.min(desiredHeight, available);
    menu.style.maxHeight = `${Math.floor(height)}px`;
    if (placeBelow) {
      menu.style.top = `${Math.round(rect.bottom + gap)}px`;
    } else {
      menu.style.top = `${Math.round(Math.max(margin, rect.top - gap - height))}px`;
    }
    const width = menu.getBoundingClientRect().width;
    const maxLeft = Math.max(margin, win.innerWidth - width - margin);
    menu.style.left = `${Math.round(Math.min(Math.max(margin, rect.left), maxLeft))}px`;
    menu.style.visibility = "visible";
  }

  private selectValue(value: string): void {
    const changed = value !== this.value;
    this.value = value;
    this.refreshLabel();
    this.closeMenu(true);
    if (changed) this.changeCallback?.(value);
  }

  private selectedSelectableIndex(): number {
    const selected = this.options.findIndex(
      (option) => !option.divider && !option.disabled && option.value === this.value,
    );
    if (selected >= 0) return selected;
    return this.firstSelectableIndex();
  }

  private firstSelectableIndex(): number {
    return this.options.findIndex((option) => !option.divider && !option.disabled);
  }

  private lastSelectableIndex(): number {
    for (let index = this.options.length - 1; index >= 0; index -= 1) {
      const option = this.options[index];
      if (option && !option.divider && !option.disabled) return index;
    }
    return -1;
  }

  private setActive(index: number): void {
    const previous = this.itemEls.get(this.activeIndex);
    previous?.classList.remove("is-active");
    this.activeIndex = index;
    const item = this.itemEls.get(index);
    if (!item) {
      this.buttonEl.removeAttribute("aria-activedescendant");
      return;
    }
    item.classList.add("is-active");
    item.id = `${this.menuId}-opt-${index}`;
    this.buttonEl.setAttribute("aria-activedescendant", item.id);
    item.scrollIntoView?.({ block: "nearest" });
  }

  private moveActive(delta: number): void {
    const indexes = Array.from(this.itemEls.keys()).sort((a, b) => a - b);
    if (!indexes.length) return;
    const current = indexes.indexOf(this.activeIndex);
    const next =
      current < 0
        ? delta > 0
          ? 0
          : indexes.length - 1
        : (current + delta + indexes.length) % indexes.length;
    this.setActive(indexes[next] ?? -1);
  }

  private onButtonKeyDown(event: KeyboardEvent): void {
    if (this.disabled) return;
    if (!this.open) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        this.openMenu();
      }
      return;
    }
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        this.closeMenu(true);
        break;
      case "ArrowDown":
        event.preventDefault();
        this.moveActive(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.moveActive(-1);
        break;
      case "Home":
        event.preventDefault();
        this.setActive(this.firstSelectableIndex());
        break;
      case "End":
        event.preventDefault();
        this.setActive(this.lastSelectableIndex());
        break;
      case "Enter":
      case " ": {
        event.preventDefault();
        const option = this.options[this.activeIndex];
        if (option && !option.disabled && !option.divider) this.selectValue(option.value);
        break;
      }
      case "Tab":
        this.closeMenu();
        break;
    }
  }

  private readonly onDocPointerDown = (event: PointerEvent): void => {
    if (!this.open) return;
    const target = event.target as Node | null;
    if (target && (this.buttonEl.contains(target) || this.menuEl?.contains(target))) return;
    // 点弹窗遮罩时只收起下拉，不连带把弹窗也关了（对齐原生 select 第一次点击的行为）
    if ((target as HTMLElement | null)?.classList?.contains("obplugin-modal-backdrop")) {
      event.stopPropagation();
    }
    this.closeMenu();
  };

  private readonly onViewportChange = (): void => {
    if (!this.open) return;
    if (!this.buttonEl.isConnected) {
      this.closeMenu();
      return;
    }
    const win = this.doc.defaultView;
    if (!win) return;
    const rect = this.buttonEl.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > win.innerHeight) {
      this.closeMenu();
      return;
    }
    this.positionMenu();
  };
}

/**
 * 把模板里遗留的原生 `select.dropdown` 原地升级成自研 Dropdown。
 * 原生 select 只隐藏、不删除，继续作为 Alpine `x-model` / `x-on:change` 的载体：
 * 自定义下拉选值时回写 select.value 并派发 `change`，Alpine 绑定照常生效。
 */
export function enhanceNativeSelects(root: ParentNode): void {
  const selects = root.querySelectorAll<HTMLSelectElement>("select.dropdown");
  for (const select of Array.from(selects)) {
    if (select.dataset.obpluginEnhanced === "true") continue;
    const parent = select.parentElement;
    if (!parent) continue;
    select.dataset.obpluginEnhanced = "true";

    const dropdown = new Dropdown(parent);
    parent.insertBefore(dropdown.containerEl, select);
    select.classList.add("obplugin-native-select-hidden");
    select.setAttribute("aria-hidden", "true");
    select.tabIndex = -1;

    for (const option of Array.from(select.options)) {
      const label = option.textContent ?? option.value;
      if (option.disabled && !option.value) dropdown.addDivider(label);
      else dropdown.addOption(option.value, label);
    }
    dropdown.setValue(select.value);
    if (select.disabled) dropdown.setDisabled(true);

    // Alpine 或外部脚本直接改 select.value 时，下次展开前同步回自定义下拉
    const syncFromSelect = (): void => {
      if (dropdown.getValue() !== select.value) dropdown.setValue(select.value);
    };
    dropdown.buttonEl.addEventListener("pointerdown", syncFromSelect, true);
    dropdown.buttonEl.addEventListener("keydown", syncFromSelect, true);
    select.addEventListener("change", () => dropdown.setValue(select.value));

    dropdown.onChange((value) => {
      if (select.value === value) return;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
}
