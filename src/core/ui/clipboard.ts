/**
 * 剪贴板小工具：读文本 + 一键粘贴按钮。
 *
 * 为什么不用 `document.execCommand("paste")`：它只在部分浏览器 / 有焦点时才有效，
 * Electron 里已经废弃，表现就是「点了没反应」。这里走 `navigator.clipboard.readText()`，
 * 失败（未授权、焦点不在窗口、移动端 WebView）统一返回 null，由调用方提示用户手动按
 * Ctrl/⌘+V，而不是让弹窗抛错。
 */
import { Notice, setIcon } from "obsidian";
import { attachTooltip } from "./tooltip";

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
  const button = parent.createEl("button", {
    cls: `clickable-icon obplugin-paste-button${options.cls ? ` ${options.cls}` : ""}`,
    attr: { type: "button" },
  });
  setIcon(button, "clipboard-paste");
  attachTooltip(button, options.tip ?? "粘贴剪贴板内容（会替换文本框里的内容）");

  button.addEventListener("click", () => {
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
  });

  return button;
}
