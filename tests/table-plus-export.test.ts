import { describe, expect, it } from "vitest";
import { parseMarkdown, stripObsidianComments } from "../src/features/export/markdown/parse";
import { walkRoot } from "../src/features/export/render/walk";
import { createHtmlRenderer, renderHtmlTable } from "../src/features/export/render/html";
import type { ImageResolver } from "../src/features/export/images/resolve";
import { exportTableViews } from "../src/features/table-plus/export-meta";
import { emptyTableMeta } from "../src/features/table-plus/core/types";
import { resolveTableView } from "../src/features/table-plus/core/style";

const resolver = { resolve: async () => ({ error: "no" }) } as unknown as ImageResolver;
const defaults = {
  enabled: true,
  zebra: false,
  compact: false,
  threeLine: false,
  stickyHeader: true,
  freezeFirstColumn: false,
};

describe("导出时剥离 Obsidian %% 注释", () => {
  it("整行 / 行内注释都被删掉，代码围栏里的 %% 保留", () => {
    const markdown = [
      "前文 %% 行内 %% 后文",
      "%% 独占一行的注释 %%",
      "",
      "```text",
      "%% 代码里的百分号 %%",
      "```",
    ].join("\n");
    const stripped = stripObsidianComments(markdown);
    expect(stripped).toContain("前文  后文");
    expect(stripped).not.toContain("独占一行");
    expect(stripped).toContain("%% 代码里的百分号 %%");
  });

  it("跨行注释整段丢弃", () => {
    const stripped = stripObsidianComments(["甲", "%% 开始", "中间", "结束 %%", "乙"].join("\n"));
    expect(stripped).toBe("甲\n乙");
  });

  it("表格增强的配置注释不会渲染进导出结果", async () => {
    const markdown = [
      "| A |",
      "| --- |",
      "| 1 |",
      '%% obplugin-table: {"v":1,"zebra":1} %%',
      "",
      "正文",
    ].join("\n");
    const blocks = await walkRoot(
      parseMarkdown(markdown),
      { resolver, markdown, tableDefaults: defaults },
      createHtmlRenderer({
        imageSrc: () => "",
        missingClass: "missing",
        underlineClass: "underline",
        centerClass: "center",
      }),
    );
    const html = blocks.join("\n");
    expect(html).not.toContain("obplugin-table");
    expect(html).not.toContain("%%");
    expect(html).toContain("正文");
  });
});

describe("导出复用表格增强", () => {
  it("表格数量与源码扫描不一致时不套用，避免颜色错位", () => {
    const source = ["| A | B |", "| --- | --- |", "| 1 | 2 |"].join("\n");
    const views = exportTableViews(source, defaults, 2);
    expect(views).toEqual([]);
  });

  it("按表格顺序解析注释，数量一致时逐表返回", () => {
    const source = [
      "| A |",
      "| --- |",
      "| 1 |",
      '%% obplugin-table: {"v":1,"zebra":1} %%',
      "",
      "| B |",
      "| --- |",
      "| 2 |",
      '%% obplugin-table: {"v":1,"bg":{"A1":"red"}} %%',
    ].join("\n");
    const views = exportTableViews(source, defaults, 2);
    expect(views).toHaveLength(2);
    expect(views[0].zebra).toBe(true);
    expect(views[1].bg.A1).toBe("red");
  });

  it("walkRoot 把第 N 个视图传给第 N 张表，HTML 输出 class / colgroup / 内联色", async () => {
    const markdown = [
      "| A | B |",
      "| --- | :---: |",
      "| 1 | 2 |",
      '%% obplugin-table: {"v":1,"w":[120,null],"bg":{"A1":"yellow"},"align":{"B":"right"}} %%',
    ].join("\n");
    const renderer = createHtmlRenderer({
      imageSrc: () => "",
      missingClass: "missing",
      underlineClass: "underline",
      centerClass: "center",
    });
    const blocks = await walkRoot(parseMarkdown(markdown), { resolver, markdown, tableDefaults: defaults }, renderer);
    const html = blocks.join("\n");
    expect(html).toContain('class="obplugin-export-table tp-sticky"');
    expect(html).toContain("<colgroup>");
    expect(html).toContain("width:120px");
    expect(html).toContain("background-color:#fbf3cf");
    expect(html).toContain("text-align:right");
    expect(html).toContain("<thead>");
    expect(html).toContain("<tbody>");
  });

  it("没有 view 时仍输出标准表格结构，不附加增强 class", () => {
    const html = renderHtmlTable([
      { header: true, cells: [["A"]] },
      { header: false, cells: [["1"]] },
    ]);
    expect(html).toContain('<table class="obplugin-export-table">');
    expect(html).not.toContain("tp-zebra");
  });

  it("总开关关闭时不生成视图", () => {
    const meta = emptyTableMeta();
    meta.zebra = 1;
    const view = resolveTableView(defaults, meta, 1);
    // resolveTableView 本身不看 enabled（由 exportTableViews 守门），这里确认守卫行为
    expect(view.zebra).toBe(true);
    const source = ["| A |", "| --- |", "| 1 |"].join("\n");
    expect(exportTableViews(source, { ...defaults, enabled: false }, 1)).toEqual([]);
  });
});
