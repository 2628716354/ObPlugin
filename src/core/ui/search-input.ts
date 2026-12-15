/**
 * 通用搜索框组件：放大镜图标 + 输入框 + 一键清空。
 *
 * 为什么不用 `input[type="search"]`：Obsidian / 主题会给它加原生清除按钮和
 * 更高的 `padding` 优先级，图标与文字很容易叠在一起（回收站视图就踩过）。
 * 这里统一用 `type="text"`，图标绝对定位、输入框左右留出固定内边距，
 * 并把清空按钮画在组件里，任何主题下布局都稳定。
 *
 * Esc 默认清空（传 `onEscape` 则交给调用方，例如悬浮大纲要关闭整个搜索栏），
 * 回车走 `onSubmit`。
 */
import { setIcon } from "obsidian";
import { attachTooltip } from "./tooltip";

export interface SearchInputOptions {
  /** 多窗口支持：DOM 必须从目标窗口的 document 创建 */
  doc: Document;
  placeholder?: string;
  value?: string;
  /** 附加类名，便于按容器微调尺寸 */
  className?: string;
  onInput?: (value: string) => void;
  onSubmit?: (value: string) => void;
  onEscape?: () => void;
}

export interface SearchInputHandle {
  el: HTMLElement;
  input: HTMLInputElement;
  getValue(): string;
  /** 设置内容；emit 为 true 时会触发一次 onInput（清空逻辑用） */
  setValue(value: string, emit?: boolean): void;
  focus(): void;
  select(): void;
}

export function createSearchInput(options: SearchInputOptions): SearchInputHandle {
  const doc = options.doc;

  const el = doc.createElement("div");
  el.className = options.className
    ? `obplugin-search ${options.className}`
    : "obplugin-search";

  const icon = doc.createElement("span");
  icon.className = "obplugin-search-icon";
  icon.setAttribute("aria-hidden", "true");
  setIcon(icon, "search");

  const input = doc.createElement("input");
  input.type = "text";
  input.className = "obplugin-search-input";
  input.placeholder = options.placeholder ?? "";
  input.spellcheck = false;
  input.setAttribute("enterkeyhint", "search");
  input.value = options.value ?? "";

  const clear = doc.createElement("button");
  clear.type = "button";
  clear.className = "obplugin-search-clear";
  setIcon(clear, "x");
  const clearLabel = doc.createElement("span");
  clearLabel.className = "obplugin-sr-only";
  clearLabel.textContent = "清空搜索";
  clear.appendChild(clearLabel);
  attachTooltip(clear, "清空搜索");

  const syncClear = (): void => {
    el.classList.toggle("is-empty", input.value === "");
  };

  const emit = (value: string): void => {
    syncClear();
    options.onInput?.(value);
  };

  clear.addEventListener("click", (event) => {
    event.preventDefault();
    if (input.value === "") return;
    input.value = "";
    emit("");
    input.focus();
  });

  input.addEventListener("input", () => emit(input.value));
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (options.onEscape) {
        options.onEscape();
        return;
      }
      if (input.value === "") return;
      input.value = "";
      emit("");
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      options.onSubmit?.(input.value);
    }
  });

  el.append(icon, input, clear);
  syncClear();

  return {
    el,
    input,
    getValue: () => input.value,
    setValue(value: string, emitChange = false): void {
      input.value = value;
      syncClear();
      if (emitChange) options.onInput?.(value);
    },
    focus: () => input.focus(),
    select: () => input.select(),
  };
}
