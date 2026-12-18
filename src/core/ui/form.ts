/**
 * 自研表单小件（替代 Obsidian 的 `ButtonComponent` / `TextAreaComponent`）。
 *
 * 只覆盖插件实际用到的链式 API；按钮沿用 `mod-cta` / `mod-warning` 类名，
 * 以便继续跟随主题按钮样式。
 */

export interface ButtonComponentOptions {
  /** 是否自动挂到 parent（默认 true） */
  attach?: boolean;
}

export class ButtonComponent {
  readonly buttonEl: HTMLButtonElement;

  constructor(
    parent: HTMLElement,
    options: ButtonComponentOptions = {},
  ) {
    const doc = parent.ownerDocument;
    this.buttonEl = doc.createElement("button");
    this.buttonEl.type = "button";
    this.buttonEl.className = "obplugin-btn";
    if (options.attach !== false) parent.appendChild(this.buttonEl);
  }

  setButtonText(text: string): this {
    this.buttonEl.textContent = text;
    return this;
  }

  setCta(): this {
    this.buttonEl.classList.add("mod-cta");
    return this;
  }

  setWarning(): this {
    this.buttonEl.classList.add("mod-warning");
    return this;
  }

  setClass(cls: string): this {
    if (cls) this.buttonEl.classList.add(...cls.split(/\s+/).filter(Boolean));
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.buttonEl.disabled = disabled;
    return this;
  }

  onClick(cb: (event: MouseEvent) => void): this {
    this.buttonEl.addEventListener("click", cb);
    return this;
  }
}

export class TextAreaComponent {
  readonly inputEl: HTMLTextAreaElement;

  constructor(parent: HTMLElement) {
    const doc = parent.ownerDocument;
    this.inputEl = doc.createElement("textarea");
    this.inputEl.className = "obplugin-textarea";
    parent.appendChild(this.inputEl);
  }

  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }

  setPlaceholder(value: string): this {
    this.inputEl.placeholder = value;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.inputEl.disabled = disabled;
    return this;
  }

  onChange(cb: (value: string) => void): this {
    this.inputEl.addEventListener("input", () => cb(this.inputEl.value));
    return this;
  }
}
