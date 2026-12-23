import { describe, expect, it } from "vitest";
import {
  buildLintAgentRewritePrompt,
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


describe("Wiki 全局体检 · 补丁改写协议与 ACP 直写", () => {
  it("默认改写提示词要求补丁 edits（old → new），整页模式要求 content", () => {
    const patch = buildLintRewritePrompt({
      root: "AWiki",
      pages: [page],
      issues: [],
      maxTags: 3,
    });
    expect(patch).toContain('"edits"');
    expect(patch).toContain('"old"');
    expect(patch).toContain("恰好出现一次");
    const full = buildLintRewritePrompt({
      root: "AWiki",
      pages: [page],
      issues: [],
      maxTags: 3,
      mode: "full",
    });
    expect(full).toContain("完整正文");
    expect(full).not.toContain('"edits"');
  });

  it("ACP 直写提示词只列目标页并禁止越界 / 删除 / 终端", () => {
    const prompt = buildLintAgentRewritePrompt({
      root: "AWiki",
      targets: [{ path: page.path, title: page.title, tags: page.tags }],
      issues: [
        { kind: "cjk-bold", path: page.path, detail: "加粗失效" },
        { kind: "broken-link", path: "AWiki/wiki/other.md", detail: "别的页面" },
      ],
      maxTags: 5,
      plan: "合并重复页",
    });
    expect(prompt).toContain("AWiki/wiki/ai/agent.md｜Agent｜ai");
    expect(prompt).toContain("加粗失效");
    expect(prompt).not.toContain("别的页面");
    expect(prompt).toContain("禁止新建、重命名或删除文件");
    expect(prompt).toContain("不要执行任何终端命令");
    expect(prompt).toContain("插件会在你完成后按计划处理删除");
    expect(prompt).toContain("每页最多 5 个");
    expect(prompt).toContain("合并重复页");
  });

  it("补丁协议：按 edits 顺序应用，保留 frontmatter 与标签规范化", () => {
    const original =
      "---\ntags: [ai]\n---\n# Agent\n\n旧的一句话。\n\n**生态位（萝卜坑）**的分配";
    const plan = parseLintPlan(
      JSON.stringify({
        summary: "补丁改写",
        pages: [
          {
            path: "wiki/ai/agent.md",
            tags: ["AI"],
            edits: [
              { old: "旧的一句话。", new: "新的一句话。" },
              { old: "**生态位（萝卜坑）**的分配", new: "**生态位（萝卜坑）** 的分配" },
            ],
          },
        ],
        delete: [],
      }),
      "AWiki",
      5,
      ["AWiki/wiki/ai/agent.md"],
      { "AWiki/wiki/ai/agent.md": original },
    );
    expect(plan.pages[0].content).toContain("新的一句话。");
    expect(plan.pages[0].content).not.toContain("旧的一句话。");
    expect(plan.pages[0].content).toContain("**生态位（萝卜坑）** 的分配");
    expect(plan.pages[0].content).toContain("tags: [ai]");
    expect(plan.pages[0].tags).toEqual(["ai"]);
  });

  it("补丁找不到片段 / 出现多次 / 缺原页 / 结果为空都报错", () => {
    const originals = { "AWiki/wiki/ai/agent.md": "# Agent\n\n重复\n\n重复\n" };
    const existing = ["AWiki/wiki/ai/agent.md"];
    expect(() =>
      parseLintPlan(
        JSON.stringify({ pages: [{ path: "wiki/ai/agent.md", edits: [{ old: "不存在", new: "x" }] }] }),
        "AWiki",
        5,
        existing,
        originals,
      ),
    ).toThrow(/补丁应用失败.*未在页面中找到/);
    expect(() =>
      parseLintPlan(
        JSON.stringify({ pages: [{ path: "wiki/ai/agent.md", edits: [{ old: "重复", new: "x" }] }] }),
        "AWiki",
        5,
        existing,
        originals,
      ),
    ).toThrow(/出现 2 次/);
    expect(() =>
      parseLintPlan(
        JSON.stringify({ pages: [{ path: "wiki/ai/agent.md", edits: [{ old: "# Agent", new: "x" }] }] }),
        "AWiki",
        5,
        existing,
      ),
    ).toThrow(/找不到原页面内容/);
    expect(() =>
      parseLintPlan(
        JSON.stringify({ pages: [{ path: "wiki/ai/agent.md", edits: [{ old: "# Agent", new: "   " }] }] }),
        "AWiki",
        5,
        existing,
        { "AWiki/wiki/ai/agent.md": "# Agent" },
      ),
    ).toThrow(/页面内容为空/);
  });

  it("content 优先于 edits；edits 为空数组视为本页无需改动", () => {
    const plan = parseLintPlan(
      JSON.stringify({
        pages: [
          { path: "wiki/ai/a.md", content: "# A\n\n整页", edits: [{ old: "不存在", new: "x" }] },
          { path: "wiki/ai/b.md", edits: [] },
        ],
      }),
      "AWiki",
      5,
      ["AWiki/wiki/ai/a.md", "AWiki/wiki/ai/b.md"],
      { "AWiki/wiki/ai/a.md": "# A", "AWiki/wiki/ai/b.md": "# B" },
    );
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0].path).toBe("AWiki/wiki/ai/a.md");
    expect(plan.pages[0].content).toBe("# A\n\n整页");
  });

  it("CRLF 页面按文件换行风格匹配补丁", () => {
    const plan = parseLintPlan(
      JSON.stringify({
        pages: [
          {
            path: "wiki/ai/a.md",
            edits: [{ old: "# A\n\n旧内容", new: "# A\n\n新内容\n第二行" }],
          },
        ],
      }),
      "AWiki",
      5,
      ["AWiki/wiki/ai/a.md"],
      { "AWiki/wiki/ai/a.md": "# A\r\n\r\n旧内容\r\n" },
    );
    expect(plan.pages[0].content).toContain("新内容");
    expect(plan.pages[0].content).toContain("第二行");
    expect(plan.pages[0].content).toContain("\r\n");
  });
});
