import { describe, expect, it } from "vitest";
import {
  HOVER_DEFAULT_DELAY,
  HOVER_DEFAULT_HEIGHT,
  HOVER_DEFAULT_WIDTH,
  HOVER_DELAY_MAX,
  HOVER_DELAY_MIN,
  HOVER_HEIGHT_MAX,
  HOVER_HEIGHT_MIN,
  HOVER_WIDTH_MAX,
  HOVER_WIDTH_MIN,
  HOVER_WINDOWS_MAX,
  normalizeHoverOpenMode,
  normalizeHoverSettings,
  placeHoverWindow,
} from "../src/features/hover-editor/core";

/** 造一个链接矩形，只需关心左右上下四条边 */
function rectOf(left: number, top: number, width = 60, height = 20) {
  return { left, right: left + width, top, bottom: top + height };
}

describe("悬浮编辑器设置规整", () => {
  it("空值与旧数据回落到默认值", () => {
    expect(normalizeHoverSettings(null)).toEqual({
      width: HOVER_DEFAULT_WIDTH,
      height: HOVER_DEFAULT_HEIGHT,
      mode: "source",
      pinByDefault: false,
      autoFocus: false,
      closeDelay: HOVER_DEFAULT_DELAY,
      maxWindows: 3,
    });
  });

  it("越界数值夹到允许范围", () => {
    const low = normalizeHoverSettings({ width: 10, height: 10, closeDelay: 10, maxWindows: 0 });
    expect(low.width).toBe(HOVER_WIDTH_MIN);
    expect(low.height).toBe(HOVER_HEIGHT_MIN);
    expect(low.closeDelay).toBe(HOVER_DELAY_MIN);
    expect(low.maxWindows).toBe(1);

    const high = normalizeHoverSettings({
      width: 9999,
      height: 9999,
      closeDelay: 99999,
      maxWindows: 99,
    });
    expect(high.width).toBe(HOVER_WIDTH_MAX);
    expect(high.height).toBe(HOVER_HEIGHT_MAX);
    expect(high.closeDelay).toBe(HOVER_DELAY_MAX);
    expect(high.maxWindows).toBe(HOVER_WINDOWS_MAX);
  });

  it("非数值与非法模式回落到默认", () => {
    const settings = normalizeHoverSettings({
      width: "abc",
      height: NaN,
      closeDelay: "",
      mode: "reading",
      pinByDefault: "yes",
      autoFocus: true,
    });
    expect(settings.width).toBe(HOVER_DEFAULT_WIDTH);
    expect(settings.height).toBe(HOVER_DEFAULT_HEIGHT);
    expect(settings.closeDelay).toBe(HOVER_DEFAULT_DELAY);
    expect(settings.mode).toBe("source");
    // 只认严格的 true，字符串 "yes" 不算开启
    expect(settings.pinByDefault).toBe(false);
    expect(settings.autoFocus).toBe(true);
  });

  it("打开模式只接受 source / preview", () => {
    expect(normalizeHoverOpenMode("preview")).toBe("preview");
    expect(normalizeHoverOpenMode("source")).toBe("source");
    expect(normalizeHoverOpenMode("split")).toBe("source");
    expect(normalizeHoverOpenMode(undefined)).toBe("source");
  });

  it("数值会取整，小数不残留", () => {
    const settings = normalizeHoverSettings({ width: 500.6, height: 400.4, closeDelay: 300.9 });
    expect(settings.width).toBe(501);
    expect(settings.height).toBe(400);
    expect(settings.closeDelay).toBe(301);
  });
});

describe("悬浮窗定位", () => {
  const viewport = { width: 1200, height: 800 };

  it("默认放在链接右侧并与顶部对齐", () => {
    expect(
      placeHoverWindow({
        target: rectOf(100, 120),
        size: { width: 400, height: 300 },
        viewport,
      }),
    ).toEqual({ left: 172, top: 120 });
  });

  it("右侧放不下时翻到链接左侧", () => {
    expect(
      placeHoverWindow({
        target: rectOf(600, 100),
        size: { width: 400, height: 300 },
        viewport: { width: 1000, height: 800 },
      }),
    ).toEqual({ left: 188, top: 100 });
  });

  it("两侧都放不下时夹进视口，右侧仍留 8px", () => {
    expect(
      placeHoverWindow({
        target: rectOf(200, 80),
        size: { width: 400, height: 300 },
        viewport: { width: 500, height: 800 },
      }),
    ).toEqual({ left: 92, top: 80 });
  });

  it("多个窗口按序号向下错开", () => {
    expect(
      placeHoverWindow({
        target: rectOf(100, 100),
        size: { width: 400, height: 300 },
        viewport,
        index: 2,
      }).top,
    ).toBe(148);
  });

  it("靠近视口底部时上移，不超出可视范围", () => {
    expect(
      placeHoverWindow({
        target: rectOf(100, 700),
        size: { width: 400, height: 300 },
        viewport,
      }).top,
    ).toBe(492);
  });

  it("窗口比视口还高时固定在顶部 8px", () => {
    expect(
      placeHoverWindow({
        target: rectOf(100, 200),
        size: { width: 400, height: 900 },
        viewport,
      }).top,
    ).toBe(8);
  });

  it("负的窗口序号按 0 处理", () => {
    expect(
      placeHoverWindow({
        target: rectOf(100, 200),
        size: { width: 400, height: 300 },
        viewport,
        index: -3,
      }).top,
    ).toBe(200);
  });
});
