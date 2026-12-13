import { describe, expect, it } from "vitest";
import {
  activeIndexAt,
  buildOutline,
  cleanHeadingText,
  collapsibleIndices,
  hasChildrenAt,
  hiddenFlags,
  normalizeMaxLevel,
  normalizePosition,
  normalizeWidth,
  parentIndexAt,
  searchIndices,
  subtreeEnd,
  TOC_DEFAULT_WIDTH,
  type TocHeading,
} from "../src/features/floating-toc/core";

/** 按「级别 + 行号」快速造大纲，文本用 level 序号占位 */
function outlineOf(entries: Array<[number, number]>, texts: string[] = []): TocHeading[] {
  return entries.map(([level, line], index) => ({
    level,
    line,
    text: texts[index] ?? `H${level}-${index}`,
  }));
}

describe("标题文本清理", () => {
  it("去掉强调、高亮、行内代码与删除线", () => {
    expect(cleanHeadingText("**粗体**与*斜体*")).toBe("粗体与斜体");
    expect(cleanHeadingText("==高亮== 和 ~~删除~~ 和 `code`")).toBe("高亮 和 删除 和 code");
  });

  it("去掉双链、Markdown 链接与图片", () => {
    expect(cleanHeadingText("[[笔记]]")).toBe("笔记");
    expect(cleanHeadingText("[[路径/笔记|别名]]")).toBe("别名");
    expect(cleanHeadingText("[文字](https://example.com)")).toBe("文字");
    expect(cleanHeadingText("![图](img.png)标题")).toBe("标题");
    // 整条标题都是嵌入 / 图片时清理结果为空，回退原文（见下一条用例）
    expect(cleanHeadingText("![[嵌入笔记]]")).toBe("![[嵌入笔记]]");
  });

  it("去掉 HTML 标签、注释并把换行压成空格", () => {
    expect(cleanHeadingText("<span>标题</span><br/>续")).toBe("标题 续");
    expect(cleanHeadingText("标题%% 注释 %%正文")).toBe("标题正文");
    expect(cleanHeadingText("  多   空格  ")).toBe("多 空格");
  });

  it("清理后为空时回退原文，不显示空白项", () => {
    expect(cleanHeadingText("![[图片]]")).toBe("![[图片]]");
    expect(cleanHeadingText("")).toBe("");
  });

  it("不会误删 snake_case 这种单词内部的下划线", () => {
    expect(cleanHeadingText("snake_case 命名")).toBe("snake_case 命名");
  });
});

describe("设置值规整", () => {
  it("位置只接受 left / right", () => {
    expect(normalizePosition("right")).toBe("right");
    expect(normalizePosition("both")).toBe("left");
    expect(normalizePosition(undefined)).toBe("left");
  });

  it("宽度夹在 10~30 rem 并取整", () => {
    expect(normalizeWidth(18)).toBe(18);
    expect(normalizeWidth("24.4")).toBe(24);
    expect(normalizeWidth(2)).toBe(10);
    expect(normalizeWidth(99)).toBe(30);
    expect(normalizeWidth("abc")).toBe(TOC_DEFAULT_WIDTH);
  });

  it("显示级别夹在 1~6", () => {
    expect(normalizeMaxLevel(3)).toBe(3);
    expect(normalizeMaxLevel("5")).toBe(5);
    expect(normalizeMaxLevel(0)).toBe(1);
    expect(normalizeMaxLevel(9)).toBe(6);
    expect(normalizeMaxLevel(null)).toBe(6);
  });
});

describe("大纲构建", () => {
  const headings = [
    { heading: "一级", level: 1, position: { start: { line: 0 } } },
    { heading: "**二级**", level: 2, position: { start: { line: 4 } } },
    { heading: "三级", level: 3, position: { start: { line: 9 } } },
    { heading: "四级", level: 4, position: { start: { line: 12 } } },
  ];

  it("按级别过滤并保留行号与清理后的文本", () => {
    const outline = buildOutline(headings, 2);
    expect(outline).toEqual([
      { level: 1, line: 0, text: "一级" },
      { level: 2, line: 4, text: "二级" },
    ]);
  });

  it("限制级别为 6 时全部保留", () => {
    expect(buildOutline(headings, 6)).toHaveLength(4);
  });

  it("忽略缺失行号或非法的标题，空输入返回空数组", () => {
    const outline = buildOutline(
      [
        { heading: "没有位置", level: 1 },
        { heading: "行号非法", level: 1, position: { start: { line: -1 } } },
        { heading: "正常", level: 1, position: { start: { line: 2 } } },
      ],
      6,
    );
    expect(outline).toEqual([{ level: 1, line: 2, text: "正常" }]);
    expect(buildOutline(null)).toEqual([]);
  });
});

describe("滚动定位", () => {
  const outline = outlineOf([
    [1, 0],
    [2, 10],
    [2, 20],
    [3, 25],
    [1, 40],
  ]);

  it("取最后一个起始行不超过当前行的标题", () => {
    expect(activeIndexAt(outline, 0)).toBe(0);
    expect(activeIndexAt(outline, 9)).toBe(0);
    expect(activeIndexAt(outline, 10)).toBe(1);
    expect(activeIndexAt(outline, 24)).toBe(2);
    expect(activeIndexAt(outline, 25)).toBe(3);
    expect(activeIndexAt(outline, 999)).toBe(4);
  });

  it("还没到第一个标题时返回 -1", () => {
    expect(activeIndexAt(outlineOf([[1, 10]]), 3)).toBe(-1);
    expect(activeIndexAt([], 5)).toBe(-1);
    expect(activeIndexAt(outline, Number.NaN)).toBe(-1);
  });

  it("上级标题是往前第一个级别更小的标题", () => {
    expect(parentIndexAt(outline, 0)).toBe(-1);
    expect(parentIndexAt(outline, 1)).toBe(0);
    expect(parentIndexAt(outline, 3)).toBe(2);
    expect(parentIndexAt(outline, 4)).toBe(-1);
  });
});

describe("折叠可见性", () => {
  const outline = outlineOf([
    [1, 0],
    [2, 10],
    [3, 12],
    [2, 20],
    [1, 30],
  ]);

  it("判断是否有子标题与子树终点", () => {
    expect(hasChildrenAt(outline, 0)).toBe(true);
    expect(hasChildrenAt(outline, 1)).toBe(true);
    expect(hasChildrenAt(outline, 2)).toBe(false);
    expect(hasChildrenAt(outline, 4)).toBe(false);
    expect(hasChildrenAt(outline, 99)).toBe(false);
    expect(subtreeEnd(outline, 1)).toBe(3);
    expect(subtreeEnd(outline, 2)).toBe(3);
  });

  it("折叠某一级只隐藏它的后代，同级与祖先不受影响", () => {
    const flags = hiddenFlags(outline, new Set([1]));
    expect(flags).toEqual([false, false, true, false, false]);
  });

  it("嵌套折叠时，被祖先隐藏的项自身也隐藏，但折叠状态保留", () => {
    const flags = hiddenFlags(outline, new Set([0, 1]));
    expect(flags).toEqual([false, true, true, true, false]);
  });

  it("折叠已不存在的下标不影响任何行", () => {
    expect(hiddenFlags(outline, new Set([99]))).toEqual([false, false, false, false, false]);
  });

  it("只把有子标题的项列为可折叠", () => {
    expect(collapsibleIndices(outline)).toEqual([0, 1]);
  });
});

describe("面板内搜索", () => {
  const outline = outlineOf(
    [
      [1, 0],
      [2, 1],
      [2, 2],
      [1, 3],
    ],
    ["安装与配置", "安装依赖", "常见问题", "附录"],
  );

  it("忽略大小写做包含匹配", () => {
    expect(searchIndices(outline, "安装")).toEqual([0, 1]);
    expect(searchIndices(outline, " 附录 ")).toEqual([3]);
  });

  it("多个关键词需同时命中", () => {
    expect(searchIndices(outline, "安装 依赖")).toEqual([1]);
    expect(searchIndices(outline, "安装 附录")).toEqual([]);
  });

  it("空查询返回空结果", () => {
    expect(searchIndices(outline, "")).toEqual([]);
    expect(searchIndices(outline, "   ")).toEqual([]);
  });
});
