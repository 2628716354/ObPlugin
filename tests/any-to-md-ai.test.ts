import { describe, expect, it } from "vitest";
import {
  MAX_REWRITE_TOTAL,
  SCORE_HEAD_CHARS,
  SCORE_TAIL_CHARS,
  buildRewritePrompt,
  buildScorePrompt,
  parseScore,
  rewriteWithinBudget,
  sampleForScore,
  splitForRewrite,
  unwrapFence,
} from "../src/features/any-to-md/ai";

describe("AI 打分回复解析", () => {
  it("标准 JSON", () => {
    expect(parseScore('{"score": 8, "reason": "表格错位"}')).toEqual({
      score: 8,
      reason: "表格错位",
    });
  });

  it("允许包一层 ```json 或带前后说明", () => {
    expect(parseScore('评分如下：\n```json\n{"score": 9, "reason": "很好"}\n```')).toEqual({
      score: 9,
      reason: "很好",
    });
    expect(parseScore('{"score":6.4,"reason":""} 以上')).toEqual({ score: 6, reason: "" });
  });

  it("分数写成字符串也能认", () => {
    expect(parseScore('{"score": "7"}')).toEqual({ score: 7, reason: "" });
  });

  it("JSON 坏掉时退回 `score: 8` / `8/10`", () => {
    expect(parseScore("score: 8")).toEqual({ score: 8, reason: "" });
    expect(parseScore("得分：6")).toEqual({ score: 6, reason: "" });
    expect(parseScore("我给 6/10，结构还行")).toEqual({ score: 6, reason: "" });
  });

  it("分数夹到 1~10", () => {
    expect(parseScore('{"score": 0}')?.score).toBe(1);
    expect(parseScore('{"score": 12}')?.score).toBe(10);
    expect(parseScore("0/10")?.score).toBe(1);
  });

  it("认不出分数返回 null（调用方按打分不可用处理）", () => {
    expect(parseScore("")).toBeNull();
    expect(parseScore("这份文档看起来还可以")).toBeNull();
    expect(parseScore('{"reason":"没有分数"}')).toBeNull();
  });
});

describe("打分取样", () => {
  it("短文原样返回", () => {
    expect(sampleForScore("# 标题\n\n正文")).toBe("# 标题\n\n正文");
  });

  it("长文取开头 + 结尾，并标出省略字数", () => {
    const text = `${"头".repeat(SCORE_HEAD_CHARS)}${"中".repeat(5000)}${"尾".repeat(SCORE_TAIL_CHARS)}`;
    const sample = sampleForScore(text);
    expect(sample.startsWith("头".repeat(100))).toBe(true);
    // 结尾一定要看到：页码 / 页脚这类噪音在文末
    expect(sample.endsWith("尾".repeat(100))).toBe(true);
    expect(sample).toContain("中间省略 5000 字");
    expect(sample).not.toContain("中中中");
  });
});

describe("提示词", () => {
  it("打分提示词把硬性缺陷封顶写进契约", () => {
    const prompt = buildScorePrompt({
      fileName: "报告.docx",
      converterName: "anydoc",
      markdown: "# 标题\n\n正文",
    });
    expect(prompt).toContain("报告.docx");
    expect(prompt).toContain("anydoc");
    expect(prompt).toContain("``` 围栏");
    expect(prompt).toContain("最高 4 分");
    expect(prompt).toContain("页码");
    expect(prompt).toContain('{"score": 4, "reason":');
  });

  it("修复提示词要求合并硬换行、补标题层级、补代码围栏", () => {
    const prompt = buildRewritePrompt({
      fileName: "报告.docx",
      converterName: "docling.rs",
      markdown: "# 标题",
      score: 5,
      reason: "页眉混进正文",
    });
    expect(prompt).toContain("5/10");
    expect(prompt).toContain("页眉混进正文");
    expect(prompt).toContain("合并成自然段落");
    expect(prompt).toContain("标题按层级补");
    expect(prompt).toContain("``` 围栏");
    // 弱模型照着示例更容易把代码围起来、把逐行碎文合并
    expect(prompt).toContain("示例");
    expect(prompt).toContain("function toScreen");
  });

  it("分段修复时带段号，并要求不要补开场白 / 结尾", () => {
    const prompt = buildRewritePrompt({
      fileName: "a.pdf",
      converterName: "anydoc",
      markdown: "半截内容",
      score: 4,
      reason: "代码没有围栏",
      part: 2,
      total: 3,
    });
    expect(prompt).toContain("第 2/3 段");
    expect(prompt).toContain("不要写开场白");
    expect(prompt).toContain("半截代码");
  });

  it("本地校验没过时，重试提示词把遗留问题逐条列出", () => {
    const prompt = buildRewritePrompt({
      fileName: "a.pdf",
      converterName: "anydoc",
      markdown: "半截内容",
      score: 4,
      reason: "结构混乱",
      previousIssues: ["代码没用 ``` 围栏包起来", "还留着页码 / 打印时间戳"],
    });
    expect(prompt).toContain("上一版仍有这些问题");
    expect(prompt).toContain("- 代码没用 ``` 围栏包起来");
    expect(prompt).toContain("- 还留着页码 / 打印时间戳");
  });
});

describe("分段修复", () => {
  it("按空行切块并拼到预算以内", () => {
    const markdown = ["# 标题", "第一段内容", "第二段内容", "第三段内容"].join("\n\n");
    const chunks = splitForRewrite(markdown, 12);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(12);
    }
    // 拼回去内容不丢
    expect(chunks.join("\n\n").replace(/\s+/g, "")).toBe(
      markdown.replace(/\s+/g, ""),
    );
  });

  it("短文只切一段", () => {
    expect(splitForRewrite("# 标题\n\n正文")).toEqual(["# 标题\n\n正文"]);
  });

  it("单块超预算时按行拆，单行超预算时硬切", () => {
    const block = `${"a".repeat(10)}\n${"b".repeat(10)}\n${"c".repeat(10)}`;
    const chunks = splitForRewrite(block, 12);
    expect(chunks).toEqual(["a".repeat(10), "b".repeat(10), "c".repeat(10)]);

    const longLine = "x".repeat(25);
    expect(splitForRewrite(longLine, 10)).toEqual([
      "x".repeat(10),
      "x".repeat(10),
      "x".repeat(5),
    ]);
  });

  it("空内容切出空数组", () => {
    expect(splitForRewrite("   \n\n  ")).toEqual([]);
  });

  it("每行一段的 PDF 稿能被切成多段", () => {
    const pdfLike = Array.from({ length: 800 }, (_, index) => `第 ${index} 行内容`).join("\n\n");
    const chunks = splitForRewrite(pdfLike);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("\n\n")).toContain("第 799 行内容");
  });
});

describe("修复预算与围栏", () => {
  it("超过总预算不交给 AI", () => {
    expect(rewriteWithinBudget("   ")).toBe(false);
    expect(rewriteWithinBudget("a".repeat(MAX_REWRITE_TOTAL))).toBe(true);
    expect(rewriteWithinBudget("a".repeat(MAX_REWRITE_TOTAL + 1))).toBe(false);
  });

  it("剥掉包住整段结果的 ```markdown", () => {
    expect(unwrapFence("```markdown\n# 标题\n\n正文\n```")).toBe("# 标题\n\n正文");
    expect(unwrapFence("```\n# 标题\n```")).toBe("# 标题");
    // 正常内容原样返回
    expect(unwrapFence("# 标题\n\n```ts\nconst a = 1;\n```")).toBe(
      "# 标题\n\n```ts\nconst a = 1;\n```",
    );
  });
});
