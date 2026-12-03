/**
 * 对话状态条的纯计算：吞吐速率、缓存命中率、上下文占用比例。
 *
 * 不依赖 obsidian / DOM，便于单测；UI 只负责把结果格式化后展示。
 */
import type { StreamUsage } from "./types";

/** 耗时过短时样本没有意义，避免出现几万 tok/s 的瞬时值 */
const MIN_ELAPSED_MS = 250;

/** 按 token 数与耗时算吞吐（tok/s）；数据无效或耗时过短返回 null */
export function tokensPerSecond(tokens: number, elapsedMs: number): number | null {
  if (!Number.isFinite(tokens) || !Number.isFinite(elapsedMs)) return null;
  if (tokens <= 0 || elapsedMs < MIN_ELAPSED_MS) return null;
  return (tokens / elapsedMs) * 1000;
}

/**
 * 缓存命中率（0~1）。
 *
 * DeepSeek 直接给 hit / miss 两个字段，Anthropic 的 promptTokens 已包含缓存读写部分；
 * 没有缓存信息（例如 ACP 运行时）时返回 null。
 */
export function cacheHitRate(usage: StreamUsage): number | null {
  const hit = usage.cacheHitTokens;
  if (typeof hit !== "number" || hit < 0) return null;

  const total =
    usage.promptTokens ?? (typeof usage.cacheMissTokens === "number" ? hit + usage.cacheMissTokens : NaN);
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.min(1, hit / total);
}

/** 上下文占用比例，夹紧在 0~1 */
export function contextRatio(usedTokens: number, budgetTokens: number): number {
  if (!Number.isFinite(usedTokens) || !Number.isFinite(budgetTokens) || budgetTokens <= 0) return 0;
  return Math.min(1, Math.max(0, usedTokens / budgetTokens));
}
