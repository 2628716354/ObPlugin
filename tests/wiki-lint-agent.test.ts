import { describe, expect, it } from "vitest";
import { buildLintPrompt, parseLintPlan } from "../src/features/wiki/logic/lint-agent";

const page = {
  path: "AWiki/wiki/ai/agent.md",
  title: "Agent",
  tags: ["ai"],
  body: "# Agent\n\n内容",
};

describe("Wiki 全局体检提示词", () => {
  it("包含问题、索引、页面与规则", () => {
    const prompt = buildLintPrompt({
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
  });

  it("超长正文按预算截断", () => {
    const prompt = buildLintPrompt({
      root: "",
      pages: [{ ...page, body: "x".repeat(5000) }],
      issues: [],
      index: "",
      maxTags: 3,
    });
    expect(prompt).toContain("（已截断）");
  });

  it("补齐轮只给指定页面全文并要求 needFull 兜底", () => {
    const prompt = buildLintPrompt({
      root: "AWiki",
      pages: [{ ...page, body: "y".repeat(4000) }],
      issues: [],
      index: "",
      maxTags: 3,
      round: 2,
      pageChars: 12_000,
    });
    expect(prompt).toContain("补齐轮");
    expect(prompt).not.toContain("（已截断）");
    expect(prompt).toContain("needFull");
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
    expect(plan.needFull).toEqual([]);
  });

  it("收集 needFull：只要存在、没改也没删的页面", () => {
    const plan = parseLintPlan(
      JSON.stringify({
        summary: "需要全文",
        pages: [{ path: "wiki/ai/agent.md", content: "# A" }],
        delete: ["AWiki/wiki/ai/old.md"],
        needFull: [
          "wiki/ai/other.md",
          "wiki/ai/agent.md",
          "AWiki/wiki/ai/old.md",
          "wiki/ai/missing.md",
          "../evil.md",
        ],
      }),
      "AWiki",
      5,
      ["AWiki/wiki/ai/agent.md", "AWiki/wiki/ai/old.md", "AWiki/wiki/ai/other.md"],
    );
    expect(plan.needFull).toEqual(["AWiki/wiki/ai/other.md"]);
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
});
