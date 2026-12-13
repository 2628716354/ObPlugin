/**
 * 「悬浮编辑器」纯逻辑：设置规整与窗口定位。
 *
 * 不依赖 obsidian / DOM，可直接单测；创建真实编辑器的部分在 window.ts。
 */

/** 打开时的视图模式：source = 实时预览 / 源码（可编辑），preview = 阅读视图 */
export const HOVER_MODES = ["source", "preview"] as const;
export type HoverOpenMode = (typeof HOVER_MODES)[number];

export const HOVER_WIDTH_MIN = 360;
export const HOVER_WIDTH_MAX = 1200;
export const HOVER_HEIGHT_MIN = 260;
export const HOVER_HEIGHT_MAX = 1000;
export const HOVER_DELAY_MIN = 100;
export const HOVER_DELAY_MAX = 1500;
export const HOVER_WINDOWS_MAX = 6;

export const HOVER_DEFAULT_WIDTH = 640;
export const HOVER_DEFAULT_HEIGHT = 460;
export const HOVER_DEFAULT_DELAY = 300;

export interface HoverEditorModuleSettings {
  /** 新窗口默认宽度（px） */
  width: number;
  /** 新窗口默认高度（px） */
  height: number;
  /** 打开时用编辑模式还是阅读模式 */
  mode: HoverOpenMode;
  /** 悬停打开的窗口默认钉住（不自动关闭） */
  pinByDefault: boolean;
  /** 打开后把焦点放进编辑器（会抢走主编辑器的焦点，默认关闭） */
  autoFocus: boolean;
  /** 指针离开后多久关闭未钉住的窗口（ms） */
  closeDelay: number;
  /** 同时存在的悬浮窗上限 */
  maxWindows: number;
}

export function isHoverOpenMode(value: unknown): value is HoverOpenMode {
  return value === "source" || value === "preview";
}

export function normalizeHoverOpenMode(value: unknown): HoverOpenMode {
  return isHoverOpenMode(value) ? value : "source";
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export function normalizeHoverSettings(value: unknown): HoverEditorModuleSettings {
  const data = (value ?? {}) as Record<string, unknown>;
  return {
    width: clampNumber(data.width, HOVER_WIDTH_MIN, HOVER_WIDTH_MAX, HOVER_DEFAULT_WIDTH),
    height: clampNumber(data.height, HOVER_HEIGHT_MIN, HOVER_HEIGHT_MAX, HOVER_DEFAULT_HEIGHT),
    mode: normalizeHoverOpenMode(data.mode),
    pinByDefault: data.pinByDefault === true,
    autoFocus: data.autoFocus === true,
    closeDelay: clampNumber(data.closeDelay, HOVER_DELAY_MIN, HOVER_DELAY_MAX, HOVER_DEFAULT_DELAY),
    maxWindows: clampNumber(data.maxWindows, 1, HOVER_WINDOWS_MAX, 3),
  };
}

/* ============================ 窗口定位 ============================ */

export interface HoverRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface HoverPlacementInput {
  /** 触发链接的位置（视口坐标） */
  target: HoverRect;
  size: { width: number; height: number };
  viewport: { width: number; height: number };
  /** 与目标之间留的空隙 */
  gap?: number;
  /** 第几个窗口：依次向下错开，避免完全重叠 */
  index?: number;
}

export interface HoverPlacement {
  left: number;
  top: number;
}

/**
 * 把窗口放在链接右侧、与链接顶部对齐；右侧放不下时翻到左侧，
 * 再统一夹进视口（至少留 8px），多个窗口按 index 向下错开。
 */
export function placeHoverWindow(input: HoverPlacementInput): HoverPlacement {
  const margin = 8;
  const gap = input.gap ?? 12;
  const index = Math.max(0, input.index ?? 0);
  const { target, size, viewport } = input;

  let left = target.right + gap;
  if (left + size.width > viewport.width - margin) {
    left = target.left - size.width - gap;
  }
  if (left < margin) {
    left = Math.max(margin, Math.min(target.left, viewport.width - size.width - margin));
  }

  let top = target.top + index * 24;
  const maxTop = viewport.height - size.height - margin;
  if (maxTop <= margin) top = margin;
  else top = Math.min(Math.max(top, margin), maxTop);

  return { left: Math.round(left), top: Math.round(top) };
}
