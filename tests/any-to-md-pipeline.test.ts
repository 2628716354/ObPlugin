import { describe, expect, it } from "vitest";
import { runPipeline, type PipelineConfig, type PipelineDeps } from "../src/features/any-to-md/pipeline";

const CONVERTERS = [
  { id: "anydoc", name: "anydoc" },
  { id: "docling", name: "docling.rs" },
];

/** 打分恒为固定分数（按转换器 id 给分），便于断言顺序 */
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

/** 只让指定转换器成功，其余抛错 */
function convertersWith(failing: string[]) {
  return async (id: string): Promise<string> => {
    if (failing.includes(id)) throw new Error(`${id} 炸了`);
    return `# ${id} 的结果\n\n正文`;
  };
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

describe("转换流水线：顺序与回退", () => {
  it("关掉打分时直接用第一个成功的转换结果，不调用打分", async () => {
    const { score, calls } = fixedScores({ anydoc: 9, docling: 9 });
    const outcome = await runPipeline(
      config({ aiEnabled: false }),
      deps({ convert: convertersWith([]), score }),
    );

    expect(outcome.status).toBe("converted");
    expect(outcome.converterId).toBe("anydoc");
    expect(outcome.markdown).toContain("anydoc 的结果");
    expect(outcome.scored).toBe(false);
    expect(outcome.rewritten).toBe(false);
    expect(calls).toEqual([]);
  });

  it("得分达标就用第一个转换器，不再试下一个", async () => {
    const { score, calls } = fixedScores({ anydoc: 8, docling: 10 });
    const converted: string[] = [];
    const outcome = await runPipeline(
      config(),
      deps({
        convert: async (id) => {
          converted.push(id);
          return `${id} 的 Markdown`;
        },
        score,
      }),
    );

    expect(outcome.converterId).toBe("anydoc");
    expect(outcome.rewritten).toBe(false);
    expect(converted).toEqual(["anydoc"]);
    expect(calls).toEqual(["anydoc"]);
    expect(outcome.attempts).toEqual([{ converterId: "anydoc", ok: true, score: 8 }]);
  });

  it("第一个不达标就换下一个，第二个达标即采用", async () => {
    const { score, calls } = fixedScores({ anydoc: 4, docling: 9 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: convertersWith([]), score }),
    );

    expect(outcome.converterId).toBe("docling");
    expect(outcome.markdown).toContain("docling 的结果");
    expect(outcome.rewritten).toBe(false);
    expect(calls).toEqual(["anydoc", "docling"]);
    expect(outcome.attempts.map((attempt) => attempt.score)).toEqual([4, 9]);
    // 走完一轮才算完成，中途不能二次改写
    expect(outcome.attempts).toHaveLength(2);
  });

  it("全部不达标时让 AI 修复得分最高的那半成品", async () => {
    const { score } = fixedScores({ anydoc: 5, docling: 6 });
    const rewritten: string[] = [];
    const outcome = await runPipeline(
      config(),
      deps({
        convert: async (id) => `${id} 的半成品`,
        score,
        rewrite: async (input) => {
          rewritten.push(`${input.converterId}@${input.score}@${input.reason}`);
          return "# AI 修复后的正文";
        },
      }),
    );

    expect(outcome.status).toBe("converted");
    expect(outcome.rewritten).toBe(true);
    expect(outcome.markdown).toBe("# AI 修复后的正文");
    expect(outcome.converterId).toBe("docling");
    // 只修最高分那一份，带上它的分数与理由
    expect(rewritten).toEqual(["docling@6@docling 的扣分点"]);
  });

  it("AI 修复没有结果时保留得分最高的原结果", async () => {
    const { score } = fixedScores({ anydoc: 6, docling: 5 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: async (id) => `${id} 的半成品`, score, rewrite: async () => null }),
    );

    expect(outcome.rewritten).toBe(false);
    expect(outcome.markdown).toBe("anydoc 的半成品");
    expect(outcome.converterId).toBe("anydoc");
  });

  it("一个转换器报错时记下原因继续试下一个", async () => {
    const { score } = fixedScores({ docling: 9 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: convertersWith(["anydoc"]), score }),
    );

    expect(outcome.status).toBe("converted");
    expect(outcome.converterId).toBe("docling");
    expect(outcome.attempts[0]).toEqual({
      converterId: "anydoc",
      ok: false,
      error: "anydoc 炸了",
    });
  });

  it("全部转换器都失败时返回 failed 与汇总原因，不落盘", async () => {
    const { score } = fixedScores({});
    const outcome = await runPipeline(
      config(),
      deps({ convert: convertersWith(["anydoc", "docling"]), score }),
    );

    expect(outcome.status).toBe("failed");
    expect(outcome.markdown).toBe("");
    expect(outcome.message).toContain("anydoc 炸了");
    expect(outcome.message).toContain("docling 炸了");
  });

  it("打分不可用时（返回 null）直接用该转换结果，不再试下一个", async () => {
    const { score, calls } = fixedScores({ anydoc: null, docling: 9 });
    const outcome = await runPipeline(
      config(),
      deps({ convert: async (id) => `${id} 的 Markdown`, score }),
    );

    expect(outcome.status).toBe("converted");
    expect(outcome.converterId).toBe("anydoc");
    expect(outcome.scored).toBe(false);
    expect(calls).toEqual(["anydoc"]);
  });

  it("空转换结果按失败处理", async () => {
    const { score } = fixedScores({ docling: 9 });
    const outcome = await runPipeline(
      config(),
      deps({
        convert: async (id) => (id === "anydoc" ? "   " : "# 正文"),
        score,
      }),
    );

    expect(outcome.attempts[0]).toEqual({
      converterId: "anydoc",
      ok: false,
      error: "没有返回任何内容",
    });
    expect(outcome.converterId).toBe("docling");
  });

  it("没有任何转换器时报 failed", async () => {
    const outcome = await runPipeline(
      config({ converters: [] }),
      deps({ convert: async () => "# x" }),
    );
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toBe("没有可用的转换器");
  });

  it("进度文案覆盖每个阶段", async () => {
    const messages: string[] = [];
    const { score } = fixedScores({ anydoc: 3, docling: 4 });
    await runPipeline(
      config(),
      deps({
        convert: async (id) => `${id} 的 Markdown`,
        score,
        rewrite: async () => "# 修好的",
        onProgress: (text) => messages.push(text),
      }),
    );

    expect(messages[0]).toBe("正在用 anydoc 转换…");
    expect(messages.some((text) => text.includes("正在让 AI 打分"))).toBe(true);
    expect(messages.some((text) => text.includes("低于 7 分"))).toBe(true);
    expect(messages.some((text) => text.includes("正在让 AI 修复"))).toBe(true);
  });
});
