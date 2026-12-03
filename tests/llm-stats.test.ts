import { describe, expect, it } from "vitest";
import {
  cacheHitRate,
  contextRatio,
  tokensPerSecond,
} from "../src/features/wiki/llm/stats";

describe("对话状态条统计", () => {
  it("按 token 与耗时换算吞吐，过短或无效样本返回 null", () => {
    expect(tokensPerSecond(100, 1000)).toBe(100);
    expect(tokensPerSecond(5, 100)).toBeNull();
    expect(tokensPerSecond(0, 1000)).toBeNull();
    expect(tokensPerSecond(Number.NaN, 1000)).toBeNull();
  });

  it("缓存命中率优先用 promptTokens 作为总数", () => {
    expect(cacheHitRate({ cacheHitTokens: 50, promptTokens: 200 })).toBe(0.25);
    expect(cacheHitRate({ cacheHitTokens: 50, cacheMissTokens: 150 })).toBe(0.25);
    expect(cacheHitRate({ cacheHitTokens: 0, promptTokens: 100 })).toBe(0);
    expect(cacheHitRate({})).toBeNull();
    expect(cacheHitRate({ cacheHitTokens: 10 })).toBeNull();
    expect(cacheHitRate({ cacheHitTokens: 300, promptTokens: 200 })).toBe(1);
  });

  it("上下文比例夹紧在 0~1", () => {
    expect(contextRatio(500, 1000)).toBe(0.5);
    expect(contextRatio(2000, 1000)).toBe(1);
    expect(contextRatio(-10, 1000)).toBe(0);
    expect(contextRatio(10, 0)).toBe(0);
  });
});
