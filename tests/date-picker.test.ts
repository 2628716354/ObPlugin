import { describe, expect, it } from "vitest";
import {
  buildMonthDays,
  formatIsoDate,
  isIsoDate,
  parseIsoDate,
} from "../src/core/ui/date-picker";

describe("自研日期组件 · 日期工具", () => {
  it("校验并解析 YYYY-MM-DD", () => {
    expect(isIsoDate("2026-12-23")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-2-3")).toBe(false);
    expect(parseIsoDate("2026-12-23")).toEqual({ year: 2026, month: 11, day: 23 });
    expect(parseIsoDate("bad")).toBeNull();
  });

  it("格式化本地日期不跨日", () => {
    expect(formatIsoDate(2026, 11, 23)).toBe("2026-12-23");
    expect(formatIsoDate(2026, 0, 1)).toBe("2026-01-01");
  });

  it("月历周一开头、补齐整周，前后日期自动串月", () => {
    // 2026-12-01 是周二 → 前面补 1 天（11-30）
    const days = buildMonthDays(2026, 11);
    expect(days.length % 7).toBe(0);
    expect(days[0]).toEqual({ date: "2026-11-30", day: 30, inMonth: false });
    expect(days[1]).toEqual({ date: "2026-12-01", day: 1, inMonth: true });
    expect(days.filter((day) => day.inMonth)).toHaveLength(31);
    expect(days[days.length - 1]?.inMonth).toBe(false);
  });

  it("闰年 2 月有 29 天", () => {
    const days = buildMonthDays(2028, 1).filter((day) => day.inMonth);
    expect(days).toHaveLength(29);
  });
});
