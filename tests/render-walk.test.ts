import { describe, expect, it, vi } from "vitest";
import { parseMarkdown } from "../src/features/export/markdown/parse";
import {
  listItemText,
  walkRoot,
  type ListItemMarker,
  type MissingImageReport,
  type Renderer,
  type TableRowModel,
} from "../src/features/export/render/walk";
import type { InlineFormat } from "../src/features/export/render/types";
import type { ImageResolver } from "../src/features/export/images/resolve";

/** 解析阶段不依赖真实 Vault：所有图片都当作「找不到」 */
const missingResolver = {
  resolve: async () => ({ error: "测试环境无图片" }),
} as unknown as ImageResolver;

interface Sink {
  missing: MissingImageReport[];
  tables: TableRowModel<string>[];
  resolveCalls: string[];
}

function createRecorder(sink: Sink, overrides: Partial<Renderer<string, string>> = {}): Renderer<string, string> {
  return {
    text: (value) => value,
    inlineCode: (value) => `<c>${value}</c>`,
    lineBreak: () => "<br>",
    image: () => "[IMG]",
    missing: (label) => `[MISSING:${label}]`,
    heading: (depth, inline) => [`<h${depth}>${inline.join("")}</h${depth}>`],
    paragraph: (inline, options) => [
      `<p>${options.marker ? listItemText(options.marker) : ""}${inline.join("")}</p>`,
    ],
    code: (value) => [`<pre>${value}</pre>`],
    thematicBreak: () => ["<hr>"],
    blockquote: (children) => [`<bq>${children.join("")}</bq>`],
    list: (items, meta) =>
      [
        `<${meta.ordered ? "ol" : "ul"}>${items
          .map((item) => `<li>${item.blocks.join("")}</li>`)
          .join("")}</>`,
      ],
    table: (rows) => {
      sink.tables.push(...rows);
      return [`<table rows="${rows.length}" header="${String(rows[0]?.header)}"/>`];
    },
    fallbackText: (text) => [`<p>${text}</p>`],
    ...overrides,
  };
}

async function render(markdown: string, overrides: Partial<Renderer<string, string>> = {}) {
  const sink: Sink = { missing: [], tables: [], resolveCalls: [] };
  const blocks = await walkRoot<string, string>(
    parseMarkdown(markdown),
    {
      resolver: missingResolver,
      onMissing: (report) => sink.missing.push(report),
    },
    createRecorder(sink, overrides),
  );
  return { html: blocks.join(""), sink, blocks };
}

describe("共享遍历层", () => {
  it("标题与段落", async () => {
    const { html } = await render("# 一级\n\n### 三级\n\n正文**加粗**");
    expect(html).toContain("<h1>一级</h1>");
    expect(html).toContain("<h3>三级</h3>");
    expect(html).toContain("正文加粗");
  });

  it("无序 / 有序列表与嵌套层级", async () => {
    const unordered = await render("- a\n- b");
    expect(unordered.html).toContain("<ul>");
    expect(unordered.html).toContain("• a");

    const ordered = await render("1. 一\n2. 二");
    expect(ordered.html).toContain("<ol>");
    expect(ordered.html).toContain("1. 一");
    expect(ordered.html).toContain("2. 二");

    const nested = await render("- a\n  - b");
    expect(nested.html.match(/<ul>/g)?.length).toBe(2);
  });

  it("GFM 任务列表用 ☑ / ☐ 替换 bullet", async () => {
    const { html } = await render("- [x] 已完成\n- [ ] 未完成\n- 普通项");
    expect(html).toContain("☑ 已完成");
    expect(html).toContain("☐ 未完成");
    expect(html).toContain("• 普通项");
  });

  it("列表项首段带语义标记，同项后续段落只带层级", async () => {
    const markers: (ListItemMarker | undefined)[] = [];
    const levels: (number | undefined)[] = [];
    await render("1. 首段\n\n   续段\n2. 第二项", {
      paragraph: (inline, options) => {
        markers.push(options.marker);
        levels.push(options.indentLevel);
        return [`<p>${inline.join("")}</p>`];
      },
    });

    expect(markers).toHaveLength(3);
    expect(markers[0]).toMatchObject({ kind: "ordered", level: 0, start: 1, index: 1 });
    // 同一项的第二段不重复编号，但仍保留层级用于缩进
    expect(markers[1]).toBeUndefined();
    expect(markers[2]).toMatchObject({ kind: "ordered", index: 2 });
    expect(levels).toEqual([0, 0, 0]);
  });

  it("相邻列表的 listId 不同，避免 Word 把两个列表续编号", async () => {
    const ids: number[] = [];
    await render("1. a\n2. b\n\n中间段落\n\n1. c", {
      paragraph: (inline, options) => {
        if (options.marker?.kind === "ordered") ids.push(options.marker.listId);
        return [`<p>${inline.join("")}</p>`];
      },
    });

    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("有序列表保留起始序号与层级", async () => {
    const markers: ListItemMarker[] = [];
    const collect: Partial<Renderer<string, string>> = {
      paragraph: (inline, options) => {
        if (options.marker) markers.push(options.marker);
        return [`<p>${inline.join("")}</p>`];
      },
    };

    await render("3. 三\n4. 四", collect);
    expect(markers.map((item) => item.index)).toEqual([3, 4]);
    expect(markers.every((item) => item.start === 3)).toBe(true);

    markers.length = 0;
    await render("- a\n  - b", collect);
    expect(markers.map((item) => item.kind)).toEqual(["bullet", "bullet"]);
    expect(markers.map((item) => item.level)).toEqual([0, 1]);
  });

  it("表格首行标记为表头", async () => {
    const { sink, html } = await render("| 列 1 | 列 2 |\n|---|---|\n| a | b |");
    expect(html).toContain("<table rows=\"2\" header=\"true\"/>");
    expect(sink.tables).toHaveLength(2);
    expect(sink.tables[0].header).toBe(true);
    expect(sink.tables[1].header).toBe(false);
    expect(sink.tables[0].cells).toHaveLength(2);
  });

  it("引用块、代码块与分隔线", async () => {
    const { html } = await render("> 引用内容\n\n```js\nconst a = 1;\n```\n\n---");
    expect(html).toContain("<bq>");
    expect(html).toContain("引用内容");
    expect(html).toContain("<pre>const a = 1;</pre>");
    expect(html).toContain("<hr>");
  });

  it("图片缺失时上报，并输出占位文本", async () => {
    const { sink, html } = await render("![说明](nope.png)\n\n![[pic.png]]");
    expect(sink.missing).toHaveLength(2);
    expect(sink.missing.map((item) => item.linkpath)).toEqual(["nope.png", "pic.png"]);
    expect(html).toContain("[MISSING:");
  });

  it("脚注引用在正文留标记，定义在文末渲染", async () => {
    const { html } = await render("正文[^1]\n\n[^1]: 这是脚注正文。");
    expect(html).toContain("[1]");
    expect(html).toContain("这是脚注正文");
    // 脚注定义统一追加在文末，前面有分隔线
    expect(html.indexOf("这是脚注正文")).toBeGreaterThan(html.indexOf("正文"));
  });

  it("引用式链接与引用式图片不静默丢文本", async () => {
    const { html, sink } = await render(
      "引用式 [链接文字][ref] 与图片 ![替代文字][img]\n\n[ref]: https://example.com\n[img]: ./x.png",
    );
    expect(html).toContain("链接文字");
    expect(html).toContain("替代文字");
    // 引用式图片当前只保留 alt，不解析 definition，因此不应触发缺失上报
    expect(sink.missing).toHaveLength(0);
  });

  it("空笔记返回空块列表", async () => {
    const { blocks } = await render("");
    expect(blocks).toEqual([]);
  });

  it("单个块渲染失败不影响其余内容", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { html } = await render("# 会失败的标题\n\n正常段落", {
        heading: () => {
          throw new Error("模拟渲染失败");
        },
      });
      expect(html).not.toContain("会失败的标题");
      expect(html).toContain("正常段落");
    } finally {
      warn.mockRestore();
    }
  });

  it("块级 HTML 保留可见文本，不整块丢弃", async () => {
    const { html } = await render("<div>块级内容</div>\n\n后续段落");
    expect(html).toContain("块级内容");
    expect(html).toContain("后续段落");
    expect(html).not.toContain("<div>");
  });

  it("块级 HTML 的 script/style 内容不算可见文本", async () => {
    const { html } = await render("<script>alert('x')</script><style>.a{}</style>\n\n正文");
    expect(html).not.toContain("alert");
    expect(html).not.toContain(".a{}");
    expect(html).toContain("正文");
  });

  it("行内 <br> 转成换行", async () => {
    const { html } = await render("上<br>下");
    expect(html).toContain("<br>");
    expect(html).toContain("上");
    expect(html).toContain("下");
  });

  it("Obsidian 注释 %%…%% 不进入导出", async () => {
    const { html } = await render("可见%%这是注释%%可见");
    expect(html).toBe("<p>可见可见</p>");
  });

  it("==高亮== 转成 highlight 格式，标记本身不出现", async () => {
    const pieces: { text: string; highlight: boolean }[] = [];
    const { html } = await render("前==重点==后", {
      text: (value: string, format: InlineFormat) => {
        pieces.push({ text: value, highlight: Boolean(format.highlight) });
        return value;
      },
    });

    expect(html).toBe("<p>前重点后</p>");
    expect(pieces).toEqual([
      { text: "前", highlight: false },
      { text: "重点", highlight: true },
      { text: "后", highlight: false },
    ]);
  });

  it("跨行内节点的高亮宁可不高亮也不能吞字", async () => {
    const { html } = await render("==**加粗**==");
    expect(html).toContain("加粗");
  });
});
