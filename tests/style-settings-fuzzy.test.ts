import { describe, expect, it } from "vitest";
import { fuzzyMatches, fuzzyScore } from "../src/features/style-settings/core/fuzzy";

describe("fuzzyScore", () => {
  it("完全相等得 0，连续子串得分高于零散子序列", () => {
    expect(fuzzyScore("accent", "accent")).toBe(0);
    expect(fuzzyScore("accent", "强调色 accent 颜色")).toBeGreaterThan(
      fuzzyScore("accent", "a c c e n t"),
    );
  });

  it("大小写不敏感，中英文都能匹配", () => {
    expect(fuzzyMatches("ACCENT", "强调色 accent")).toBe(true);
    expect(fuzzyMatches("背景", "背景 · 文字 · 侧栏等")).toBe(true);
    expect(fuzzyMatches("字号", "正文宽度")).toBe(false);
  });

  it("字符顺序不符时返回 -Infinity", () => {
    expect(fuzzyScore("abc", "cba")).toBe(Number.NEGATIVE_INFINITY);
    expect(fuzzyMatches("zzz", "强调色")).toBe(false);
  });

  it("空查询匹配所有文本", () => {
    expect(fuzzyScore("", "任意文本")).toBe(0);
    expect(fuzzyMatches("", "任意文本")).toBe(true);
  });
});
