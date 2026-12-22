import { describe, expect, it } from "vitest";
import {
  buildLintOutlinePrompt,
  buildLintRewritePrompt,
  parseLintOutline,
  parseLintPlan,
  planRewriteBatches,
  rewriteOutputBudgetChars,
} from "../src/features/wiki/logic/lint-agent";

const page = {
  path: "AWiki/wiki/ai/agent.md",
  title: "Agent",
  tags: ["ai"],
  body: "# Agent\n\n内容",
};

describe("Wiki 全局体检 · 阶段一（出计划）", () => {
  it("包含问题、索引、目录与规则，并要求只出计划", () => {
    const prompt = buildLintOutlinePrompt({
      root: "AWiki",
      pages: [page],
      issues: [{ kind: "empty-page", path: page.path, detail: "页面没有正文" }],
      index: "- [[AWiki/wiki/ai/agent|Agent]]",
      maxTags: 5,
    });
    expect(prompt).toContain("empty-page");
    expect(prompt).toContain("AWiki/wiki/ai/agent.md");
    expect(prompt).toContain("标签：ai");
    expect(prompt).toContain("标签最多 5 个");
    expect(prompt).toContain("只输出一个 JSON 对象");
    expect(prompt).toContain("不要写任何页面正文");
    expect(prompt).toContain('"rewrite"');
  });

  it("超长正文按预算截断", () => {
    const prompt = buildLintOutlinePrompt({
      root: "",
      pages: [{ ...page, body: "x".repeat(5000) }],
      issues: [],
      index: "",
      maxTags: 3,
    });
    expect(prompt).toContain("（已截断）");
  });

  it("阶段一有自己的预算上限：传改写预算也不会读十几万字", () => {
    const pages = Array.from({ length: 60 }, (_, i) => ({
      path: `AWiki/wiki/p${i}.md`,
      title: `P${i}`,
      tags: ["t"],
      body: "正".repeat(3000),
    }));
    const prompt = buildLintOutlinePrompt({
      root: "AWiki",
      pages,
      issues: [],
      index: "i".repeat(50_000),
      maxTags: 5,
      maxChars: 160_000,
    });
    // 目录 60 行 + 2.4 万字节选 + 8 千字索引；远小于 16 万字的改写预算
    expect(prompt.length).toBeLessThan(40_000);
    expect(prompt).toContain("索引过长，已截断");
  });

  it("解析计划：只保留存在的页面，路径越界直接忽略", () => {
    const outline = parseLintOutline(
      JSON.stringify({
        summary: "合并重复",
        rewrite: ["wiki/ai/agent.md", "wiki/ai/other.md", "../evil.md"],
        delete: ["wiki/ai/old.md", "wiki/ai/missing.md"],
      }),
      "AWiki",
      ["AWiki/wiki/ai/agent.md", "AWiki/wiki/ai/old.md"],
    );
    expect(outline.summary).toBe("合并重复");
    expect(outline.rewrite).toEqual(["AWiki/wiki/ai/agent.md"]);
    expect(outline.delete).toEqual(["AWiki/wiki/ai/old.md"]);
  });

  it("计划里的坏 JSON 直接报错", () => {
    expect(() => parseLintOutline("not json", "AWiki", [])).toThrow(/不是合法 JSON/);
  });
});

describe("Wiki 全局体检 · 阶段二（改写）", () => {
  it("只给本批全文，不再发索引，也不要求 needFull", () => {
    const prompt = buildLintRewritePrompt({
      root: "AWiki",
      pages: [{ ...page, body: "y".repeat(4000) }],
      issues: [
        { kind: "empty-page", path: page.path, detail: "本轮页面" },
        { kind: "empty-page", path: "AWiki/wiki/other.md", detail: "别的页面" },
      ],
      maxTags: 3,
    });
    expect(prompt).toContain("改写阶段");
    expect(prompt).not.toContain("当前 Wiki 索引");
    expect(prompt).not.toContain("needFull");
    expect(prompt).not.toContain("别的页面");
    expect(prompt).not.toContain("（已截断）");
  });

  it("多批时标出批次", () => {
    const prompt = buildLintRewritePrompt({
      root: "AWiki",
      pages: [page],
      issues: [],
      maxTags: 3,
      batch: 2,
      batches: 3,
    });
    expect(prompt).toContain("第 2/3 批");
  });

  it("按预算分批，每批至少一页", () => {
    const pages = [
      { ...page, path: "AWiki/wiki/a.md", body: "a".repeat(3000) },
      { ...page, path: "AWiki/wiki/b.md", body: "b".repeat(3000) },
      { ...page, path: "AWiki/wiki/c.md", body: "c".repeat(3000) },
    ];
    const batches = planRewriteBatches(pages, 7000, 12_000);
    expect(batches.map((batch) => batch.length)).toEqual([2, 1]);
    expect(planRewriteBatches([pages[0]], 100, 12_000)).toHaveLength(1);
  });

  it("改写输出预算随 maxTokens 放大并设下限", () => {
    // 8192 token ≈ 11468 字符；16384 ≈ 22937 字符；极低配置仍有 4000 字符下限
    expect(rewriteOutputBudgetChars(8192)).toBe(11468);
    expect(rewriteOutputBudgetChars(16384)).toBe(22937);
    expect(rewriteOutputBudgetChars(100)).toBe(4000);
  });
});

describe("Wiki 全局体检结果解析", () => {
  it("解析更新页面与删除列表", () => {
    const plan = parseLintPlan(
      JSON.stringify({
        summary: "合并重复",
        pages: [
          {
            path: "wiki/ai/agent.md",
            title: "Agent",
            content: "# Agent\n\n合并后",
            tags: ["AI", "ai"],
            action: "update",
          },
        ],
        delete: ["AWiki/wiki/ai/old.md"],
      }),
      "AWiki",
      5,
      ["AWiki/wiki/ai/agent.md", "AWiki/wiki/ai/old.md"],
    );
    expect(plan.summary).toBe("合并重复");
    expect(plan.pages[0].path).toBe("AWiki/wiki/ai/agent.md");
    expect(plan.pages[0].tags).toEqual(["ai"]);
    expect(plan.delete).toEqual(["AWiki/wiki/ai/old.md"]);
  });

  it("允许没有页面改动（只看不改）", () => {
    const plan = parseLintPlan(
      '{"summary":"结构正常","pages":[],"delete":[]}',
      "AWiki",
      5,
      [],
    );
    expect(plan.pages).toEqual([]);
    expect(plan.delete).toEqual([]);
  });

  it("拒绝越界路径与不存在的删除目标", () => {
    expect(() =>
      parseLintPlan('{"pages":[{"path":"../evil.md","content":"x"}]}', "AWiki", 5, []),
    ).toThrow(/路径不合法/);
    expect(() =>
      parseLintPlan('{"pages":[],"delete":["AWiki/wiki/missing.md"]}', "AWiki", 5, []),
    ).toThrow(/只能删除已存在的 Wiki 页面/);
    expect(() => parseLintPlan("not json", "AWiki", 5, [])).toThrow(/不是合法 JSON/);
  });

  it("路径含 # 时规整为 CSharp 并同步改写正文链接", () => {
    const plan = parseLintPlan(
      JSON.stringify({
        summary: "",
        pages: [
          {
            path: "ai/C#笔记.md",
            title: "C# 笔记",
            content: "# C# 笔记\n见 [[ai/C#笔记|C# 笔记]]",
          },
        ],
        delete: [],
      }),
      "AWiki",
      5,
      [],
    );
    expect(plan.pages[0].path).toBe("AWiki/wiki/ai/CSharp笔记.md");
    expect(plan.pages[0].content).toContain("[[ai/CSharp笔记|C# 笔记]]");
  });

  it("拒绝空正文，避免把原页面清空", () => {
    expect(() =>
      parseLintPlan(
        '{"pages":[{"path":"AWiki/wiki/ai/agent.md","content":"   "}]}',
        "AWiki",
        5,
        ["AWiki/wiki/ai/agent.md"],
      ),
    ).toThrow(/页面内容为空/);
  });
});
