import { describe, expect, it } from "vitest";
import {
  runPipeline,
  type PipelineConfig,
  type PipelineDeps,
} from "../src/features/any-to-md/pipeline";

const CONVERTERS = [
  { id: "anydoc", name: "anydoc" },
  { id: "docling", name: "docling.rs" },
];

/** 结构干净：有 ## 标题、段落完整、代码在围栏里 */
const CLEAN = [
  "## 渲染技术选型",
  "",
  "这是一段完整的正文，它以句号结尾，长度也够，不会被判定成硬换行。",
  "",
  "```ts",
  "const dpr = window.devicePixelRatio || 1;",
  "```",
].join("\n");

/** 结构有硬伤：打印时间戳 + 页码 + 纯文本标题（正是 PDF 转出来的样子） */
const DIRTY = [
  "2026/12/12 16:16",
  "",
  "一、渲染技术选型",
  "",
  "1 / 14",
  "",
  "在现代 Web 前端工程中， 无限画布已经",
  "",
  "成为白板协作的核心交互底座。",
].join("\n");

/** 按转换器 id 返回固定 Markdown */
function converterMap(map: Record<string, string | Error>) {
  return async (id: string): Promise<string> => {
    const value = map[id];
    if (value instanceof Error) throw value;
    return value ?? "";
  };
}

function fixedScores(scores: Record<string, number | null>) {
  const calls: string[] = [];
  const score = async (input: { converterId: string }) => {
    calls.push(input.converterId);
    const value = scores[input.converterId];
    if (value === null || value === undefined) return null;
    return { score: value, reason: `${input.converterId} 的扣分点` };
  };
  return { score, calls };
}

function config(overrides: Partial<PipelineConfig> = {}): PipelineConfig {
  return { converters: CONVERTERS, aiEnabled: true, threshold: 7, ...overrides };
}

function deps(overrides: Partial<PipelineDeps> & Pick<PipelineDeps, "convert">): PipelineDeps {
  return {
    score: async () => null,
    rewrite: async () => null,
    ...overrides,
  };
}

describe("转换流水线：本地校验优先", () => {
  it("关掉 AI 时直接用第一个成功的转换结果，不调用打分", async () => {
    const { score, calls } = fixedScores({ anydoc: 9, docling: 9 });
    const outcome = await runPipeline(
      config({ aiEnabled: false }),
      deps({ convert: converterMap({ anydoc: DIRTY, docling: CLEAN }), score }),
    );

    expect(outcome.status).toBe("converted");
    expect(outcome.converterId).toBe("anydoc");
    expect(outcome.markdown).toBe(DIRTY);
    expect(outcome.scored).toBe(false);
    expect(calls).toEqual([]);
  });

  it("结构干净才让 AI 复核，达标就用第一个", async () => {
    const { score, calls } = fixedScores({ anydoc: 8, docling: 10 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: converterMap({ anydoc: CLEAN, docling: CLEAN }), score }),
    );

    expect(outcome.converterId).toBe("anydoc");
    expect(outcome.rewritten).toBe(false);
    expect(calls).toEqual(["anydoc"]);
    expect(outcome.attempts).toEqual([
      { converterId: "anydoc", ok: true, issues: 0, score: 8 },
    ]);
  });

  it("结构干净但分数不够时换下一个转换器", async () => {
    const { score, calls } = fixedScores({ anydoc: 4, docling: 9 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: converterMap({ anydoc: CLEAN, docling: CLEAN }), score }),
    );

    expect(outcome.converterId).toBe("docling");
    expect(calls).toEqual(["anydoc", "docling"]);
    expect(outcome.attempts.map((attempt) => attempt.score)).toEqual([4, 9]);
  });

  it("结构有硬伤时**不打分**，直接换下一个转换器", async () => {
    const { score, calls } = fixedScores({ anydoc: 9, docling: 9 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: converterMap({ anydoc: DIRTY, docling: CLEAN }), score }),
    );

    expect(outcome.converterId).toBe("docling");
    expect(outcome.markdown).toBe(CLEAN);
    expect(outcome.rewritten).toBe(false);
    // 脏稿不打分：只对干净的 docling 打了一次
    expect(calls).toEqual(["docling"]);
    expect(outcome.attempts[0]).toEqual({
      converterId: "anydoc",
      ok: true,
      issues: 2,
      score: undefined,
    });
  });

  it("全都结构不干净时直接交给 AI 修复（不依赖打分能否解析）", async () => {
    const { score, calls } = fixedScores({});
    const rewritten: Array<{ converterId: string; score?: number; reason: string }> = [];
    const outcome = await runPipeline(
      config(),
      deps({
        convert: converterMap({ anydoc: DIRTY, docling: DIRTY }),
        score,
        rewrite: async (input) => {
          rewritten.push(input);
          return "# 修好的稿子";
        },
      }),
    );

    expect(calls).toEqual([]);
    expect(outcome.status).toBe("converted");
    expect(outcome.rewritten).toBe(true);
    expect(outcome.markdown).toBe("# 修好的稿子");
    // 修复提示词里带的是本地问题清单，而不是虚构的分数
    expect(rewritten[0].score).toBeUndefined();
    expect(rewritten[0].reason).toContain("页码");
  });

  it("AI 修复没有结果时保留问题最少的那份", async () => {
    const outcome = await runPipeline(
      config(),
      deps({
        convert: converterMap({ anydoc: DIRTY, docling: CLEAN }),
        rewrite: async () => null,
      }),
    );

    expect(outcome.rewritten).toBe(false);
    expect(outcome.markdown).toBe(CLEAN);
    expect(outcome.converterId).toBe("docling");
  });

  it("打分不可用（返回 null）且结构干净时直接用该结果", async () => {
    const { score, calls } = fixedScores({ anydoc: null, docling: 9 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: converterMap({ anydoc: CLEAN, docling: CLEAN }), score }),
    );

    expect(outcome.converterId).toBe("anydoc");
    expect(outcome.scored).toBe(false);
    expect(calls).toEqual(["anydoc"]);
  });

  it("一个转换器报错时记下原因继续试下一个", async () => {
    const outcome = await runPipeline(
      config(),
      deps({
        convert: converterMap({ anydoc: new Error("anydoc 炸了"), docling: CLEAN }),
        score: async () => ({ score: 9, reason: "" }),
      }),
    );

    expect(outcome.status).toBe("converted");
    expect(outcome.converterId).toBe("docling");
    expect(outcome.attempts[0]).toEqual({
      converterId: "anydoc",
      ok: false,
      error: "anydoc 炸了",
    });
  });

  it("全部转换器都失败时返回 failed 与汇总原因", async () => {
    const outcome = await runPipeline(
      config(),
      deps({
        convert: converterMap({
          anydoc: new Error("anydoc 炸了"),
          docling: new Error("docling 炸了"),
        }),
      }),
    );

    expect(outcome.status).toBe("failed");
    expect(outcome.markdown).toBe("");
    expect(outcome.message).toContain("anydoc 炸了");
    expect(outcome.message).toContain("docling 炸了");
  });

  it("空转换结果按失败处理", async () => {
    const outcome = await runPipeline(
      config(),
      deps({ convert: converterMap({ anydoc: "   ", docling: CLEAN }) }),
    );

    expect(outcome.attempts[0]).toEqual({
      converterId: "anydoc",
      ok: false,
      error: "没有返回任何内容",
    });
    expect(outcome.converterId).toBe("docling");
  });

  it("没有任何转换器时报 failed", async () => {
    const outcome = await runPipeline(config({ converters: [] }), deps({ convert: async () => CLEAN }));
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toBe("没有可用的转换器");
  });

  it("需要修复时先交出原文（落盘），再调用修复", async () => {
    const order: string[] = [];
    const outcome = await runPipeline(
      config(),
      deps({
        convert: converterMap({ anydoc: DIRTY }),
        onRawReady: (markdown, converterId) => {
          order.push(`raw:${converterId}:${markdown.length}`);
        },
        rewrite: async () => {
          order.push("rewrite");
          return "# 修好的";
        },
      }),
    );

    expect(order[0]).toBe(`raw:anydoc:${DIRTY.length}`);
    expect(order[1]).toBe("rewrite");
    expect(outcome.rewritten).toBe(true);
  });

  it("不需要修复时不落盘原文", async () => {
    let rawCalls = 0;
    await runPipeline(
      config(),
      deps({
        convert: converterMap({ anydoc: CLEAN }),
        onRawReady: () => {
          rawCalls += 1;
        },
        score: async () => ({ score: 9, reason: "" }),
      }),
    );

    expect(rawCalls).toBe(0);
  });

  it("进度文案覆盖每个阶段", async () => {
    const messages: string[] = [];
    const outcome = await runPipeline(
      config(),
      deps({
        convert: converterMap({ anydoc: DIRTY, docling: DIRTY }),
        rewrite: async () => "# 修好的",
        onProgress: (text) => messages.push(text),
      }),
    );

    expect(outcome.rewritten).toBe(true);
    expect(messages[0]).toBe("正在用 anydoc 转换…");
    expect(messages.some((text) => text.includes("处结构问题"))).toBe(true);
    expect(messages.some((text) => text.includes("正在让 AI 修复"))).toBe(true);
  });
});
