/**
 * 「悬浮编辑器」设置分片：窗口尺寸、打开模式与关闭行为。
 *
 * 改完立刻保存；已打开的窗口保持原尺寸，新窗口按新设置生成。
 */
import {
  normalizeHoverOpenMode,
  normalizeHoverSettings,
  type HoverOpenMode,
} from "../../../features/hover-editor/core";
import type { SettingsContext } from "./types";

export interface HoverEditorState {
  /** 新窗口默认宽度（px） */
  hoverWidth: number;
  /** 新窗口默认高度（px） */
  hoverHeight: number;
  /** 打开模式：source（实时预览 / 可编辑）/ preview（阅读视图） */
  hoverMode: HoverOpenMode;
  /** 悬停打开的窗口默认钉住 */
  hoverPinByDefault: boolean;
  /** 打开后自动聚焦编辑器 */
  hoverAutoFocus: boolean;
  /** 指针离开后关闭延迟（ms） */
  hoverCloseDelay: number;
  /** 同时存在的窗口上限 */
  hoverMaxWindows: number;
  /** 保存悬浮编辑器设置 */
  persistHoverEditor(): void;
}

export function createHoverEditorState(ctx: SettingsContext): HoverEditorState {
  const settings = normalizeHoverSettings(ctx.plugin.settings.hoverEditor);
  return {
    hoverWidth: settings.width,
    hoverHeight: settings.height,
    hoverMode: settings.mode,
    hoverPinByDefault: settings.pinByDefault,
    hoverAutoFocus: settings.autoFocus,
    hoverCloseDelay: settings.closeDelay,
    hoverMaxWindows: settings.maxWindows,

    persistHoverEditor(this: HoverEditorState): void {
      ctx.plugin.settings.hoverEditor = normalizeHoverSettings({
        width: this.hoverWidth,
        height: this.hoverHeight,
        mode: normalizeHoverOpenMode(this.hoverMode),
        pinByDefault: this.hoverPinByDefault === true,
        autoFocus: this.hoverAutoFocus === true,
        closeDelay: this.hoverCloseDelay,
        maxWindows: this.hoverMaxWindows,
      });
      void ctx.plugin.saveSettings();
    },
  };
}
