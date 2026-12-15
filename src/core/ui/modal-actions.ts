/**
 * 弹窗操作按钮行：统一「取消 + 主操作」按钮的 `<button type="button">` 语义与事件绑定。
 *
 * 各弹窗自己保留 actions 容器（间距 / 对齐 / 底部固定样式不同），这里只负责建按钮，
 * 避免每个弹窗再手写一遍 createEl + addEventListener 的重复代码。
 */

export interface ActionButtonOptions {
  text: string;
  onClick: (event: MouseEvent) => void;
  /** 额外类名（如 `mod-cta`、`mod-warning`、`obplugin-btn`） */
  cls?: string;
}

/** 单个原生动作按钮（无类名 / 自定义类名） */
export function addActionButton(
  parent: HTMLElement,
  options: ActionButtonOptions,
): HTMLButtonElement {
  const button = parent.ownerDocument.createElement("button");
  button.type = "button";
  if (options.cls) button.className = options.cls;
  button.textContent = options.text;
  button.addEventListener("click", options.onClick);
  parent.appendChild(button);
  return button;
}

export interface ConfirmActionOptions {
  /** 主按钮文案 */
  confirmText: string;
  onConfirm: (event: MouseEvent) => void;
  /** 主按钮额外类名；默认 `mod-cta`，传 `""` 去掉高亮 */
  confirmClass?: string;
  /** 取消按钮文案；默认「取消」，传 null 不渲染 */
  cancelText?: string | null;
  onCancel?: (event: MouseEvent) => void;
  /** 取消按钮额外类名 */
  cancelClass?: string;
}

/** 「取消 + 主操作」两枚按钮；取消按钮排在前、主按钮排在后 */
export function addConfirmButtons(
  parent: HTMLElement,
  options: ConfirmActionOptions,
): { cancel?: HTMLButtonElement; confirm: HTMLButtonElement } {
  let cancel: HTMLButtonElement | undefined;
  if (options.cancelText !== null) {
    cancel = addActionButton(parent, {
      text: options.cancelText ?? "取消",
      cls: options.cancelClass,
      onClick: (event) => options.onCancel?.(event),
    });
  }
  const confirm = addActionButton(parent, {
    text: options.confirmText,
    cls: options.confirmClass ?? "mod-cta",
    onClick: options.onConfirm,
  });
  return { cancel, confirm };
}
