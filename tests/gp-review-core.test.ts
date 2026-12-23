import { describe, expect, it } from "vitest";
import {
  deleteReviewEntry,
  ensureReviewTemplate,
  getEntryFieldValue,
  listReviewEntries,
  moveReviewEntry,
  parseGpDataSource,
  parseReviewDocument,
  renderReviewDocument,
  setEntryFieldValue,
  upsertReviewEntry,
} from "../src/features/gp-review/core";

const DATA_SOURCE = `# 20261223GP日复盘数据源

| 左列 | 类型 |
| --- | --- |
| 机构热度 | 枚举 |
| | 红 |
| | 黄 |
| | 绿 |
| 龙虎榜情况 | 枚举 |
| | 振幅 |
| | 涨幅 |
| 说明 | 文本 |
`;

/** 真实 Vault 里的 3 列写法：选项写在第 3 列 */
const DATA_SOURCE_THREE_COLUMNS = `# 20261223GP日复盘数据源

| 左列    | 类型  |     |
| ----- | --- | --- |
| 机构热度  | 枚举  |     |
|       |     | 红   |
|       |     | 黄   |
|       |     | 绿   |
| 龙虎榜情况 | 枚举  |     |
|       |     | 振幅  |
|       |     | 涨幅  |
| 说明    | 文本  |     |
`;

const TARGET = `# 候选

## 甲股

- 机构热度：红
- 说明：首次观察

## 乙股

- 机构热度：黄

# 持有中

## 丙股

- 机构热度：绿
- 说明：继续跟踪

# 归档
`;

describe("GP复盘 · 数据源解析", () => {
  it("按截图表格解析枚举选项与文本字段", () => {
    const ds = parseGpDataSource(DATA_SOURCE);
    expect(ds.title).toBe("20261223GP日复盘数据源");
    expect(ds.fields).toEqual([
      { label: "机构热度", type: "enum", options: ["红", "黄", "绿"] },
      { label: "龙虎榜情况", type: "enum", options: ["振幅", "涨幅"] },
      { label: "说明", type: "text", options: [] },
    ]);
  });

  it("兼容 3 列数据源：左列留空时从类型列之后收集枚举选项", () => {
    expect(parseGpDataSource(DATA_SOURCE_THREE_COLUMNS).fields).toEqual([
      { label: "机构热度", type: "enum", options: ["红", "黄", "绿"] },
      { label: "龙虎榜情况", type: "enum", options: ["振幅", "涨幅"] },
      { label: "说明", type: "text", options: [] },
    ]);
  });

  it("缺表头 / 缺分隔行 / 枚举无选项都报错", () => {
    expect(() => parseGpDataSource("# 空")).toThrow(/找不到表头/);
    expect(() =>
      parseGpDataSource("| 左列 | 类型 |\n| 机构热度 | 枚举 |\n"),
    ).toThrow(/分隔行/);
    expect(() =>
      parseGpDataSource("| 左列 | 类型 |\n| --- | --- |\n| 机构热度 | 枚举 |\n"),
    ).toThrow(/没有列出选项/);
  });
});

describe("GP复盘 · 目标文件解析与渲染", () => {
  it("解析三个状态区块与股票字段", () => {
    const doc = parseReviewDocument(TARGET);
    expect(doc.sections.map((section) => section.heading)).toEqual(["候选", "持有中", "归档"]);
    expect(doc.sections[0].status).toBe("候选");
    expect(doc.sections[0].entries.map((entry) => entry.name)).toEqual(["甲股", "乙股"]);
    expect(getEntryFieldValue(doc.sections[0].entries[0], "机构热度")).toBe("红");
    expect(getEntryFieldValue(doc.sections[0].entries[0], "说明")).toBe("首次观察");
    const entries = listReviewEntries(doc, parseGpDataSource(DATA_SOURCE).fields);
    expect(entries).toHaveLength(3);
    expect(entries[2]).toEqual({
      name: "丙股",
      status: "持有中",
      fields: { 机构热度: "绿", 龙虎榜情况: "", 说明: "继续跟踪" },
    });
  });

  it("空文件补齐三个一级标题，渲染后往返不丢内容", () => {
    const doc = ensureReviewTemplate("");
    expect(renderReviewDocument(doc)).toBe("# 候选\n\n# 持有中\n\n# 归档\n");
    const rendered = renderReviewDocument(parseReviewDocument(TARGET));
    expect(rendered).toBe(TARGET);
  });

  it("多行缩进续行作为同一个字段值读写", () => {
    const lines = setEntryFieldValue([], "说明", "第一行\n第二行");
    expect(lines).toEqual(["- 说明：第一行", "  第二行"]);
    expect(getEntryFieldValue({ name: "甲股", lines }, "说明")).toBe("第一行\n第二行");
    expect(setEntryFieldValue(lines, "说明", "")).toEqual([]);
  });

  it("状态切换把整个 H2 小节搬到目标一级标题下", () => {
    const doc = parseReviewDocument(TARGET);
    const moved = moveReviewEntry(doc, "甲股", "持有中");
    const rendered = renderReviewDocument(moved);
    expect(rendered).toContain("# 候选\n\n## 乙股");
    expect(rendered).toContain("# 持有中\n\n## 丙股");
    expect(rendered).toContain("## 甲股\n\n- 机构热度：红\n- 说明：首次观察");
    // 原文档未被就地改写
    expect(renderReviewDocument(doc)).toBe(TARGET);
  });

  it("新增 / 更新条目按数据源字段顺序写入，清空字段则删掉对应行", () => {
    const doc = parseReviewDocument(renderReviewDocument(ensureReviewTemplate("")));
    const fields = parseGpDataSource(DATA_SOURCE).fields;
    let next = upsertReviewEntry(doc, {
      status: "候选",
      name: "新股",
      values: { 机构热度: "红", 说明: "观察", 龙虎榜情况: "振幅" },
      fields,
    });
    expect(renderReviewDocument(next)).toContain(
      "## 新股\n\n- 机构热度：红\n- 龙虎榜情况：振幅\n- 说明：观察",
    );
    next = upsertReviewEntry(next, {
      status: "持有中",
      name: "新股",
      values: { 机构热度: "绿", 说明: "", 龙虎榜情况: "" },
      fields,
    });
    const rendered = renderReviewDocument(next);
    expect(rendered).toContain("# 候选\n\n# 持有中\n\n## 新股\n\n- 机构热度：绿");
    expect(rendered).not.toContain("说明：观察");
  });

  it("重命名条目时保留小节内容与状态", () => {
    const doc = parseReviewDocument(TARGET);
    const renamed = upsertReviewEntry(doc, {
      status: "持有中",
      name: "甲股（改名）",
      previousName: "甲股",
      values: { 机构热度: "红", 说明: "首次观察" },
    });
    const rendered = renderReviewDocument(renamed);
    expect(rendered).toContain("# 持有中\n\n## 丙股");
    expect(rendered).toContain("## 甲股（改名）\n\n- 机构热度：红\n- 说明：首次观察");
  });

  it("删除条目只删对应小节", () => {
    const doc = parseReviewDocument(TARGET);
    const rendered = renderReviewDocument(deleteReviewEntry(doc, "乙股"));
    expect(rendered).not.toContain("## 乙股");
    expect(rendered).toContain("## 甲股");
    expect(rendered).toContain("## 丙股");
  });
});
