/**
 * 「悬浮大纲」设置分片：外观与默认行为。
 *
 * 保存后派发 `TOC_REFRESH_EVENT`，让已经挂载的面板立即重读设置，
 * 不必等下一次布局变化或重启 Obsidian。
 */
import {
  normalizeMaxLevel,
  normalizePosition,
  normalizeWidth,
  TOC_REFRESH_EVENT,
  type TocPosition,
} from "../../../features/floating-toc/core";
import type { SettingsContext } from "./types";

export interface FloatingTocState {
  /** 面板默认位置：left / right */
  floatingTocPosition: TocPosition;
  /** 启动时固定展开文字 */
  floatingTocPinned: boolean;
  /** 面板宽度（rem） */
  floatingTocWidth: number;
  /** 最多显示到第几级标题 */
  floatingTocMaxLevel: number;
  /** 跟随滚动时是否强调上级标题 */
  floatingTocHighlightParent: boolean;
  /** 保存悬浮大纲设置 */
  persistFloatingToc(): void;
}

export function createFloatingTocState(ctx: SettingsContext): FloatingTocState {
  const settings = ctx.plugin.settings.floatingToc;
  return {
    floatingTocPosition: normalizePosition(settings?.position),
    floatingTocPinned: settings?.pinned === true,
    floatingTocWidth: normalizeWidth(settings?.width),
    floatingTocMaxLevel: normalizeMaxLevel(settings?.maxLevel),
    floatingTocHighlightParent: settings?.highlightParent !== false,

    persistFloatingToc(this: FloatingTocState): void {
      ctx.plugin.settings.floatingToc = {
        position: normalizePosition(this.floatingTocPosition),
        pinned: this.floatingTocPinned === true,
        width: normalizeWidth(this.floatingTocWidth),
        maxLevel: normalizeMaxLevel(this.floatingTocMaxLevel),
        highlightParent: this.floatingTocHighlightParent !== false,
      };
      void ctx.plugin.saveSettings();
      document.dispatchEvent(new Event(TOC_REFRESH_EVENT));
    },
  };
}
