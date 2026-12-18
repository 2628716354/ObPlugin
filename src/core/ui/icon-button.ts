/**
 * 图标按钮通用组件：统一的 `type="button"`、图标、共享悬浮提示与读屏隐藏文案。
 *
 * 之前各面板 / 弹窗各写一遍 `setIcon` + `attachTooltip` + `sr-only` + 阻止冒泡，
 * 还有几处误用 `aria-label`（Obsidian 会再叠一层原生提示，见 tooltip.ts 的约定）。
 * 这里只处理「图标按钮」这一种形态；带文字的按钮仍按所在区域用原生 button / Obsidian 组件。
 */
import { setIcon } from "obsidian";
import { attachTooltip } from "./tooltip";

export interface IconButtonOptions {
  /** Obsidian 图标名（`setIcon` 支持的 lucide 名字） */
  icon: string;
  /** 悬浮提示（走共享 tooltip，不用 title / aria-label） */
  tooltip: string | string[];
  onClick?: (event: MouseEvent) => void;
  /** 基础类，默认 `obplugin-icon-btn`；Obsidian 原生样式用 `clickable-icon` */
  baseClass?: string;
  /** 额外类名 */
  cls?: string;
  /** 读屏文案；默认取工具提示的纯文本 */
  label?: string;
  /** 危险操作（删除 / 清空）：加 `is-danger` */
  danger?: boolean;
  /** 点击时先 `preventDefault()`（在表单 / 可拖拽行内时常用） */
  preventDefault?: boolean;
  /** 点击时先 `stopPropagation()`（在可点击行内时用） */
  stopPropagation?: boolean;
  disabled?: boolean;
  /** 是否立即挂到 parent（默认 true）；需要之后 insertBefore / append 到别处时传 false */
  attach?: boolean;
}

/**
 * 替换图标按钮内容。不能直接 `setIcon(button, ...)`：
 * 宿主 setIcon 只移除 firstChild，按钮里还挂着 sr-only 文案时会留下旧 SVG，
 * 多次切换就会两个图标叠在一起。
 */
export function setIconButton(
  button: HTMLButtonElement,
  icon: string,
  label?: string,
): void {
  const doc = button.ownerDocument;
  while (button.firstChild) button.removeChild(button.firstChild);
  setIcon(button, icon);
  if (label) {
    const sr = doc.createElement("span");
    sr.className = "obplugin-sr-only";
    sr.textContent = label;
    button.appendChild(sr);
  }
}

export function createIconButton(
  parent: HTMLElement,
  options: IconButtonOptions,
): HTMLButtonElement {
  const doc = parent.ownerDocument;
  const button = doc.createElement("button");
  button.type = "button";
  button.className = [options.baseClass ?? "obplugin-icon-btn", options.cls]
    .filter(Boolean)
    .join(" ");
  if (options.danger) button.classList.add("is-danger");
  if (options.disabled) button.disabled = true;

  attachTooltip(button, options.tooltip);

  const label =
    options.label ??
    (Array.isArray(options.tooltip) ? options.tooltip.join("；") : options.tooltip);
  setIconButton(button, options.icon, label);

  if (options.onClick) {
    const handler = options.onClick;
    button.addEventListener("click", (event) => {
      if (options.preventDefault) event.preventDefault();
      if (options.stopPropagation) event.stopPropagation();
      handler(event);
    });
  }

  if (options.attach !== false) parent.appendChild(button);
  return button;
}
