import { describe, expect, it } from "vitest";
import {
  columnIndex,
  columnLetter,
  isCellAddress,
  parseTableComment,
  pruneMetaToColumns,
  serializeTableComment,
} from "../src/features/table-plus/core/meta";
import {
  isDelimiterRow,
  locateAllTables,
  locateTable,
  parseTableRow,
  updateTableMeta,
} from "../src/features/table-plus/core/source";
import { resolveTableView, cellAddress, cellPresentation } from "../src/features/table-plus/core/style";
import { emptyTableMeta } from "../src/features/table-plus/core/types";

describe("表格注释编解码", () => {
  it("完整配置往返不丢字段", () => {
    const meta = emptyTableMeta();
    meta.w = [120, null, 200];
    meta.bg = { A1: "yellow", B2: "blue" };
    meta.fg = { C3: "red" };
    meta.align = { A: "center", C: "right" };
    meta.va = { B: "middle" };
    meta.style = "three-line";
    meta.zebra = 1;
    meta.compact = 0;
    meta.sticky = 1;
    meta.freeze = 0;

    const comment = serializeTableComment(meta);
    expect(comment.startsWith("%% obplugin-table: ")).toBe(true);
    expect(comment.endsWith(" %%")).toBe(true);
    const parsed = parseTableComment(comment);
    expect(parsed).not.toBeNull();
    expect(parsed?.w).toEqual([120, null, 200]);
    expect(parsed?.bg).toEqual({ A1: "yellow", B2: "blue" });
    expect(parsed?.align).toEqual({ A: "center", C: "right" });
    expect(parsed?.style).toBe("three-line");
    expect(parsed?.zebra).toBe(1);
    expect(parsed?.compact).toBe(0);
  });

  it("空 meta 不生成注释；只有 v 时序列化为空", () => {
    expect(serializeTableComment(emptyTableMeta())).toBe("");
  });

  it("坏 JSON / 无关注释返回 null", () => {
    expect(parseTableComment("%% obplugin-table: {oops} %%")).toBeNull();
    expect(parseTableComment("%% gogoga-table: {} %%")).toBeNull();
    expect(parseTableComment("普通段落")).toBeNull();
  });

  it("兼容 v1.54.0 写的 HTML 注释，写回时改成 %% 形式", () => {
    const legacy = '<!-- obplugin-table: {"v":1,"zebra":1} -->';
    expect(parseTableComment(legacy)?.zebra).toBe(1);
    expect(serializeTableComment(parseTableComment(legacy)!)).toBe(
      '%% obplugin-table: {"v":1,"zebra":1} %%',
    );
  });

  it("非法颜色 / 对齐 / 宽度被丢弃，合法部分保留", () => {
    const parsed = parseTableComment(
      '%% obplugin-table: {"v":1,"w":[10,300,"x",5000],"bg":{"A1":"pink","B2":"red","bad":"blue"},"align":{"A":"justify","B":"center"},"zebra":2} %%',
    );
    expect(parsed?.w).toEqual([null, 300, null, null]);
    expect(parsed?.bg).toEqual({ B2: "red" });
    expect(parsed?.align).toEqual({ B: "center" });
    expect(parsed?.zebra).toBeUndefined();
  });

  it("未知顶层键原样保留（向前兼容）", () => {
    const parsed = parseTableComment(
      '%% obplugin-table: {"v":1,"merged":[["A1:B2"]],"future":{"x":1}} %%',
    );
    expect(parsed?.extra).toEqual({ merged: [["A1:B2"]], future: { x: 1 } });
    const again = parseTableComment(serializeTableComment(parsed!));
    expect(again?.extra).toEqual(parsed?.extra);
  });

  it("列字母与单元格地址", () => {
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(25)).toBe("Z");
    expect(columnLetter(26)).toBe("AA");
    expect(columnIndex("AA")).toBe(26);
    expect(columnIndex("a")).toBe(-1);
    expect(isCellAddress("A1")).toBe(true);
    expect(isCellAddress("AA12")).toBe(true);
    expect(isCellAddress("A0")).toBe(false);
    expect(cellAddress(0, 0)).toBe("A1");
    expect(cellAddress(1, 1)).toBe("B2");
  });

  it("列数变少后丢弃越界配置", () => {
    const meta = emptyTableMeta();
    meta.w = [100, 200, 300];
    meta.bg = { A1: "red", C2: "blue" };
    meta.align = { A: "left", C: "right" };
    const pruned = pruneMetaToColumns(meta, 2);
    expect(pruned.w).toEqual([100, 200]);
    expect(pruned.bg).toEqual({ A1: "red" });
    expect(pruned.align).toEqual({ A: "left" });
  });
});

describe("源码表格定位", () => {
  const source = [
    "前文",
    "| 名称 | 数量 |",
    "| :--- | ---: |",
    "| 苹果 | 3 |",
    "| 香蕉 | 5 |",
    "后文",
  ].join("\n");

  it("识别标准表格与列数", () => {
    const table = locateTable(source.split("\n"), 1);
    expect(table?.startLine).toBe(1);
    expect(table?.endLine).toBe(4);
    expect(table?.columns).toBe(2);
    expect(table?.prefix).toBe("");
    expect(table?.commentLine).toBe(-1);
  });

  it("无外层竖线也能识别，转义竖线不拆列", () => {
    const row = parseTableRow("A \\| B | C");
    expect(row?.cells).toEqual(["A | B", "C"]);
    expect(isDelimiterRow("--- | :---:")).toBe(true);
    expect(isDelimiterRow("正文 | 不是分隔行")).toBe(false);
  });

  it("引用前缀会被记录，注释沿用前缀", () => {
    const lines = ["> | A | B |", "> | --- | --- |", "> | 1 | 2 |"];
    const table = locateTable(lines, 0);
    expect(table?.prefix).toBe("> ");
    const result = updateTableMeta(lines.join("\n"), table!, {
      ...emptyTableMeta(),
      zebra: 1,
    });
    expect(result.source.split("\n")[3]).toBe("> %% obplugin-table: {\"v\":1,\"zebra\":1} %%");
  });

  it("已有注释原地替换；清空配置时删除注释行", () => {
    // 注释必须紧跟表格最后一行（这里插在「后文」之前）
    const lines = source.split("\n");
    lines.splice(5, 0, '%% obplugin-table: {"v":1,"zebra":1} %%');
    const withComment = lines.join("\n");
    const table = locateTable(withComment.split("\n"), 1)!;
    expect(table.commentLine).toBe(5);

    const changed = updateTableMeta(withComment, table, { ...emptyTableMeta(), compact: 1 });
    expect(changed.source).toContain('"compact":1');
    expect(changed.source.match(/obplugin-table/g)).toHaveLength(1);

    const cleared = updateTableMeta(changed.source, locateTable(changed.source.split("\n"), 1)!, emptyTableMeta());
    expect(cleared.source).not.toContain("obplugin-table");
    // 表格本体一行不动
    expect(cleared.source).toContain("| 苹果 | 3 |");
  });

  it("表格内容被改动时拒绝写回", () => {
    const table = locateTable(source.split("\n"), 1)!;
    const changed = source.replace("| 苹果 | 3 |", "| 苹果 | 99 |");
    expect(() => updateTableMeta(changed, table, { ...emptyTableMeta(), zebra: 1 })).toThrow(
      /表格内容已被修改/,
    );
  });

  it("CRLF 源码写回后仍是 CRLF，不产生 \\r\\r\\n", () => {
    const crlf = source.replace(/\n/g, "\r\n");
    const table = locateTable(crlf.split(/\r?\n/), 1)!;
    const result = updateTableMeta(crlf, table, { ...emptyTableMeta(), zebra: 1 });
    expect(result.source).not.toContain("\r\r\n");
    expect(result.source.split("\r\n")).toHaveLength(7);
    expect(result.source.split("\n").every((line) => !line.endsWith("\r\r"))).toBe(true);
    // 表格原文保持原样（行尾只由 split/join 统一，不改动内容）
    expect(result.source).toContain("| 苹果 | 3 |\r\n");
  });

  it("跳过代码围栏里的伪表格，顺序与 mdast 一致", () => {
    const text = [
      "| A |",
      "| --- |",
      "| 1 |",
      "",
      "```",
      "| X |",
      "| --- |",
      "```",
      "| B |",
      "| --- |",
      "| 2 |",
    ].join("\n");
    const tables = locateAllTables(text);
    expect(tables).toHaveLength(2);
    expect(tables[0].startLine).toBe(0);
    expect(tables[1].startLine).toBe(8);
  });
});

describe("视图模型合并", () => {
  const global_ = {
    zebra: false,
    compact: false,
    threeLine: false,
    stickyHeader: true,
    freezeFirstColumn: false,
  };

  it("单表 0/1 覆盖全局，缺省跟随全局", () => {
    const meta = emptyTableMeta();
    meta.zebra = 1;
    meta.sticky = 0;
    const view = resolveTableView(global_, meta, 3);
    expect(view.zebra).toBe(true);
    expect(view.sticky).toBe(false);
    expect(view.compact).toBe(false);
    expect(view.widths).toEqual([null, null, null]);
  });

  it("单元格样式按地址取色、按列取对齐", () => {
    const meta = emptyTableMeta();
    meta.bg = { A1: "yellow" };
    meta.align = { A: "center" };
    meta.va = { A: "middle" };
    const view = resolveTableView(global_, meta, 2);
    const presentation = cellPresentation(view, 0, 0);
    expect(presentation.bg).toBe("yellow");
    expect(presentation.style).toContain("text-align:center");
    expect(presentation.style).toContain("vertical-align:middle");
    expect(cellPresentation(view, 1, 0).bg).toBeUndefined();
  });
});
