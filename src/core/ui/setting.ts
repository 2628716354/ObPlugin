/**
 * 自研设置行组件（替代 Obsidian 的 `Setting`）。
 *
 * 保留原有链式 API 与常用字段（`settingEl` / `infoEl` / `nameEl` / `descEl` /
 * `controlEl`，`addToggle` / `addDropdown` / `addText` / `addSlider` / `addButton`），
 * 继续输出 `setting-item` 系列类名以兼容现有插件样式与主题，但 DOM 与控件行为
 * 完全由插件控制。
 */
import { attachTooltip } from "./tooltip";
import { ButtonComponent } from "./form";

function create(doc: Document, tag: string, className: string): HTMLElement {
  const el = doc.createElement(tag);
  el.className = className;
  return el;
}

/**
 * 复刻宿主 DropdownComponent 的鼠标焦点处理：按下时打上 `mouse-focus`，
 * 失焦时摘掉。宿主 app.css 用 `.dropdown.mouse-focus:focus-visible` 压掉
 * 点击瞬间的 3px 焦点环，否则原生 select 会先闪一下光圈再展开选项。
 * 同时监听 `pointerdown`（比 mousedown 更早），快速点击时也能在聚焦前打上类。
 */
export function bindDropdownMouseFocus(selectEl: HTMLSelectElement): void {
  const markMouseFocus = (): void => selectEl.classList.add("mouse-focus");
  selectEl.addEventListener("pointerdown", markMouseFocus);
  selectEl.addEventListener("mousedown", markMouseFocus);
  selectEl.addEventListener("blur", () => selectEl.classList.remove("mouse-focus"));
}

export interface ToggleComponent {
  inputEl: HTMLInputElement;
  setValue(value: boolean): ToggleComponent;
  getValue(): boolean;
  onChange(cb: (value: boolean) => void): ToggleComponent;
  setDisabled(disabled: boolean): ToggleComponent;
}

export interface DropdownComponent {
  selectEl: HTMLSelectElement;
  addOption(value: string, label: string): DropdownComponent;
  addOptions(options: Record<string, string>): DropdownComponent;
  setValue(value: string): DropdownComponent;
  getValue(): string;
  onChange(cb: (value: string) => void): DropdownComponent;
  setDisabled(disabled: boolean): DropdownComponent;
}

export interface TextComponent {
  inputEl: HTMLInputElement;
  setValue(value: string): TextComponent;
  getValue(): string;
  setPlaceholder(value: string): TextComponent;
  onChange(cb: (value: string) => void): TextComponent;
  setDisabled(disabled: boolean): TextComponent;
}

export interface SliderComponent {
  sliderEl: HTMLInputElement;
  inputEl: HTMLInputElement;
  setLimits(min: number, max: number, step: number): SliderComponent;
  setDynamicTooltip(): SliderComponent;
  setValue(value: number): SliderComponent;
  getValue(): number;
  onChange(cb: (value: number) => void): SliderComponent;
  setDisabled(disabled: boolean): SliderComponent;
}

export class Setting {
  readonly settingEl: HTMLElement;
  readonly infoEl: HTMLElement;
  readonly nameEl: HTMLElement;
  readonly descEl: HTMLElement;
  readonly controlEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    const doc = containerEl.ownerDocument;
    this.settingEl = create(doc, "div", "setting-item obplugin-setting");
    this.infoEl = create(doc, "div", "setting-item-info");
    this.nameEl = create(doc, "div", "setting-item-name");
    this.descEl = create(doc, "div", "setting-item-description");
    this.infoEl.append(this.nameEl, this.descEl);
    this.controlEl = create(doc, "div", "setting-item-control");
    this.settingEl.append(this.infoEl, this.controlEl);
    containerEl.appendChild(this.settingEl);
  }

  setName(name: string): this {
    this.nameEl.textContent = name;
    return this;
  }

  setDesc(desc: string): this {
    this.descEl.textContent = desc;
    return this;
  }

  setClass(cls: string): this {
    if (cls) this.settingEl.classList.add(...cls.split(/\s+/).filter(Boolean));
    return this;
  }

  setHeading(): this {
    this.settingEl.classList.add("setting-item-heading");
    return this;
  }

  addToggle(cb: (component: ToggleComponent) => any): this {
    const doc = this.settingEl.ownerDocument;
    const containerEl = doc.createElement("label");
    containerEl.className = "checkbox-container";
    const inputEl = doc.createElement("input");
    inputEl.type = "checkbox";
    containerEl.appendChild(inputEl);
    this.controlEl.appendChild(containerEl);
    const sync = (): void => {
      containerEl.classList.toggle("is-enabled", inputEl.checked);
    };
    const component: ToggleComponent = {
      inputEl,
      setValue(value) {
        inputEl.checked = value;
        sync();
        return component;
      },
      getValue: () => inputEl.checked,
      onChange(callback) {
        inputEl.addEventListener("change", () => {
          sync();
          callback(inputEl.checked);
        });
        return component;
      },
      setDisabled(disabled) {
        inputEl.disabled = disabled;
        containerEl.classList.toggle("is-disabled", disabled);
        return component;
      },
    };
    cb(component);
    return this;
  }

  addDropdown(cb: (component: DropdownComponent) => any): this {
    const selectEl = this.settingEl.ownerDocument.createElement("select");
    selectEl.className = "dropdown";
    bindDropdownMouseFocus(selectEl);
    this.controlEl.appendChild(selectEl);
    const component: DropdownComponent = {
      selectEl,
      addOption(value, label) {
        const option = selectEl.ownerDocument.createElement("option");
        option.value = value;
        option.textContent = label;
        selectEl.appendChild(option);
        return component;
      },
      addOptions(options) {
        for (const [value, label] of Object.entries(options)) component.addOption(value, label);
        return component;
      },
      setValue(value) {
        selectEl.value = value;
        return component;
      },
      getValue: () => selectEl.value,
      onChange(callback) {
        selectEl.addEventListener("change", () => callback(selectEl.value));
        return component;
      },
      setDisabled(disabled) {
        selectEl.disabled = disabled;
        return component;
      },
    };
    cb(component);
    return this;
  }

  addText(cb: (component: TextComponent) => any): this {
    const inputEl = this.settingEl.ownerDocument.createElement("input");
    inputEl.type = "text";
    this.controlEl.appendChild(inputEl);
    const component: TextComponent = {
      inputEl,
      setValue(value) {
        inputEl.value = value;
        return component;
      },
      getValue: () => inputEl.value,
      setPlaceholder(value) {
        inputEl.placeholder = value;
        return component;
      },
      onChange(callback) {
        inputEl.addEventListener("input", () => callback(inputEl.value));
        return component;
      },
      setDisabled(disabled) {
        inputEl.disabled = disabled;
        return component;
      },
    };
    cb(component);
    return this;
  }

  addSlider(cb: (component: SliderComponent) => any): this {
    const inputEl = this.settingEl.ownerDocument.createElement("input");
    inputEl.type = "range";
    this.controlEl.appendChild(inputEl);
    let dynamicTip = false;
    const component: SliderComponent = {
      sliderEl: inputEl,
      inputEl,
      setLimits(min, max, step) {
        inputEl.min = String(min);
        inputEl.max = String(max);
        inputEl.step = String(step);
        return component;
      },
      setDynamicTooltip() {
        dynamicTip = true;
        attachTooltip(inputEl, () => inputEl.value);
        return component;
      },
      setValue(value) {
        inputEl.value = String(value);
        if (dynamicTip) inputEl.setAttribute("data-tip", String(value));
        return component;
      },
      getValue: () => Number(inputEl.value),
      onChange(callback) {
        inputEl.addEventListener("input", () => {
          if (dynamicTip) inputEl.setAttribute("data-tip", inputEl.value);
          callback(Number(inputEl.value));
        });
        return component;
      },
      setDisabled(disabled) {
        inputEl.disabled = disabled;
        return component;
      },
    };
    cb(component);
    return this;
  }

  addButton(cb: (component: ButtonComponent) => any): this {
    const component = new ButtonComponent(this.controlEl);
    cb(component);
    return this;
  }
}
