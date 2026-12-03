import { describe, expect, it } from "vitest";
import { initWiki, type WikiIO } from "../src/features/wiki/logic/scaffold";
import { renderIndex } from "../src/features/wiki/logic/indexgen";
import { appendLogContent, formatLogEntry, LOG_HEADER } from "../src/features/wiki/logic/log";
import { formatLintReport, lintWiki } from "../src/features/wiki/logic/lint";
import { parseIngestResponse, validateIngestPages } from "../src/features/wiki/logic/ingest";
import { legacyArchivePath } from "../src/features/wiki/logic/paths";
import { selectQueryContext } from "../src/features/wiki/logic/query";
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
    const issues = lintWiki([{ path: "LLM Wiki/wiki/a.md", content: "# A" }]);
    expect(issues).toEqual([]);
    expect(formatLintReport(issues)).toContain("通过");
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
