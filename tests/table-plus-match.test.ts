import { describe, expect, it } from "vitest";
import { headerMatches, normalizeCellText, pickSourceTable } from "../src/features/table-plus/core/match";
import { locateAllTables } from "../src/features/table-plus/core/source";

/** 用真实源码解析出 SourceTable，避免手搓结构体 */
function tablesOf(source: string) {
  return locateAllTables(source);
}

const TWO_SAME_HEADER = ["| 名称 | 值 |", "| --- | --- |", "| a | 1 |", "", "| 名称 | 值 |", "| --- | --- |", "| b | 2 |"].join("\n");

const DISTINCT = [
  "| 名称 | 值 |",
  "| --- | --- |",
  "| a | 1 |",
  "",
  "| 城市 | 人口 |",
  "| --- | --- |",
  "| 北京 | 2189 |",
].join("\n");

describe("模拟渲染后的单元格文本比对", () => {
  it("去掉行内标记、链接地址与空白", () => {
    expect(normalizeCellText("**名称**")).toBe("名称");
    expect(normalizeCellText("`code`")).toBe("code");
    expect(normalizeCellText("[文档](https://example.com/a)")).toBe("文档");
    expect(normalizeCellText("  多 个 空 格 ")).toBe("多个空格");
  });

  it("表头一致才认；列数不同直接否掉", () => {
    const [table] = tablesOf(DISTINCT);
    expect(headerMatches(table, ["名称", "值"])).toBe(true);
    expect(headerMatches(table, ["名称"])).toBe(false);
    expect(headerMatches(table, ["城市", "人口"])).toBe(false);
  });

  it("源码里的加粗 / 链接表头和渲染后的纯文本等价", () => {
    const [table] = tablesOf(["| **名称** | [值](https://a.b) |", "| --- | --- |", "| a | 1 |"].join("\n"));
    expect(headerMatches(table, ["名称", "值"])).toBe(true);
  });
});

describe("把编辑器里的表格对到源码表格", () => {
  it("按行号挑出表头相同的正确那张", () => {
    const tables = tablesOf(TWO_SAME_HEADER);
    expect(tables).toHaveLength(2);
    expect(pickSourceTable(tables, ["名称", "值"], [5])).toBe(tables[1]);
    expect(pickSourceTable(tables, ["名称", "值"], [1])).toBe(tables[0]);
  });

  it("部件位置落在表格外 1 行：唯一最近才认，并列最近不猜", () => {
    const tables = tablesOf(TWO_SAME_HEADER);
    // 第 3 行是两张表之间的空行，与两边都只差 1 行 → 并列，放弃
    expect(pickSourceTable(tables, ["名称", "值"], [3])).toBeNull();
    // 第 -1 行（越界）直接跳过
    expect(pickSourceTable(tables, ["名称", "值"], [-1])).toBeNull();
    // 表格行内则稳定命中对应那张
    expect(pickSourceTable(tables, ["名称", "值"], [1])).toBe(tables[0]);
    expect(pickSourceTable(tables, ["名称", "值"], [6])).toBe(tables[1]);
  });

  it("表头不同时换成对应的那张", () => {
    const tables = tablesOf(DISTINCT);
    expect(pickSourceTable(tables, ["城市", "人口"], [5])).toBe(tables[1]);
    expect(pickSourceTable(tables, ["不存在的表头"], [5])).toBeNull();
  });

  it("没有行号且表头重复时不猜，返回 null", () => {
    const tables = tablesOf(TWO_SAME_HEADER);
    expect(pickSourceTable(tables, ["名称", "值"], [])).toBeNull();
    // 行号落在两张表之外也不猜
    expect(pickSourceTable(tables, ["名称", "值"], [42])).toBeNull();
  });

  it("没有行号但表头唯一时可以直接命中", () => {
    const tables = tablesOf(DISTINCT);
    expect(pickSourceTable(tables, ["城市", "人口"], [])).toBe(tables[1]);
  });

  it("空表头 / 空源码不出错", () => {
    expect(pickSourceTable([], ["名称"], [0])).toBeNull();
    expect(pickSourceTable(tablesOf(DISTINCT), [], [0])).toBeNull();
  });
});
