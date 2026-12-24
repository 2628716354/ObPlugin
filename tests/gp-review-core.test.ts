import { describe, expect, it } from "vitest";
import {
  addReviewEntry,
  addReviewRecord,
  appendReviewEntryLines,
  appendReviewRecordRevision,
  effectiveRecordFields,
  deleteReviewEntry,
  deleteReviewRecord,
  ensureReviewTemplate,
  entryOpenedTime,
  formatGpDate,
  formatGpDateTime,
  gpWeekdayLabel,
  hasReviewEntryScreenshot,
  getEntryFieldValue,
  getRecordFieldValue,
  isGpDate,
  listReviewEntries,
  migrateLegacyReviewEntries,
  moveReviewEntry,
  normalizeGpScreenshotWidths,
  parseGpDataSource,
  parseGpRecordTime,
  parseReviewDocument,
  recordClockPart,
  recordDatePart,
  renderReviewDocument,
  resolveActionField,
  resolveGpFieldSpan,
  sortEntryViewsForDisplay,
  resolveRecordTime,
  sortReviewEntriesByOpenTime,
  syncGpRecordColumns,
  setEntryFieldValue,
  updateReviewRecord,
  withGpImageWidth,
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

/** 带「宽度」列的数据源：选项写在类型列，宽度列为百分比 */
const DATA_SOURCE_WITH_WIDTH = `# 20261223GP日复盘数据源

| 左列 | 类型 | 宽度 |
| --- | --- | --- |
| 预期动作 | 枚举 | 100% |
|  | 建仓 |  |
|  | 做T |  |
|  | 跑路 |  |
| 机构热度 | 枚举 | 50% |
|  | 红 |  |
|  | 黄 |  |
|  | 绿 |  |
| 龙虎榜情况 | 枚举 | 50% |
|  | 日-换手率20% |  |
|  | 日-振幅15% |  |
|  | 日-涨幅偏离指数±7% |  |
| 说明 | 文本 | 100% |
`;

/** 带「ID」列的真实数据源：ID 固定、左列是可改的展示别名 */
const DATA_SOURCE_WITH_ID = `# 20261223GP日复盘数据源

| ID | 左列 | 类型 | 宽度 |
| --- | --- | --- | --- |
| action | 预期动作 | 枚举 | 100% |
|  |  | 建仓 |  |
|  |  | 做T |  |
|  |  | 跑路 |  |
| heat | 今-机构热度 | 枚举 | 50% |
|  |  | 红 |  |
|  |  | 黄 |  |
|  |  | 绿 |  |
| winnersList | 昨-龙虎榜情况 | 枚举 | 50% |
|  |  | 未上榜 |  |
|  |  | 日-换手率20% |  |
| explain | 说明 | 文本 | 100% |
`;

/** 旧格式（无时间记录）：字段直接写在 ## 股票下 */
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

/** 上一版每日表格：表头「日期」，一行一天 */
const DAILY_TARGET = `# 候选

## 甲股

| 日期 | 机构热度 | 龙虎榜情况 | 说明 |
| --- | --- | --- | --- |
| 2026-12-22 | 黄 |  | 观察 |
| 2026-12-23 | 红 |  | 放量 |

# 持有中

## 丙股

| 日期 | 机构热度 | 龙虎榜情况 | 说明 |
| --- | --- | --- | --- |
| 2026-12-23 | 绿 |  |  |

# 归档
`;

/** 新版时间流水表格：同一只股票同一天可多条，按时间正序（最新在最下面） */
const TIMELINE_TARGET = `# 候选

## 甲股

| 时间 | 机构热度 | 龙虎榜情况 | 说明 |
| --- | --- | --- | --- |
| 2026-12-22 09:02 | 黄 |  | 观察 |
| 2026-12-23 09:05 | 红 | 振幅 | 早盘冲高卖一半 |
| 2026-12-23 18:10 |  |  | 尾盘接回做T |

# 持有中

## 丙股

| 时间 | 机构热度 | 龙虎榜情况 | 说明 |
| --- | --- | --- | --- |
| 2026-12-23 09:01 | 绿 |  |  |

# 归档
`;

/** 上一版格式：`### YYYY-MM-DD` 小节下写 `- 字段：值`，解析后统一输出时间表格 */
const PREVIOUS_DAILY_TARGET = `# 候选

## 甲股

### 2026-12-22
- 机构热度：黄
- 说明：观察

### 2026-12-23
- 机构热度：红
- 说明：放量

# 持有中

# 归档
`;

const FIELDS = parseGpDataSource(DATA_SOURCE).fields;

function emptyDoc() {
  return parseReviewDocument(renderReviewDocument(ensureReviewTemplate("")));
}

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

  it("解析可选「宽度」列百分比，并支持缺省宽度回退枚举 50 / 文本 100", () => {
    expect(parseGpDataSource(DATA_SOURCE_WITH_WIDTH).fields).toEqual([
      { label: "预期动作", type: "enum", options: ["建仓", "做T", "跑路"], width: 100 },
      { label: "机构热度", type: "enum", options: ["红", "黄", "绿"], width: 50 },
      {
        label: "龙虎榜情况",
        type: "enum",
        options: ["日-换手率20%", "日-振幅15%", "日-涨幅偏离指数±7%"],
        width: 50,
      },
      { label: "说明", type: "text", options: [], width: 100 },
    ]);
    const blankWidth = parseGpDataSource(
      "| 左列 | 类型 | 宽度 |\n| --- | --- | --- |\n| 机构热度 | 枚举 |  |\n|  | 红 |  |\n| 说明 | 文本 |  |\n",
    );
    expect(blankWidth.fields).toEqual([
      { label: "机构热度", type: "enum", options: ["红"] },
      { label: "说明", type: "text", options: [] },
    ]);
    expect(blankWidth.fields.map((field) => resolveGpFieldSpan(field))).toEqual([50, 100]);
    expect(resolveGpFieldSpan({ type: "enum", width: 100 })).toBe(100);
    expect(resolveGpFieldSpan({ type: "text", width: 33.3 })).toBe(33);
    expect(resolveGpFieldSpan({ type: "enum" })).toBe(50);
  });

  it("宽度列写法非法或越界时报错", () => {
    expect(() =>
      parseGpDataSource(
        "| 左列 | 类型 | 宽度 |\n| --- | --- | --- |\n| 机构热度 | 枚举 | 半宽 |\n|  | 红 |  |\n",
      ),
    ).toThrow(/宽度应填百分比/);
    expect(() =>
      parseGpDataSource(
        "| 左列 | 类型 | 宽度 |\n| --- | --- | --- |\n| 机构热度 | 枚举 | 150% |\n|  | 红 |  |\n",
      ),
    ).toThrow(/1%–100%/);
  });

  it("解析「ID」列作为字段唯一标识，不影响枚举选项与宽度", () => {
    expect(parseGpDataSource(DATA_SOURCE_WITH_ID).fields).toEqual([
      {
        id: "action",
        label: "预期动作",
        type: "enum",
        options: ["建仓", "做T", "跑路"],
        width: 100,
      },
      { id: "heat", label: "今-机构热度", type: "enum", options: ["红", "黄", "绿"], width: 50 },
      {
        id: "winnersList",
        label: "昨-龙虎榜情况",
        type: "enum",
        options: ["未上榜", "日-换手率20%"],
        width: 50,
      },
      { id: "explain", label: "说明", type: "text", options: [], width: 100 },
    ]);
  });

  it("ID 重复时报错", () => {
    expect(() =>
      parseGpDataSource(
        "| ID | 左列 | 类型 |\n| --- | --- | --- |\n| heat | 今-机构热度 | 枚举 |\n|  |  | 红 |\n| heat | 机构热度 | 枚举 |\n|  |  | 绿 |\n",
      ),
    ).toThrow(/ID「heat」重复/);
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

describe("GP复盘 · 日期时间工具", () => {
  it("校验 YYYY-MM-DD 与真实日历日期", () => {
    expect(isGpDate("2026-12-23")).toBe(true);
    expect(isGpDate("2026-02-30")).toBe(false);
    expect(isGpDate("2026-2-3")).toBe(false);
    expect(isGpDate("")).toBe(false);
  });

  it("格式化本地日期与时间不跨日", () => {
    expect(formatGpDate(new Date(2026, 11, 23, 0, 30))).toBe("2026-12-23");
    expect(formatGpDate(new Date(2026, 0, 1, 23, 59))).toBe("2026-01-01");
    expect(formatGpDateTime(new Date(2026, 11, 23, 9, 5))).toBe("2026-12-23 09:05");
    expect(formatGpDateTime(new Date(2026, 11, 23, 18, 10))).toBe("2026-12-23 18:10");
  });

  it("解析记录时间：兼容旧纯日期，拒绝越界时刻", () => {
    expect(parseGpRecordTime("2026-12-23 09:05")).toBe("2026-12-23 09:05");
    expect(parseGpRecordTime(" 2026-12-23   9:05 ")).toBeNull();
    expect(parseGpRecordTime("2026-12-23")).toBe("2026-12-23");
    expect(parseGpRecordTime("2026-12-23 24:00")).toBeNull();
    expect(parseGpRecordTime("2026-12-23 09:60")).toBeNull();
    expect(parseGpRecordTime("2026-13-01 09:00")).toBeNull();
    expect(parseGpRecordTime("2026-12-23 9:05")).toBeNull();
  });

  it("拆分记录日期与时刻；旧纯日期记录没有时刻", () => {
    expect(recordDatePart("2026-12-23 09:05")).toBe("2026-12-23");
    expect(recordClockPart("2026-12-23 09:05")).toBe("09:05");
    expect(recordDatePart("2026-12-23")).toBe("2026-12-23");
    expect(recordClockPart("2026-12-23")).toBe("");
  });

  it("同一分钟撞时间时顺延 1 分钟，可跨日", () => {
    const records = [{ time: "2026-12-23 09:05" }, { time: "2026-12-23 09:06" }];
    expect(resolveRecordTime(records, "2026-12-23 09:05")).toBe("2026-12-23 09:07");
    expect(resolveRecordTime([{ time: "2026-12-23 23:59" }], "2026-12-23 23:59")).toBe(
      "2026-12-24 00:00",
    );
    expect(resolveRecordTime([], "2026-12-23 09:05")).toBe("2026-12-23 09:05");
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

  it("上一版「日期」表头仍能解析，写回统一成「时间」表头且一行一条", () => {
    const doc = parseReviewDocument(DAILY_TARGET);
    const first = doc.sections[0].entries[0];
    expect(first.records.map((record) => record.time)).toEqual(["2026-12-22", "2026-12-23"]);
    expect(getRecordFieldValue(first.records[0], "机构热度")).toBe("黄");
    expect(getRecordFieldValue(first.records[1], "说明")).toBe("放量");
    expect(doc.recordColumns).toEqual(["机构热度", "龙虎榜情况", "说明"]);
    const views = listReviewEntries(doc, FIELDS);
    expect(views[0].records.map((record) => ({ time: record.time, fields: record.fields }))).toEqual([
      { time: "2026-12-22", fields: { 机构热度: "黄", 龙虎榜情况: "", 说明: "观察" } },
      { time: "2026-12-23", fields: { 机构热度: "红", 龙虎榜情况: "", 说明: "放量" } },
    ]);
    expect(renderReviewDocument(doc)).toBe(DAILY_TARGET.replaceAll("| 日期 |", "| 时间 |"));
  });

  it("时间流水表格：同一天多条、按时间正序（最新在最下面），解析渲染往返一致", () => {
    const doc = parseReviewDocument(TIMELINE_TARGET);
    const first = doc.sections[0].entries[0];
    expect(first.records.map((record) => record.time)).toEqual([
      "2026-12-22 09:02",
      "2026-12-23 09:05",
      "2026-12-23 18:10",
    ]);
    expect(renderReviewDocument(doc)).toBe(TIMELINE_TARGET);
  });

  it("上一版 ### 日期小节自动读成记录，渲染统一输出时间表格", () => {
    const doc = parseReviewDocument(PREVIOUS_DAILY_TARGET);
    const first = doc.sections[0].entries[0];
    expect(first.records).toEqual([
      { time: "2026-12-22", values: { 机构热度: "黄", 说明: "观察" } },
      { time: "2026-12-23", values: { 机构热度: "红", 说明: "放量" } },
    ]);
    expect(renderReviewDocument(doc)).toBe(`# 候选

## 甲股

| 时间 | 机构热度 | 说明 |
| --- | --- | --- |
| 2026-12-22 | 黄 | 观察 |
| 2026-12-23 | 红 | 放量 |

# 持有中

# 归档
`);
  });

  it("非法时间的表格行保留为手写行，不丢数据", () => {
    const content = `# 候选

## 甲股

| 时间 | 说明 |
| --- | --- |
| 坏时间 | 保留 |
| 2026-12-23 09:05 | 正常 |

# 持有中

# 归档
`;
    const doc = parseReviewDocument(content);
    const entry = doc.sections[0].entries[0];
    expect(entry.records).toEqual([{ time: "2026-12-23 09:05", values: { 说明: "正常" } }]);
    expect(entry.lines.join("\n")).toContain("| 坏时间 | 保留 |");
    const rendered = renderReviewDocument(doc);
    expect(rendered).toContain("| 坏时间 | 保留 |");
    expect(renderReviewDocument(parseReviewDocument(rendered))).toBe(rendered);
  });

  it("非日期 H3 与手写备注、旧记录里的额外字段都保留", () => {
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
    const rendered = renderReviewDocument(parseReviewDocument(content));
    expect(rendered).toBe(`# 候选

## 甲股

手写备注

#### 小标题

| 时间 | 机构热度 | 备注 |
| --- | --- | --- |
| 2026-12-23 | 红 | 保留 |

# 持有中

# 归档
`);
    expect(renderReviewDocument(parseReviewDocument(rendered))).toBe(rendered);
  });

  it("空文件补齐三个一级标题", () => {
    const doc = ensureReviewTemplate("");
    expect(renderReviewDocument(doc)).toBe("# 候选\n\n# 持有中\n\n# 归档\n");
  });

  it("多行缩进续行作为同一个旧字段值读写", () => {
    const lines = setEntryFieldValue([], "说明", "第一行\n第二行");
    expect(lines).toEqual(["- 说明：第一行", "  第二行"]);
    expect(getEntryFieldValue({ lines }, "说明")).toBe("第一行\n第二行");
    expect(setEntryFieldValue(lines, "说明", "")).toEqual([]);
  });
});

describe("GP复盘 · 时间流水读写", () => {
  it("新增股票并追加第一条流水：表头以「时间」开头，字段按数据源顺序", () => {
    const doc = emptyDoc();
    const next = addReviewRecord(doc, {
      status: "候选",
      name: "新股",
      time: "2026-12-23 09:05",
      values: { 说明: "观察", 机构热度: "红", 龙虎榜情况: "振幅" },
      fields: FIELDS,
    });
    expect(renderReviewDocument(next)).toContain(
      "## 新股\n\n| 时间 | 机构热度 | 龙虎榜情况 | 说明 |\n| --- | --- | --- | --- |\n| 2026-12-23 09:05 | 红 | 振幅 | 观察 |",
    );
  });

  it("同一只股票同一天可追加多条：不覆盖旧条，按时间正序（最新在最下面）", () => {
    const doc = emptyDoc();
    const afterMorning = addReviewRecord(doc, {
      status: "持有中",
      name: "甲股",
      time: "2026-12-23 09:05",
      values: { 机构热度: "红", 说明: "早盘冲高卖一半" },
      fields: FIELDS,
    });
    const afterEvening = addReviewRecord(afterMorning, {
      status: "持有中",
      name: "甲股",
      time: "2026-12-23 18:10",
      values: { 说明: "尾盘接回做T" },
      fields: FIELDS,
    });
    const entry = afterEvening.sections.find((section) => section.status === "持有中")!.entries[0];
    expect(entry.records.map((record) => record.time)).toEqual([
      "2026-12-23 09:05",
      "2026-12-23 18:10",
    ]);
    const rendered = renderReviewDocument(afterEvening);
    expect(rendered).toContain(
      "| 2026-12-23 09:05 | 红 |  | 早盘冲高卖一半 |\n| 2026-12-23 18:10 |  |  | 尾盘接回做T |",
    );
  });

  it("修改某一条记录不影响其它条；清空字段删除该值", () => {
    const doc = parseReviewDocument(TIMELINE_TARGET);
    const next = updateReviewRecord(doc, {
      name: "甲股",
      time: "2026-12-23 09:05",
      values: { 机构热度: "绿", 龙虎榜情况: "涨幅", 说明: "" },
      fields: FIELDS,
    });
    const entry = next.sections[0].entries[0];
    expect(entry.records.map((record) => record.time)).toEqual([
      "2026-12-22 09:02",
      "2026-12-23 09:05",
      "2026-12-23 18:10",
    ]);
    expect(getRecordFieldValue(entry.records[1], "机构热度")).toBe("绿");
    expect(getRecordFieldValue(entry.records[1], "龙虎榜情况")).toBe("涨幅");
    expect(getRecordFieldValue(entry.records[1], "说明")).toBe("");
    expect(getRecordFieldValue(entry.records[2], "说明")).toBe("尾盘接回做T");
    expect(renderReviewDocument(next)).toContain(
      "| 2026-12-23 09:05 | 绿 | 涨幅 |  |\n| 2026-12-23 18:10 |  |  | 尾盘接回做T |",
    );
    expect(updateReviewRecord(doc, { name: "甲股", time: "2099-01-01 09:00", values: {} })).toBe(doc);
  });

  it("表格单元格转义：竖线保存为 \\|，换行保存为 <br>，解析还原", () => {
    const doc = ensureReviewTemplate("");
    const next = addReviewRecord(doc, {
      status: "候选",
      name: "甲股",
      time: "2026-12-23 09:05",
      values: { 机构热度: "红", 说明: "第一行|带竖线\n第二行" },
      fields: FIELDS,
    });
    const rendered = renderReviewDocument(next);
    expect(rendered).toContain(
      "| 2026-12-23 09:05 | 红 |  | 第一行\\|带竖线<br>第二行 |",
    );
    const parsed = parseReviewDocument(rendered);
    expect(getRecordFieldValue(parsed.sections[0].entries[0].records[0], "说明")).toBe(
      "第一行|带竖线\n第二行",
    );
    expect(renderReviewDocument(parsed)).toBe(rendered);
  });

  it("表头列按数据源固定；旧表格里数据源已删掉的列保留且值不丢", () => {
    const doc = parseReviewDocument(`# 候选

## 甲股

| 时间 | 机构热度 | 旧列 |
| --- | --- | --- |
| 2026-12-22 09:00 | 黄 | 保留值 |

# 持有中

# 归档
`);
    const next = addReviewRecord(doc, {
      status: "候选",
      name: "甲股",
      time: "2026-12-23 09:05",
      values: { 机构热度: "红", 龙虎榜情况: "振幅", 说明: "新" },
      fields: FIELDS,
    });
    const rendered = renderReviewDocument(next);
    expect(rendered).toContain("| 时间 | 机构热度 | 龙虎榜情况 | 说明 | 旧列 |");
    expect(rendered).toContain("| 2026-12-23 09:05 | 红 | 振幅 | 新 |  |");
    expect(rendered).toContain("| 2026-12-22 09:00 | 黄 |  |  | 保留值 |");
    // 编辑旧记录只动数据源字段，旧列值保留
    const edited = updateReviewRecord(next, {
      name: "甲股",
      time: "2026-12-22 09:00",
      values: { 机构热度: "绿", 龙虎榜情况: "", 说明: "" },
      fields: FIELDS,
    });
    expect(renderReviewDocument(edited)).toContain("| 2026-12-22 09:00 | 绿 |  |  | 保留值 |");
  });

  it("非法时间、只有日期没有分钟、空名称都报错", () => {
    const doc = emptyDoc();
    expect(() =>
      addReviewRecord(doc, { status: "候选", name: "甲股", time: "2026-13-01 09:00", values: {} }),
    ).toThrow(/时间/);
    expect(() =>
      addReviewRecord(doc, { status: "候选", name: "甲股", time: "2026-12-23", values: {} }),
    ).toThrow(/分钟/);
    expect(() =>
      addReviewRecord(doc, { status: "候选", name: " ", time: "2026-12-23 09:00", values: {} }),
    ).toThrow(/不能为空/);
  });

  it("新增空股票条目；同名不会重复建", () => {
    const doc = parseReviewDocument(TIMELINE_TARGET);
    const withNew = addReviewEntry(doc, "乙股", "候选");
    expect(listReviewEntries(withNew, FIELDS).some((item) => item.name === "乙股")).toBe(true);
    expect(withNew.sections[0].entries[1].records).toEqual([]);
    expect(addReviewEntry(withNew, "乙股", "候选")).toBe(withNew);
  });

  it("重命名保留全部流水记录与状态", () => {
    const doc = parseReviewDocument(TIMELINE_TARGET);
    const renamed = addReviewRecord(doc, {
      status: "候选",
      name: "甲股（改名）",
      previousName: "甲股",
      time: "2026-12-24 09:00",
      values: { 说明: "改名后新增" },
      fields: FIELDS,
    });
    const entry = renamed.sections[0].entries[0];
    expect(entry.name).toBe("甲股（改名）");
    expect(entry.records.map((record) => record.time)).toEqual([
      "2026-12-22 09:02",
      "2026-12-23 09:05",
      "2026-12-23 18:10",
      "2026-12-24 09:00",
    ]);
  });

  it("状态切换整块搬移，含全部流水", () => {
    const doc = parseReviewDocument(TIMELINE_TARGET);
    const moved = renderReviewDocument(moveReviewEntry(doc, "甲股", "持有中"));
    expect(moved).toContain("# 候选\n\n# 持有中\n\n## 丙股");
    expect(moved).toContain(
      "## 甲股\n\n| 时间 | 机构热度 | 龙虎榜情况 | 说明 |\n| --- | --- | --- | --- |\n| 2026-12-22 09:02 | 黄 |  | 观察 |",
    );
    // 原文档未被就地改写
    expect(renderReviewDocument(doc)).toBe(TIMELINE_TARGET);
  });

  it("删除某条流水只删那一行；删除股票删整块含全部流水", () => {
    const doc = parseReviewDocument(TIMELINE_TARGET);
    const withoutEntry = deleteReviewRecord(doc, "甲股", "2026-12-23 09:05");
    const rendered = renderReviewDocument(withoutEntry);
    expect(rendered).toContain("| 2026-12-23 18:10 |  |  | 尾盘接回做T |");
    expect(rendered).not.toContain("早盘冲高卖一半");
    expect(rendered).toContain("| 2026-12-22 09:02 | 黄 |  | 观察 |");
    expect(rendered).toContain("# 持有中");
    expect(deleteReviewRecord(doc, "甲股", "2099-01-01 09:00")).toBe(doc);
    expect(renderReviewDocument(deleteReviewEntry(doc, "甲股"))).not.toContain("## 甲股");
  });
});

describe("GP复盘 · 旧格式迁移", () => {
  it("把 ## 下直接写的字段迁到 fallbackDate 的记录表，手写备注留在原处", () => {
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
      { time: "2026-12-23", values: { 机构热度: "红", 说明: "首次观察" } },
    ]);
    expect(entry.lines.join("\n")).toContain("手写备注");
    expect(entry.lines.join("\n")).not.toContain("机构热度");
    const rendered = renderReviewDocument(migrated);
    expect(rendered).toContain(
      "## 甲股\n\n手写备注\n\n| 时间 | 机构热度 | 龙虎榜情况 | 说明 |\n| --- | --- | --- | --- |\n| 2026-12-23 | 红 |  | 首次观察 |",
    );
  });

  it("已有记录的股票不再迁移；没有字段的股票原样保留", () => {
    const doc = parseReviewDocument(TIMELINE_TARGET);
    expect(migrateLegacyReviewEntries(doc, FIELDS, "2026-12-23")).toBe(doc);
    const noFields = parseReviewDocument(LEGACY_TARGET);
    expect(migrateLegacyReviewEntries(noFields, [], "2026-12-23")).toBe(noFields);
  });
});

describe("GP复盘 · 按 ID 对齐展示别名", () => {
  const OLD_FIELDS = parseGpDataSource(
    DATA_SOURCE_WITH_ID.replace("今-机构热度", "机构热度").replace("昨-龙虎榜情况", "龙虎榜情况"),
  ).fields;
  const NEW_FIELDS = parseGpDataSource(DATA_SOURCE_WITH_ID).fields;
  const RENAMED_TARGET = `<!-- obplugin-gp-columns: {"action":"预期动作","heat":"机构热度","winnersList":"龙虎榜情况","explain":"说明"} -->

# 候选

## 甲股

| 时间 | 预期动作 | 机构热度 | 龙虎榜情况 | 说明 |
| --- | --- | --- | --- | --- |
| 2026-12-23 09:05 | 做T | 红 | 日-换手率20% | 早盘冲高卖一半 |

# 持有中

# 归档
`;

  it("打开时按 ID 原地改列名并迁移值，不产生新旧别名两列", () => {
    const doc = parseReviewDocument(RENAMED_TARGET);
    expect(doc.columnAliases.heat).toBe("机构热度");
    const synced = syncGpRecordColumns(doc, NEW_FIELDS);
    const rendered = renderReviewDocument(synced);
    expect(rendered).toContain("| 时间 | 预期动作 | 今-机构热度 | 昨-龙虎榜情况 | 说明 |");
    expect(rendered).not.toContain("| 机构热度 |");
    expect(rendered).not.toContain("| 龙虎榜情况 |");
    expect(rendered).toContain("| 2026-12-23 09:05 | 做T | 红 | 日-换手率20% | 早盘冲高卖一半 |");
    expect(rendered).toContain(
      '<!-- obplugin-gp-columns: {"action":"预期动作","heat":"今-机构热度","winnersList":"昨-龙虎榜情况","explain":"说明"} -->',
    );
    // 再解析一次映射仍在，继续改别名也不会丢列
    const reparsed = parseReviewDocument(rendered);
    expect(reparsed.columnAliases.heat).toBe("今-机构热度");
    expect(renderReviewDocument(syncGpRecordColumns(reparsed, OLD_FIELDS))).toContain(
      "| 时间 | 预期动作 | 机构热度 | 龙虎榜情况 | 说明 |",
    );
  });

  it("映射与列名都已是新别名时不改动文档", () => {
    const doc = parseReviewDocument(RENAMED_TARGET);
    const synced = syncGpRecordColumns(doc, OLD_FIELDS);
    expect(synced).toBe(doc);
    expect(renderReviewDocument(doc)).toBe(RENAMED_TARGET);
  });

  it("追加与编辑记录时同样按 ID 对齐列名", () => {
    const doc = parseReviewDocument(RENAMED_TARGET);
    const added = addReviewRecord(doc, {
      status: "候选",
      name: "甲股",
      time: "2026-12-24 09:15",
      values: { 预期动作: "做T", "今-机构热度": "黄", 说明: "继续观察" },
      fields: NEW_FIELDS,
    });
    const rendered = renderReviewDocument(added);
    expect(rendered).toContain("| 时间 | 预期动作 | 今-机构热度 | 昨-龙虎榜情况 | 说明 |");
    expect(rendered).toContain("| 2026-12-24 09:15 | 做T | 黄 |  | 继续观察 |");
    expect(rendered).toContain("| 2026-12-23 09:05 | 做T | 红 | 日-换手率20% | 早盘冲高卖一半 |");
    const edited = updateReviewRecord(added, {
      name: "甲股",
      time: "2026-12-23 09:05",
      values: {
        预期动作: "做T",
        "今-机构热度": "绿",
        "昨-龙虎榜情况": "日-换手率20%",
        说明: "早盘冲高卖一半",
      },
      fields: NEW_FIELDS,
    });
    expect(renderReviewDocument(edited)).toContain(
      "| 2026-12-23 09:05 | 做T | 绿 | 日-换手率20% | 早盘冲高卖一半 |",
    );
  });

  it("旧文件本来同时留着新旧两列时，按 ID 合并去重且不丢值", () => {
    const content = `<!-- obplugin-gp-columns: {"heat":"机构热度"} -->
# 候选

## 甲股

| 时间 | 机构热度 | 今-机构热度 |
| --- | --- | --- |
| 2026-12-23 09:05 | 红 |  |

# 持有中

# 归档
`;
    const synced = syncGpRecordColumns(parseReviewDocument(content), [
      { id: "heat", label: "今-机构热度", type: "enum", options: ["红"] },
    ]);
    const rendered = renderReviewDocument(synced);
    expect(rendered).toContain("| 时间 | 今-机构热度 |");
    expect(rendered).not.toContain("| 机构热度 |");
    expect(rendered).toContain("| 2026-12-23 09:05 | 红 |");
  });

  it("归档股票追加操作截图链接时不破坏原有流水表与手写内容", () => {
    const content = `# 候选

# 持有中

# 归档

## 甲股

手写复盘

| 时间 | 预期动作 |
| --- | --- |
| 2026-12-23 09:05 | 跑路 |
`;
    const doc = parseReviewDocument(content);
    const next = appendReviewEntryLines(doc, "甲股", [
      "![操作截图](附件/GP截图-202612241102.png)",
      "",
      "![操作截图](附件/GP截图-202612241103.png)",
    ]);
    const rendered = renderReviewDocument(next);
    expect(rendered).toContain("手写复盘");
    expect(rendered).toContain("![操作截图](附件/GP截图-202612241102.png)");
    expect(rendered).toContain("![操作截图](附件/GP截图-202612241103.png)");
    expect(rendered).toContain("| 2026-12-23 09:05 | 跑路 |");
    expect(rendered.indexOf("GP截图-202612241103.png")).toBeLessThan(
      rendered.indexOf("| 时间 | 预期动作 |"),
    );
    // 原 doc 不被改动
    expect(renderReviewDocument(doc)).toBe(content.trimEnd() + "\n");
  });

  it("检测到股票小节已有复盘图片，且图片嵌入自动加 |500 宽度", () => {
    const content = `# 候选

# 持有中

# 归档

## 甲股

| 时间 | 预期动作 |
| --- | --- |
| 2026-12-23 09:05 | 跑路 |

## 乙股

![操作截图](附件/GP截图-202612241102.png)

| 时间 | 预期动作 |
| --- | --- |
| 2026-12-23 09:05 | 跑路 |
`;
    const doc = parseReviewDocument(content);
    expect(hasReviewEntryScreenshot(doc, "甲股")).toBe(false);
    expect(hasReviewEntryScreenshot(doc, "乙股")).toBe(true);
    expect(withGpImageWidth("![[GP截图-202612241112.png]]")).toBe(
      "![[GP截图-202612241112.png|500]]",
    );
    expect(withGpImageWidth("![操作截图](附件/GP截图-202612241102.png)")).toBe(
      "![操作截图|500](附件/GP截图-202612241102.png)",
    );
    expect(withGpImageWidth("![[GP截图-202612241112.png|500]]")).toBe(
      "![[GP截图-202612241112.png|500]]",
    );
    const old = parseReviewDocument(`# 候选

# 持有中

# 归档

## 甲股

![[GP截图-202612241112.png]]
`);
    const fixed = normalizeGpScreenshotWidths(old);
    expect(renderReviewDocument(fixed)).toContain("![[GP截图-202612241112.png|500]]");
    expect(normalizeGpScreenshotWidths(fixed)).toBe(fixed);
  });

  it("按建仓时间升序排列各状态股票，并把建仓时间挂到条目视图", () => {
    const content = `# 候选

# 持有中

## 后建仓

| 时间 | 预期动作 |
| --- | --- |
| 2026-12-20 09:30 | 建仓 |

## 无记录

## 先建仓

| 时间 | 预期动作 |
| --- | --- |
| 2026-12-10 09:30 | 建仓 |
| 2026-12-21 09:30 | 做T |

# 归档
`;
    const fields = [{ label: "预期动作", type: "enum" as const, options: ["建仓", "做T"] }];
    const sorted = sortReviewEntriesByOpenTime(parseReviewDocument(content), fields);
    expect(sorted.sections[1].entries.map((entry) => entry.name)).toEqual([
      "先建仓",
      "后建仓",
      "无记录",
    ]);
    expect(entryOpenedTime(sorted.sections[1].entries[0], fields)).toBe("2026-12-10 09:30");
    expect(listReviewEntries(sorted, fields).find((view) => view.name === "先建仓")?.openedTime).toBe(
      "2026-12-10 09:30",
    );
    expect(listReviewEntries(sorted, fields).find((view) => view.name === "无记录")?.openedTime).toBe(
      "",
    );
    // 存储顺序仍按建仓时间升序，界面展示倒序（更晚建仓更靠上、无记录仍在末尾）
    expect(sorted.sections[1].entries.map((entry) => entry.name)).toEqual([
      "先建仓",
      "后建仓",
      "无记录",
    ]);
    expect(
      sortEntryViewsForDisplay(
        listReviewEntries(sorted, fields).filter((view) => view.status === "持有中"),
      ).map((view) => view.name),
    ).toEqual(["后建仓", "先建仓", "无记录"]);
  });

  it("追加修订：原记录行保留，下方写不带时间的行，展示时给出原始值与当前值", () => {
    const content = `# 候选

# 持有中

## 甲股

| 时间 | 预期动作 | 今-机构热度 | 说明 |
| --- | --- | --- | --- |
| 2026-12-24 09:15 | 做T | 红 | 早盘 |
`;
    const fields = [
      { label: "预期动作", type: "enum" as const, options: ["建仓", "做T", "跑路"] },
      { label: "今-机构热度", type: "enum" as const, options: ["红", "绿"] },
      { label: "说明", type: "text" as const, options: [] },
    ];
    const doc = parseReviewDocument(content);
    const appended = appendReviewRecordRevision(doc, {
      name: "甲股",
      time: "2026-12-24 09:15",
      values: { 预期动作: "跑路", "今-机构热度": "红", 说明: "尾盘走弱" },
      fields,
    });
    const rendered = renderReviewDocument(appended);
    expect(rendered).toContain("| 2026-12-24 09:15 | 做T | 红 | 早盘 |");
    expect(rendered).toContain("|  | 跑路 | 红 | 尾盘走弱 |");

    // 往返解析后追加行仍归属原记录，不变成新记录
    const reparsed = parseReviewDocument(rendered);
    expect(reparsed.sections[1].entries[0].records).toHaveLength(1);
    const record = reparsed.sections[1].entries[0].records[0];
    expect(effectiveRecordFields(record)).toEqual({
      预期动作: "跑路",
      "今-机构热度": "红",
      说明: "尾盘走弱",
    });
    const view = listReviewEntries(reparsed, fields)[0].records[0];
    expect(view.originalFields.预期动作).toBe("做T");
    expect(view.fields.预期动作).toBe("跑路");
    expect(view.revisions).toHaveLength(1);
    expect(view.history).toEqual([
      {
        label: "原始记录",
        fields: { 预期动作: "做T", "今-机构热度": "红", 说明: "早盘" },
      },
    ]);
  });

  it("追加修订的过往记录：原始记录 + 中间追加逐版保留，不含当前值", () => {
    const content = `# 候选

# 持有中

## 乙股

| 时间 | 预期动作 | 说明 |
| --- | --- | --- |
| 2026-12-24 09:15 | 做T | 早盘 |
|  | 建仓 | 早盘 |
|  | 跑路 | 尾盘 |
`;
    const fields = [
      { label: "预期动作", type: "enum" as const, options: ["建仓", "做T", "跑路"] },
      { label: "说明", type: "text" as const, options: [] },
    ];
    const view = listReviewEntries(parseReviewDocument(content), fields)[0].records[0];
    expect(view.fields).toEqual({ 预期动作: "跑路", 说明: "尾盘" });
    expect(view.history).toEqual([
      { label: "原始记录", fields: { 预期动作: "做T", 说明: "早盘" } },
      { label: "第 1 次追加", fields: { 预期动作: "建仓", 说明: "早盘" } },
    ]);
    // 没有追加修订时没有过往记录
    const plain = listReviewEntries(
      parseReviewDocument("# 候选\n\n# 持有中\n\n## 丙股\n\n| 时间 | 说明 |\n| --- | --- |\n| 2026-12-24 09:15 | 早盘 |\n"),
      fields,
    )[0].records[0];
    expect(plain.history).toEqual([]);
  });

  it("已有追加修订时保存修改只更新最后一条修订，不覆盖原始记录与过往版本", () => {
    const content = `# 候选

# 持有中

## 甲股

| 时间 | 预期动作 | 说明 |
| --- | --- | --- |
| 2026-12-24 09:15 | 做T | 早盘 |
|  | 跑路 | 早盘 |
`;
    const fields = [
      { label: "预期动作", type: "enum" as const, options: ["建仓", "做T", "跑路"] },
      { label: "说明", type: "text" as const, options: [] },
    ];
    const updated = updateReviewRecord(parseReviewDocument(content), {
      name: "甲股",
      time: "2026-12-24 09:15",
      values: { 预期动作: "跑路", 说明: "尾盘走弱" },
      fields,
    });
    const rendered = renderReviewDocument(updated);
    expect(rendered).toContain("| 2026-12-24 09:15 | 做T | 早盘 |");
    expect(rendered).toContain("|  | 跑路 | 尾盘走弱 |");
    const view = listReviewEntries(updated, fields)[0].records[0];
    expect(view.originalFields).toEqual({ 预期动作: "做T", 说明: "早盘" });
    expect(view.fields).toEqual({ 预期动作: "跑路", 说明: "尾盘走弱" });
    expect(view.history).toEqual([
      { label: "原始记录", fields: { 预期动作: "做T", 说明: "早盘" } },
    ]);

    // 清空字段也写进最后一条修订行的空串（重解析后不透出原始值）
    const cleared = updateReviewRecord(updated, {
      name: "甲股",
      time: "2026-12-24 09:15",
      values: { 预期动作: "", 说明: "尾盘走弱" },
      fields,
    });
    const reparsed = listReviewEntries(parseReviewDocument(renderReviewDocument(cleared)), fields)[0]
      .records[0];
    expect(reparsed.fields).toEqual({ 预期动作: "", 说明: "尾盘走弱" });
    expect(reparsed.originalFields).toEqual({ 预期动作: "做T", 说明: "早盘" });
    expect(reparsed.history[0].fields.预期动作).toBe("做T");
  });

  it("追加修订后切换状态并重排，不改变原始记录与过往版本", () => {
    const fields = [
      { label: "预期动作", type: "enum" as const, options: ["建仓", "做T", "跑路"] },
      { label: "说明", type: "text" as const, options: [] },
    ];
    const content = `# 候选

# 持有中

## 甲股

| 时间 | 预期动作 | 说明 |
| --- | --- | --- |
| 2026-12-24 09:15 | 做T | 早盘 |
|  | 跑路 | 尾盘 |
`;
    const moved = sortReviewEntriesByOpenTime(
      moveReviewEntry(parseReviewDocument(content), "甲股", "归档"),
      fields,
    );
    const reparsed = listReviewEntries(parseReviewDocument(renderReviewDocument(moved)), fields)[0];
    const record = reparsed.records[0];
    expect(record.originalFields).toEqual({ 预期动作: "做T", 说明: "早盘" });
    expect(record.fields).toEqual({ 预期动作: "跑路", 说明: "尾盘" });
    expect(record.history).toEqual([
      { label: "原始记录", fields: { 预期动作: "做T", 说明: "早盘" } },
    ]);
  });

  it("共享辅助：星期标签与主动作字段优先级", () => {
    expect(gpWeekdayLabel("2026-12-24")).toBe("周四");
    expect(gpWeekdayLabel("2026-02-30")).toBe("");

    const fields = [
      { label: "说明", type: "text" as const, options: [] },
      { label: "机构热度", type: "enum" as const, options: ["红", "绿"] },
      { id: "mood", label: "情绪", type: "enum" as const, options: ["强", "弱"] },
      { id: "action", label: "下一步", type: "enum" as const, options: ["建仓", "做T"] },
    ];
    // ID = action 优先于列名含「动作」与首个枚举
    expect(resolveActionField(fields)?.label).toBe("下一步");
    expect(resolveActionField(fields.slice(0, 3))?.label).toBe("机构热度");
    expect(
      resolveActionField([{ label: "预期动作", type: "text", options: [] }, ...fields.slice(0, 1)])?.label,
    ).toBe("预期动作");
    expect(resolveActionField([])).toBeUndefined();
  });
});
