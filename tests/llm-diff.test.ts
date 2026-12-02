import { describe, expect, it } from "vitest";
import { diffLines, diffStat, formatDiff } from "../src/features/wiki/llm/diff";

describe("行级 diff", () => {
  it("完全相同返回空", () => {
    expect(diffLines("a\nb", "a\nb")).toEqual([]);
  });

  it("单行替换包含上下文", () => {
    const hunks = diffLines("a\nb\nc", "a\nx\nc");
    expect(hunks).toHaveLength(1);
    expect(hunks[0].oldLines).toBe(3);
    expect(hunks[0].newLines).toBe(3);
    expect(hunks[0].lines.map((line) => line.kind)).toEqual([
      "context",
      "delete",
      "add",
      "context",
    ]);
  });

  it("末尾新增", () => {
    const hunks = diffLines("a", "a\nb");
    const kinds = hunks.flatMap((hunk) => hunk.lines.map((line) => line.kind));
    expect(kinds).toContain("add");
    expect(diffStat(hunks).added).toBe(1);
    expect(diffStat(hunks).removed).toBe(0);
  });

  it("纯删除", () => {
    const hunks = diffLines("a\nb", "a");
    expect(diffStat(hunks)).toEqual({ added: 0, removed: 1 });
  });

  it("格式化输出 unified 头部", () => {
    const text = formatDiff(diffLines("a\nb", "a\nc"));
    expect(text).toContain("@@ -");
    expect(text).toContain("-b");
    expect(text).toContain("+c");
  });

  it("规范化 CRLF", () => {
    expect(diffLines("a\r\nb", "a\nb")).toEqual([]);
  });
});
