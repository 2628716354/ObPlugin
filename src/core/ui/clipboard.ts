/**
 * 剪贴板小工具：读文本 + 一键粘贴按钮。
 *
 * 为什么不用 `document.execCommand("paste")`：它只在部分浏览器 / 有焦点时才有效，
 * Electron 里已经废弃，表现就是「点了没反应」。这里走 `navigator.clipboard.readText()`，
 * 失败（未授权、焦点不在窗口、移动端 WebView）统一返回 null，由调用方提示用户手动按
 * Ctrl/⌘+V，而不是让弹窗抛错。
 */

import { createIconButton } from "./icon-button";

import { Notice } from "./notice";
/** 读取剪贴板纯文本；不可用或没有权限时返回 null（与「剪贴板为空」区分开） */
export async function readClipboardText(target?: Window): Promise<string | null> {
  try {
    const view = target ?? (typeof window === "undefined" ? undefined : window);
    const clipboard = view?.navigator?.clipboard;
    if (!clipboard || typeof clipboard.readText !== "function") return null;
    const text = await clipboard.readText();
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

/** 写入剪贴板；不可用或失败返回 false（不抛错、不弹提示，文案由调用方决定） */
export async function writeClipboardText(text: string, target?: Window): Promise<boolean> {
  try {
    const view = target ?? (typeof window === "undefined" ? undefined : window);
    const clipboard = view?.navigator?.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把文本整段写进 textarea 并回到顶部。
 *
 * 整段替换而不是插入光标处：这些框里装的是「一份完整 JSON」，插在中间只会拼出坏 JSON。
 * 空白文本直接返回 false，避免一次误点把已有内容清空。
 */
export function pasteIntoTextarea(area: HTMLTextAreaElement, text: string): boolean {
  if (!text.trim()) return false;
  area.value = text;
  area.scrollTop = 0;
  area.selectionStart = 0;
  area.selectionEnd = 0;
  area.focus();
  return true;
}

export interface PasteButtonOptions {
  /** 悬停提示（默认「粘贴剪贴板内容（会替换文本框里的内容）」） */
  tip?: string;
  /** 额外类名，跟所在行的样式对齐用 */
  cls?: string;
  /** 粘贴成功（已写入 textarea） */
  onPasted?: (text: string) => void;
  /** 粘贴失败：`unavailable` 读不到剪贴板，`empty` 剪贴板没有文本 */
  onFailed?: (reason: "unavailable" | "empty") => void;
  /** 成功后的提示语；传 null 静默 */
  notice?: string | null;
}

/** 建一个图标按钮，点一下把剪贴板内容灌进 `area` */
export function addPasteButton(
  parent: HTMLElement,
  area: HTMLTextAreaElement,
  options: PasteButtonOptions = {},
): HTMLButtonElement {
  return createIconButton(parent, {
    icon: "clipboard-paste",
    tooltip: options.tip ?? "粘贴剪贴板内容（会替换文本框里的内容）",
    baseClass: "clickable-icon",
    cls: `obplugin-paste-button${options.cls ? ` ${options.cls}` : ""}`,
    onClick: () => {
      void (async () => {
        const text = await readClipboardText(area.ownerDocument?.defaultView ?? undefined);
        if (text === null) {
          options.onFailed?.("unavailable");
          new Notice("读取剪贴板失败，请点进文本框按 Ctrl/⌘+V", 3000);
          area.focus();
          return;
        }
        if (!pasteIntoTextarea(area, text)) {
          options.onFailed?.("empty");
          new Notice("剪贴板里没有文本", 2500);
          return;
        }
        options.onPasted?.(text);
        if (options.notice !== null) {
          new Notice(options.notice ?? `已粘贴 ${text.length} 个字符`, 1800);
        }
      })();
    },
  });
}

export interface CopyButtonOptions {
  /** 要复制的文本；传函数则点击时现取（可编辑输入框取当前值） */
  text: string | (() => string);
  /** 悬停提示，默认「复制到剪贴板」 */
  tip?: string;
  /** 成功提示文案；传 null 静默 */
  notice?: string | null;
  /** 成功提示停留时间，默认 2000ms */
  noticeDuration?: number;
  /** 失败提示文案 */
  failureNotice?: string;
  /** 失败提示停留时间，默认 3000ms */
  failureDuration?: number;
  /** 额外类名 */
  cls?: string;
  onCopied?: () => void;
}

/** 行内复制图标按钮：复制文本并统一弹成功 / 失败提示 */
export function addCopyButton(
  parent: HTMLElement,
  options: CopyButtonOptions,
): HTMLButtonElement {
  return createIconButton(parent, {
    icon: "copy",
    tooltip: options.tip ?? "复制到剪贴板",
    baseClass: "clickable-icon",
    cls: options.cls,
    onClick: () => {
      void (async () => {
        const text = typeof options.text === "function" ? options.text() : options.text;
        const copied = await writeClipboardText(
          text,
          parent.ownerDocument?.defaultView ?? undefined,
        );
        if (copied) {
          options.onCopied?.();
          if (options.notice !== null) {
            new Notice(
              options.notice ?? "已复制到剪贴板",
              options.noticeDuration ?? 2000,
            );
          }
          return;
        }
        new Notice(
          options.failureNotice ?? "复制失败，请手动选择文本复制",
          options.failureDuration ?? 3000,
        );
      })();
    },
  });
}
