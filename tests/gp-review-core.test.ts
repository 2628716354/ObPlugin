import { describe, expect, it } from "vitest";
import {
  deleteReviewEntry,
  deleteReviewRecord,
  ensureReviewTemplate,
  formatGpDate,
  getEntryFieldValue,
  getRecordFieldValue,
  isGpDate,
  listReviewEntries,
  migrateLegacyReviewEntries,
  moveReviewEntry,
  parseGpDataSource,
  parseReviewDocument,
  renderReviewDocument,
  setEntryFieldValue,
  upsertReviewRecord,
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

/** 旧格式（无日期小节）：字段直接写在 ## 股票下 */
const LEGACY_TARGET = `# 候选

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

/** 新格式：每只股票下按日期分记录 */
const DAILY_TARGET = `# 候选

## 甲股

### 2026-12-23
- 机构热度：红
- 说明：放量

### 2026-12-22
- 机构热度：黄
- 说明：观察

# 持有中

## 丙股

### 2026-12-23
- 机构热度：绿

# 归档
`;

const FIELDS = parseGpDataSource(DATA_SOURCE).fields;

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

describe("GP复盘 · 日期工具", () => {
  it("校验 YYYY-MM-DD 与真实日历日期", () => {
    expect(isGpDate("2026-12-23")).toBe(true);
    expect(isGpDate("2026-02-30")).toBe(false);
    expect(isGpDate("2026-2-3")).toBe(false);
    expect(isGpDate("")).toBe(false);
  });

  it("格式化本地日期不跨日", () => {
    expect(formatGpDate(new Date(2026, 11, 23, 0, 30))).toBe("2026-12-23");
    expect(formatGpDate(new Date(2026, 0, 1, 23, 59))).toBe("2026-01-01");
  });
});

describe("GP复盘 · 目标文件解析与渲染", () => {
  it("旧格式解析：字段留在 legacyFields，records 为空", () => {
    const doc = parseReviewDocument(LEGACY_TARGET);
    expect(doc.sections.map((section) => section.heading)).toEqual(["候选", "持有中", "归档"]);
    expect(doc.sections[0].status).toBe("候选");
    expect(doc.sections[0].entries.map((entry) => entry.name)).toEqual(["甲股", "乙股"]);
    expect(getEntryFieldValue(doc.sections[0].entries[0], "机构热度")).toBe("红");
    expect(getEntryFieldValue(doc.sections[0].entries[0], "说明")).toBe("首次观察");
    const entries = listReviewEntries(doc, FIELDS);
    expect(entries).toHaveLength(3);
    expect(entries[2].legacyFields).toEqual({ 机构热度: "绿", 龙虎榜情况: "", 说明: "继续跟踪" });
  });

  it("旧格式渲染往返不丢内容", () => {
    const rendered = renderReviewDocument(parseReviewDocument(LEGACY_TARGET));
    expect(rendered).toBe(LEGACY_TARGET);
  });

  it("新格式解析：按 ### 日期切出每日记录并保留手写行", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    const first = doc.sections[0].entries[0];
    expect(first.name).toBe("甲股");
    expect(first.records.map((record) => record.date)).toEqual(["2026-12-23", "2026-12-22"]);
    expect(getRecordFieldValue(first.records[0], "机构热度")).toBe("红");
    expect(getRecordFieldValue(first.records[1], "说明")).toBe("观察");
    const views = listReviewEntries(doc, FIELDS);
    expect(views[0].records).toEqual([
      { date: "2026-12-23", fields: { 机构热度: "红", 龙虎榜情况: "", 说明: "放量" } },
      { date: "2026-12-22", fields: { 机构热度: "黄", 龙虎榜情况: "", 说明: "观察" } },
    ]);
    expect(renderReviewDocument(doc)).toBe(DAILY_TARGET);
  });

  it("非日期 H3 与手写备注原样保留", () => {
    const content = `# 候选

## 甲股

手写备注

### 2026-12-23
- 机构热度：红

#### 小标题
- 备注：保留

# 持有中

# 归档
`;
    const doc = parseReviewDocument(content);
    expect(renderReviewDocument(doc)).toBe(content);
  });

  it("空文件补齐三个一级标题", () => {
    const doc = ensureReviewTemplate("");
    expect(renderReviewDocument(doc)).toBe("# 候选\n\n# 持有中\n\n# 归档\n");
  });

  it("多行缩进续行作为同一个字段值读写", () => {
    const lines = setEntryFieldValue([], "说明", "第一行\n第二行");
    expect(lines).toEqual(["- 说明：第一行", "  第二行"]);
    expect(getEntryFieldValue({ lines }, "说明")).toBe("第一行\n第二行");
    expect(setEntryFieldValue(lines, "说明", "")).toEqual([]);
  });
});

describe("GP复盘 · 每日记录读写", () => {
  it("新增股票：创建 ## 股票 与指定日期的 ### 记录，字段按数据源顺序", () => {
    const doc = parseReviewDocument(renderReviewDocument(ensureReviewTemplate("")));
    const next = upsertReviewRecord(doc, {
      status: "候选",
      name: "新股",
      date: "2026-12-23",
      values: { 说明: "观察", 机构热度: "红", 龙虎榜情况: "振幅" },
      fields: FIELDS,
    });
    expect(renderReviewDocument(next)).toContain(
      "# 候选\n\n## 新股\n\n### 2026-12-23\n- 机构热度：红\n- 龙虎榜情况：振幅\n- 说明：观察",
    );
  });

  it("同一只股票追加第二天记录：旧记录保留，新日期排前面", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    const next = upsertReviewRecord(doc, {
      status: "候选",
      name: "甲股",
      date: "2026-12-24",
      values: { 机构热度: "绿", 说明: "回落" },
      fields: FIELDS,
    });
    const entry = next.sections[0].entries[0];
    expect(entry.records.map((record) => record.date)).toEqual([
      "2026-12-24",
      "2026-12-23",
      "2026-12-22",
    ]);
    const rendered = renderReviewDocument(next);
    expect(rendered).toContain("### 2026-12-24\n- 机构热度：绿\n- 说明：回落");
    expect(rendered).toContain("### 2026-12-23\n- 机构热度：红\n- 说明：放量");
    expect(rendered).toContain("### 2026-12-22\n- 机构热度：黄\n- 说明：观察");
  });

  it("修改某天记录只改当天，不清空其它日期；清空字段会删对应行", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    const next = upsertReviewRecord(doc, {
      status: "候选",
      name: "甲股",
      date: "2026-12-22",
      values: { 机构热度: "绿", 龙虎榜情况: "涨幅", 说明: "" },
      fields: FIELDS,
    });
    const entry = next.sections[0].entries[0];
    expect(entry.records.map((record) => record.date)).toEqual(["2026-12-23", "2026-12-22"]);
    expect(getRecordFieldValue(entry.records[0], "说明")).toBe("放量");
    expect(getRecordFieldValue(entry.records[1], "机构热度")).toBe("绿");
    expect(getRecordFieldValue(entry.records[1], "龙虎榜情况")).toBe("涨幅");
    expect(getRecordFieldValue(entry.records[1], "说明")).toBe("");
  });

  it("非法日期或空名称报错", () => {
    const doc = ensureReviewTemplate("");
    expect(() =>
      upsertReviewRecord(doc, {
        status: "候选",
        name: "甲股",
        date: "2026-13-01",
        values: {},
      }),
    ).toThrow(/日期/);
    expect(() =>
      upsertReviewRecord(doc, { status: "候选", name: " ", date: "2026-12-23", values: {} }),
    ).toThrow(/不能为空/);
  });

  it("重命名保留全部日期记录与状态", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    const renamed = upsertReviewRecord(doc, {
      status: "候选",
      name: "甲股（改名）",
      previousName: "甲股",
      date: "2026-12-23",
      values: { 机构热度: "红", 说明: "放量" },
      fields: FIELDS,
    });
    const entry = renamed.sections[0].entries[0];
    expect(entry.name).toBe("甲股（改名）");
    expect(entry.records.map((record) => record.date)).toEqual(["2026-12-23", "2026-12-22"]);
  });

  it("状态切换整块搬移，含全部日期记录", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    const moved = renderReviewDocument(moveReviewEntry(doc, "甲股", "持有中"));
    expect(moved).toContain("# 候选\n\n# 持有中\n\n## 丙股");
    expect(moved).toContain(
      "## 甲股\n\n### 2026-12-23\n- 机构热度：红\n- 说明：放量\n\n### 2026-12-22",
    );
    // 原文档未被就地改写
    expect(renderReviewDocument(doc)).toBe(DAILY_TARGET);
  });

  it("删除某日记录只删当天；删除股票删整块含全部日期", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    const withoutDay = deleteReviewRecord(doc, "甲股", "2026-12-22");
    expect(renderReviewDocument(withoutDay)).toContain(
      "## 甲股\n\n### 2026-12-23\n- 机构热度：红\n- 说明：放量",
    );
    expect(renderReviewDocument(withoutDay)).not.toContain("2026-12-22");
    expect(renderReviewDocument(withoutDay)).toContain("# 持有中");
    expect(deleteReviewRecord(doc, "甲股", "2099-01-01")).toBe(doc);
    expect(renderReviewDocument(deleteReviewEntry(doc, "甲股"))).not.toContain("## 甲股");
  });
});

describe("GP复盘 · 旧格式迁移", () => {
  it("把 ## 下直接写的字段迁到 fallbackDate 的记录，手写备注留在原处", () => {
    const doc = parseReviewDocument(`# 候选

## 甲股
- 机构热度：红
- 说明：首次观察
手写备注

# 持有中

# 归档
`);
    const migrated = migrateLegacyReviewEntries(doc, FIELDS, "2026-12-23");
    const entry = migrated.sections[0].entries[0];
    expect(entry.records).toEqual([
      { date: "2026-12-23", lines: ["- 机构热度：红", "- 说明：首次观察"] },
    ]);
    expect(entry.lines.join("\n")).toContain("手写备注");
    expect(entry.lines.join("\n")).not.toContain("机构热度");
    const rendered = renderReviewDocument(migrated);
    expect(rendered).toContain("### 2026-12-23\n- 机构热度：红\n- 说明：首次观察");
  });

  it("已有日期记录的股票不再迁移；没有字段的股票原样保留", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    expect(migrateLegacyReviewEntries(doc, FIELDS, "2026-12-23")).toBe(doc);
    const noFields = parseReviewDocument(LEGACY_TARGET);
    expect(migrateLegacyReviewEntries(noFields, [], "2026-12-23")).toBe(noFields);
  });
});
