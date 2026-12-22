import { describe, expect, it } from "vitest";
import { initWiki, type WikiIO } from "../src/features/wiki/logic/scaffold";
import { renderIndex } from "../src/features/wiki/logic/indexgen";
import { appendLogContent, formatLogEntry, LOG_HEADER } from "../src/features/wiki/logic/log";
import { formatLintReport, guardLintDeletes, lintWiki } from "../src/features/wiki/logic/lint";
import { parseIngestResponse, validateIngestPages } from "../src/features/wiki/logic/ingest";
import { legacyArchivePath } from "../src/features/wiki/logic/paths";
import { buildQueryPrompt, selectQueryContext } from "../src/features/wiki/logic/query";
import { renderTodo, syncTodo } from "../src/features/wiki/logic/todo";

class MemoryIO implements WikiIO {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();

  async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.dirs.has(path);
  }

  async mkdir(path: string): Promise<void> {
    this.dirs.add(path);
  }

  async write(path: string, data: string): Promise<void> {
    this.files.set(path, data);
  }

  async read(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error(`文件不存在：${path}`);
    return value;
  }
}

const ROOT = "LLM Wiki";

describe("Wiki 初始化", () => {
  it("创建目录、索引与日志，重复执行跳过", async () => {
    const io = new MemoryIO();
    const first = await initWiki(io, ROOT, 0);
    expect(first.created).toEqual(
      expect.arrayContaining([
        "LLM Wiki/raw",
        "LLM Wiki/wiki",
        "LLM Wiki/drafts",
        "LLM Wiki/legacy",
        "LLM Wiki/index.md",
        "LLM Wiki/log.md",
      ]),
    );
    expect(io.files.get("LLM Wiki/index.md")).toContain("# LLM Wiki 索引");
    expect(io.files.get("LLM Wiki/log.md")).toContain("# LLM Wiki 操作日志");

    const second = await initWiki(io, ROOT, 0);
    expect(second.created).toEqual([]);
    expect(second.skipped.length).toBeGreaterThanOrEqual(6);
  });

  it("按传入的目录列表创建，支持自定义子目录", async () => {
    const io = new MemoryIO();
    await initWiki(io, ROOT, 0, ["raw", "wiki", "notes/ideas", "notes/ideas"]);

    expect(io.dirs.has("LLM Wiki/raw")).toBe(true);
    expect(io.dirs.has("LLM Wiki/wiki")).toBe(true);
    expect(io.dirs.has("LLM Wiki/notes/ideas")).toBe(true);
    expect(io.dirs.has("LLM Wiki/drafts")).toBe(false);
    expect(io.dirs.has("LLM Wiki/legacy")).toBe(false);
  });
});

describe("Wiki legacy 归档", () => {
  it("按月分目录并保留原文件名", () => {
    const at = new Date(2026, 11, 3, 12).getTime();
    expect(legacyArchivePath(ROOT, "LLM Wiki/raw/子目录/文章.md", at)).toBe(
      "LLM Wiki/legacy/2026-12/文章.md",
    );
  });
});

describe("Wiki 索引", () => {
  it("按目录分组生成链接", () => {
    const content = renderIndex(
      [
        { path: "LLM Wiki/wiki/主题/A.md", title: "A" },
        { path: "LLM Wiki/wiki/根.md" },
      ],
      0,
    );
    expect(content).toContain("## 主题");
    expect(content).toContain("- [[LLM Wiki/wiki/主题/A|A]]");
    expect(content).toContain("## 根目录");
  });

  it("空列表给出占位", () => {
    expect(renderIndex([], 0)).toContain("（暂无页面）");
  });
});

describe("Wiki 日志", () => {
  it("追加记录并保留表头", () => {
    const entry = formatLogEntry("ingest", "写入 2 页", 0);
    const content = appendLogContent(null, entry);
    expect(content.startsWith(LOG_HEADER.trimEnd())).toBe(true);
    expect(content).toContain("**ingest** 写入 2 页");

    const next = appendLogContent(content, formatLogEntry("lint", "0 问题", 0));
    expect(next.split("**ingest**").length).toBe(2);
  });
});

describe("Wiki ingest", () => {
  it("解析带代码块的 JSON", () => {
    const raw = '```json\n{"summary":"总结","pages":[{"path":"主题/A.md","title":"A","content":"# A"}]}\n```';
    expect(parseIngestResponse(raw)).toEqual({
      summary: "总结",
      pages: [{ path: "主题/A.md", title: "A", content: "# A", tags: [] }],
    });
  });

  it("非法 JSON 抛错", () => {
    expect(() => parseIngestResponse("not json")).toThrow(/不是合法 JSON/);
  });

  it("缺少页面抛错", () => {
    expect(() => parseIngestResponse('{"summary":"x","pages":[]}')).toThrow(/未返回任何页面/);
  });

  it("路径规整并阻止越界 / 重复", () => {
    const pages = validateIngestPages(ROOT, [
      { path: "主题/A.md", title: "A", content: "# A" },
      { path: "wiki/主题/B.md", title: "B", content: "# B" },
    ]);
    expect(pages.map((page) => page.path)).toEqual([
      "LLM Wiki/wiki/主题/A.md",
      "LLM Wiki/wiki/主题/B.md",
    ]);

    const safePages = validateIngestPages(ROOT, [
      {
        path: "开发工具/C#工业视觉学习路线.md",
        title: "C# 工业视觉学习路线",
        content: "# C# 工业视觉学习路线\n[[开发工具/C#工业视觉学习路线|C# 工业视觉学习路线]]",
      },
      {
        path: "开发工具/OpenCV.md",
        title: "OpenCV",
        content: "# OpenCV\n[[开发工具/C#工业视觉学习路线|C# 工业视觉学习路线]]",
      },
    ]);
    expect(safePages.map((page) => page.path)).toEqual([
      "LLM Wiki/wiki/开发工具/CSharp工业视觉学习路线.md",
      "LLM Wiki/wiki/开发工具/OpenCV.md",
    ]);
    for (const page of safePages) {
      expect(page.content).toContain("[[开发工具/CSharp工业视觉学习路线|C# 工业视觉学习路线]]");
    }

    expect(() =>
      validateIngestPages(ROOT, [{ path: "../x.md", title: "X", content: "" }]),
    ).toThrow(/不合法/);
    expect(() =>
      validateIngestPages(ROOT, [
        { path: "A.md", title: "A", content: "" },
        { path: "wiki/A.md", title: "A2", content: "" },
      ]),
    ).toThrow(/重复/);
  });
});

describe("Wiki 体检", () => {
  it("报告断链、缺标题、重复标题与空页面", () => {
    const issues = lintWiki([
      { path: "LLM Wiki/wiki/a.md", content: "# A\n[[b]]" },
      { path: "LLM Wiki/wiki/b.md", content: "# B\n[[missing]]" },
      { path: "LLM Wiki/wiki/c.md", content: "没有标题" },
      { path: "LLM Wiki/wiki/d.md", content: "# A" },
      { path: "LLM Wiki/wiki/e.md", content: "" },
    ]);
    const kinds = issues.map((issue) => issue.kind);
    expect(kinds).toContain("broken-link");
    expect(kinds).toContain("missing-title");
    expect(kinds).toContain("duplicate-title");
    expect(kinds).toContain("empty-page");
    expect(formatLintReport(issues)).toContain("Wiki 体检");
  });

  it("通过时给出明确提示", () => {
    const issues = lintWiki([{ path: "LLM Wiki/wiki/a.md", content: "# A\n正文" }]);
    expect(issues).toEqual([]);
    expect(formatLintReport(issues)).toContain("通过");
  });

  it("只有标题的空文档也算空页面，且文件名含 # 时报告 invalid-path", () => {
    const issues = lintWiki([
      { path: "LLM Wiki/wiki/C.md", content: "# C" },
      { path: "LLM Wiki/wiki/开发工具/C#路线.md", content: "# C# 路线\n正文" },
    ]);
    const empty = issues.filter((issue) => issue.kind === "empty-page");
    expect(empty.map((issue) => issue.path)).toEqual(["LLM Wiki/wiki/C.md"]);
    expect(empty[0].detail).toContain("只有标题");
    const invalid = issues.filter((issue) => issue.kind === "invalid-path");
    expect(invalid.map((issue) => issue.path)).toEqual(["LLM Wiki/wiki/开发工具/C#路线.md"]);
    expect(invalid[0].detail).toContain("CSharp");
    expect(invalid[0].detail).toContain("#");
    expect(issues.some((issue) => issue.kind === "orphan-page" && issue.path.endsWith("C.md"))).toBe(false);
  });

  it("遗留的 # 文件名断链：报告完整原链接并提示改 Sharp；空占位页 C.md 不能掩盖断链", () => {
    const issues = lintWiki([
      {
        path: "LLM Wiki/wiki/开发工具/OpenCvSharp4图像处理基础.md",
        content: "# OpenCvSharp4\n属于 [[wiki/开发工具/C#工业视觉学习路线|C# 路线]] 的基础阶段",
      },
      {
        path: "LLM Wiki/wiki/C.md",
        content: "",
      },
      {
        path: "LLM Wiki/wiki/开发工具/OpenCvSharp4图像处理基础C.md",
        content: "# 另一个页面\n[[wiki/开发工具/C#工业视觉学习路线|C# 路线]]",
      },
    ]);
    const broken = issues.filter((issue) => issue.kind === "broken-link");
    // 两条指向 C#工业视觉学习路线 的链接都应被报出
    expect(broken.filter((issue) => issue.detail.includes("C#工业视觉学习路线"))).toHaveLength(2);
    const first = broken.find((issue) => issue.path.includes("OpenCvSharp4图像处理基础.md"));
    expect(first?.detail).toContain("[[wiki/开发工具/C#工业视觉学习路线]]");
    expect(first?.detail).toContain("Sharp");
    // 不把 C.md 当成有效链接目标记入入链：C.md 是空页仍报 empty-page
    expect(issues.some((issue) => issue.kind === "empty-page" && issue.path.endsWith("C.md"))).toBe(
      true,
    );
  });

  it("空占位页 C.md 存在时，[[C#笔记]] 仍报断链（标题锚点指向空页无效）", () => {
    const issues = lintWiki([
      { path: "LLM Wiki/wiki/C.md", content: "" },
      { path: "LLM Wiki/wiki/a.md", content: "# A\n见 [[C#笔记]]" },
    ]);
    const broken = issues.filter((issue) => issue.kind === "broken-link");
    expect(broken).toHaveLength(1);
    expect(broken[0].detail).toContain("[[C#笔记]]");
    expect(broken[0].detail).toContain("C.md");
  });

  it("删除安全闸：仍有页面指向待删页时不删，改写去掉链接后才放行", () => {
    const pages = [
      { path: "LLM Wiki/wiki/a.md", content: "# A\n[[wiki/开发工具/C#工业视觉学习路线|C# 路线]]" },
      { path: "LLM Wiki/wiki/b.md", content: "# B\n[[wiki/开发工具/C#工业视觉学习路线.md]]" },
      { path: "LLM Wiki/wiki/c.md", content: "# C\n普通正文" },
    ];
    const target = "LLM Wiki/wiki/开发工具/C#工业视觉学习路线.md";
    const guarded = guardLintDeletes([target], pages);
    expect(guarded.keep).toEqual([]);
    expect(guarded.blocked).toEqual([target]);

    const rewritten = pages.map((page) =>
      page.path.endsWith("/a.md") ? { ...page, content: "# A\n见 [[wiki/开发工具/OpenCvSharp4图像处理基础]]" } : page,
    );
    // b 仍指向旧页，依旧拦住
    expect(guardLintDeletes([target], rewritten).blocked).toEqual([target]);

    const clean = rewritten.map((page) =>
      page.path.endsWith("/b.md") ? { ...page, content: "# B\n见 [[wiki/开发工具/CSharp工业视觉学习路线]]" } : page,
    );
    const allowed = guardLintDeletes([target], clean);
    expect(allowed.keep).toEqual([target]);
    expect(allowed.blocked).toEqual([]);

    // 属性里的链接同样算引用
    const fm = [
      { path: "LLM Wiki/wiki/x.md", content: "---\nauthor: '[[wiki/开发工具/C#工业视觉学习路线]]'\n---\n# X\n正文" },
    ];
    expect(guardLintDeletes([target], fm).blocked).toEqual([target]);
  });

  it("报告孤儿页：没有任何其他页面链接到它（自己和代码块里的链接不算）", () => {
    const issues = lintWiki([
      { path: "LLM Wiki/wiki/a.md", content: "# A\n[[b]]" },
      { path: "LLM Wiki/wiki/b.md", content: "# B\n[[LLM Wiki/wiki/a|A]]\n[[d]]" },
      { path: "LLM Wiki/wiki/c.md", content: "# C\n普通正文" },
      { path: "LLM Wiki/wiki/d.md", content: "# D\n```\n[[c]]\n```\n[[a]]" },
    ]);
    const orphans = issues.filter((issue) => issue.kind === "orphan-page");
    expect(orphans.map((issue) => issue.path)).toEqual(["LLM Wiki/wiki/c.md"]);
    expect(orphans[0].detail).toContain("没有其他页面链接到它");
  });

  it("报告中文加粗失效（CommonMark flanking），正确的写法与代码里的 ** 不报", () => {
    const bad = lintWiki([
      {
        path: "LLM Wiki/wiki/a.md",
        content: "# A\n这个**生态位（萝卜坑）**的分配很重要",
      },
    ]);
    const bold = bad.filter((issue) => issue.kind === "cjk-bold");
    expect(bold).toHaveLength(1);
    expect(bold[0].detail).toContain("第 2 行");
    expect(bold[0].detail).toContain("闭合 ** 后补半角空格");

    const both = lintWiki([
      { path: "LLM Wiki/wiki/b.md", content: "# B\n甲**「重点」**乙" },
    ]);
    expect(both.find((issue) => issue.kind === "cjk-bold")?.detail).toContain("两侧 ** 都紧贴标点");

    const ok = lintWiki([
      {
        path: "LLM Wiki/wiki/c.md",
        content: [
          "# C",
          "",
          "**生态位（萝卜坑）** 的分配很重要",
          "**重点** 和 **👍 赞** 都没问题",
          "行内代码 `**生态位（萝卜坑）**的分配` 不算",
          "```md",
          "**生态位（萝卜坑）**的分配",
          "```",
        ].join("\n"),
      },
    ]);
    expect(ok.filter((issue) => issue.kind === "cjk-bold")).toEqual([]);
  });
});

describe("Wiki 检索", () => {
  it("按命中打分并拼接上下文", () => {
    const result = selectQueryContext(
      [
        { path: "LLM Wiki/wiki/index.md", content: "目录" },
        { path: "LLM Wiki/wiki/a.md", title: "苹果", content: "苹果 苹果 香蕉" },
        { path: "LLM Wiki/wiki/b.md", title: "香蕉", content: "香蕉" },
      ],
      "苹果",
      10_000,
    );
    expect(result.docs[0].path).toBe("LLM Wiki/wiki/a.md");
    expect(result.text).toContain("## [[LLM Wiki/wiki/a|苹果]]");
    expect(result.truncated).toBe(false);
  });

  it("预算不足时截断", () => {
    const long = "苹".repeat(5000);
    const result = selectQueryContext(
      [{ path: "LLM Wiki/wiki/a.md", title: "A", content: long }],
      "苹",
      1000,
    );
    expect(result.truncated).toBe(true);
  });

  it("提问提示词要求 wikilink 标注来源，归档只提建议等确认", () => {
    const prompt = buildQueryPrompt(
      "苹果有什么营养？",
      "## [[LLM Wiki/wiki/a|苹果]]\n\n苹果含维生素。",
    );
    expect(prompt).toContain("只依据");
    expect(prompt).toContain("[[页面相对路径|页面标题]]");
    expect(prompt).toContain("来源：");
    expect(prompt).toContain("建议归档");
    expect(prompt).toContain("用户确认前");
    expect(prompt).toContain("问题：苹果有什么营养？");
    expect(prompt).toContain("[[LLM Wiki/wiki/a|苹果]]");
  });
});

describe("Wiki 待办", () => {
  it("渲染计划状态", () => {
    const content = renderTodo(
      [
        { content: "收集资料", status: "completed" },
        { content: "写页面", status: "in_progress" },
      ],
      0,
    );
    expect(content).toContain("- [x] 收集资料");
    expect(content).toContain("- [ ] ⏳ 写页面");
  });

  it("保留手动段落", () => {
    const content = syncTodo(
      "# LLM 待办\n\n## 手动待办\n- [ ] 自己加的",
      [{ content: "自动", status: "pending" }],
      0,
    );
    expect(content).toContain("- [ ] 自动");
    expect(content).toContain("## 手动待办");
    expect(content).toContain("- [ ] 自己加的");
  });
});
