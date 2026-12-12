import { describe, expect, it } from "vitest";
import {
  REWRITE_MAX_CHARS,
  buildRewritePrompt,
  buildScorePrompt,
  canRewrite,
  parseScore,
  trimForPrompt,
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

describe("提示词", () => {
  it("打分提示词带文件名、转换器名与 JSON 契约", () => {
    const prompt = buildScorePrompt({
      fileName: "报告.docx",
      converterName: "anydoc",
      markdown: "# 标题\n\n正文",
    });
    expect(prompt).toContain("报告.docx");
    expect(prompt).toContain("anydoc");
    expect(prompt).toContain('{"score": 8, "reason":');
    expect(prompt).toContain("# 标题");
  });

  it("改写提示词带得分与扣分理由", () => {
    const prompt = buildRewritePrompt({
      fileName: "报告.docx",
      converterName: "docling.rs",
      markdown: "# 标题",
      score: 5,
      reason: "页眉混进正文",
    });
    expect(prompt).toContain("5/10");
    expect(prompt).toContain("页眉混进正文");
    expect(prompt).toContain("# 标题");
  });

  it("超长文本截断并留标记", () => {
    const long = "a".repeat(50);
    expect(trimForPrompt(long, 10)).toContain("已截断");
    expect(trimForPrompt("short", 10)).toBe("short");
    // 打分只截前一段，不影响提示词其余部分
    const prompt = buildScorePrompt({
      fileName: "a.md",
      converterName: "anydoc",
      markdown: "b".repeat(20_000),
    });
    expect(prompt).toContain("已截断");
  });
});

describe("是否交给 AI 改写", () => {
  it("空内容与超长内容都不改写", () => {
    expect(canRewrite("")).toBe(false);
    expect(canRewrite("   ")).toBe(false);
    expect(canRewrite("a".repeat(REWRITE_MAX_CHARS))).toBe(true);
    expect(canRewrite("a".repeat(REWRITE_MAX_CHARS + 1))).toBe(false);
  });
});
