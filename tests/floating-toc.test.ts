import { describe, expect, it } from "vitest";
import {
  activeIndexAt,
  buildOutline,
  cleanHeadingText,
  collapseExceptPath,
  collapsibleIndices,
  hasChildrenAt,
  hiddenFlags,
  normalizeFontSize,
  normalizeMaxLevel,
  normalizePosition,
  normalizeWidth,
  parentIndexAt,
  parseHeadingSegments,
  pathIndices,
  searchIndices,
  splitHighlight,
  subtreeEnd,
  TOC_DEFAULT_FONT,
  TOC_DEFAULT_WIDTH,
  type TocHeading,
} from "../src/features/floating-toc/core";

/** 按「级别 + 行号」快速造大纲，文本用 level 序号占位 */
function outlineOf(entries: Array<[number, number]>, texts: string[] = []): TocHeading[] {
  return entries.map(([level, line], index) => ({
    level,
    line,
    text: texts[index] ?? `H${level}-${index}`,
    segments: [{ text: texts[index] ?? `H${level}-${index}` }],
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
      { level: 1, line: 0, text: "一级", segments: [{ text: "一级" }] },
      { level: 2, line: 4, text: "二级", segments: [{ text: "二级" }] },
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
    expect(outline).toEqual([
      { level: 1, line: 2, text: "正常", segments: [{ text: "正常" }] },
    ]);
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

describe("标题分段与链接", () => {
  it("把双链 / Markdown 链接切成可点击分段", () => {
    expect(parseHeadingSegments("前置 [[笔记]] 后置")).toEqual([
      { text: "前置 " },
      { text: "笔记", href: "笔记" },
      { text: " 后置" },
    ]);
    expect(parseHeadingSegments("[[路径/笔记|别名]]")).toEqual([
      { text: "别名", href: "路径/笔记" },
    ]);
    expect(parseHeadingSegments("[官网](https://example.com)")).toEqual([
      { text: "官网", href: "https://example.com" },
    ]);
  });

  it("纯标题、强调与井号链接", () => {
    expect(parseHeadingSegments("**粗体**标题")).toEqual([{ text: "粗体标题" }]);
    expect(parseHeadingSegments("[[#小节]]")).toEqual([{ text: "小节", href: "#小节" }]);
  });

  it("嵌入笔记与图片整段丢掉，只剩它们时回退原文", () => {
    expect(parseHeadingSegments("![图](img.png)标题")).toEqual([{ text: "标题" }]);
    expect(parseHeadingSegments("![[嵌入]]")).toEqual([{ text: "![[嵌入]]" }]);
    expect(parseHeadingSegments("")).toEqual([]);
  });
});

describe("搜索命中高亮", () => {
  it("忽略大小写切出命中区间", () => {
    expect(splitHighlight("安装与配置", "安装")).toEqual([
      { text: "安装", hit: true },
      { text: "与配置", hit: false },
    ]);
    expect(splitHighlight("API 与 api", "api")).toEqual([
      { text: "API", hit: true },
      { text: " 与 ", hit: false },
      { text: "api", hit: true },
    ]);
  });

  it("多个关键词的命中区间合并，不重复切段", () => {
    expect(splitHighlight("安装依赖", "安装 依赖")).toEqual([{ text: "安装依赖", hit: true }]);
    expect(splitHighlight("安装依赖", "装配")).toEqual([{ text: "安装依赖", hit: false }]);
    expect(splitHighlight("", "安装")).toEqual([]);
    expect(splitHighlight("标题", "  ")).toEqual([{ text: "标题", hit: false }]);
  });
});

describe("只展开当前标题", () => {
  const outline = outlineOf([
    [1, 0],
    [2, 5],
    [3, 8],
    [2, 12],
    [1, 20],
  ]);

  it("路径是从根到自身的下标链", () => {
    expect(pathIndices(outline, 2)).toEqual([0, 1, 2]);
    // H1 没有上级，路径只有自己
    expect(pathIndices(outline, 4)).toEqual([4]);
    expect(pathIndices(outline, -1)).toEqual([]);
  });

  it("折叠集合只保留当前分支展开", () => {
    // 当前在第一章的 H3 时，祖先 [0][1] 都在路径上，没有可折叠项
    expect([...collapseExceptPath(outline, 2)]).toEqual([]);
    // 当前在第二章 [4] 时，前一章的分支 [0][1] 自动收起
    expect([...collapseExceptPath(outline, 4)].sort()).toEqual([0, 1]);
  });
});

describe("字号规整", () => {
  it("夹在 0.6~1.0 rem 并保留一位小数", () => {
    expect(normalizeFontSize(0.8)).toBe(0.8);
    expect(normalizeFontSize("0.74")).toBe(0.7);
    expect(normalizeFontSize(0.1)).toBe(0.6);
    expect(normalizeFontSize(9)).toBe(1);
    expect(normalizeFontSize("abc")).toBe(TOC_DEFAULT_FONT);
  });
});
