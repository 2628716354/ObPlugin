/**
 * 转换流水线：按设置里勾选的顺序逐个转换 → 每个结果让 AI 打分 → 达标就用、
 * 不达标换下一个转换器 → 全都不达标时把**得分最高的半成品**交给 AI 修复。
 *
 * 这里只做编排：转换、打分、改写都由调用方注入，方便单测（不需要 obsidian / 网络）。
 * 打分关掉时行为退化成「用第一个成功的转换结果」，一次模型请求都不发。
 */
import { errorMessage } from "../../core/errors";
import type { MarkdownScore } from "./ai";

/** 一个候选转换器（id + 显示名，名字用于进度文案） */
export interface PipelineConverter {
  id: string;
  name: string;
}

export interface PipelineConfig {
  /** 依次尝试的转换器（顺序即设置面板里的勾选顺序） */
  converters: PipelineConverter[];
  /** 是否启用 AI 打分 */
  aiEnabled: boolean;
  /** 达标分数线（1~10） */
  threshold: number;
}

export interface PipelineScoreInput {
  converterId: string;
  markdown: string;
  threshold: number;
}

export interface PipelineRewriteInput {
  converterId: string;
  markdown: string;
  score: number;
  reason: string;
}

export interface PipelineDeps {
  /** 跑一个转换器，返回 Markdown；失败抛错 */
  convert(converterId: string): Promise<string>;
  /** AI 打分；返回 null 表示打分不可用（没配密钥 / 请求失败） */
  score(input: PipelineScoreInput): Promise<MarkdownScore | null>;
  /** AI 修复半成品；返回 null 表示没拿到可用结果 */
  rewrite(input: PipelineRewriteInput): Promise<string | null>;
  /** 进度文案回调（同一条 Notice 不断更新） */
  onProgress?: (text: string) => void;
}

/** 单次尝试的记录：失败带原因，成功可能带分数 */
export interface PipelineAttempt {
  converterId: string;
  ok: boolean;
  error?: string;
  /** AI 得分；未打分（关掉或不可用）时缺省 */
  score?: number;
}

export interface PipelineOutcome {
  status: "converted" | "failed";
  /** 最终 Markdown（failed 时为空串） */
  markdown: string;
  /** 最终内容来自哪个转换器 */
  converterId: string;
  /** 是否经过 AI 修复 */
  rewritten: boolean;
  /** AI 是否真的参与了打分 */
  scored: boolean;
  attempts: PipelineAttempt[];
  /** 全部失败时的汇总说明 */
  message?: string;
}

/** 得分最高的那一份：全都不达标时拿它去做 AI 修复 */
interface BestCandidate {
  converterId: string;
  markdown: string;
  score: number;
  reason: string;
}

export async function runPipeline(
  config: PipelineConfig,
  deps: PipelineDeps,
): Promise<PipelineOutcome> {
  const attempts: PipelineAttempt[] = [];
  let best: BestCandidate | null = null;
  let scored = false;

  for (const converter of config.converters) {
    deps.onProgress?.(`正在用 ${converter.name} 转换…`);

    let markdown: string;
    try {
      markdown = await deps.convert(converter.id);
    } catch (error) {
      attempts.push({ converterId: converter.id, ok: false, error: errorMessage(error) });
      continue;
    }
    if (!markdown.trim()) {
      attempts.push({ converterId: converter.id, ok: false, error: "没有返回任何内容" });
      continue;
    }

    // 关掉 AI 打分：第一个成功的转换结果就是最终结果，不烧 token
    if (!config.aiEnabled) {
      attempts.push({ converterId: converter.id, ok: true });
      return {
        status: "converted",
        markdown,
        converterId: converter.id,
        rewritten: false,
        scored: false,
        attempts,
      };
    }

    deps.onProgress?.(`${converter.name} 转换完成，正在让 AI 打分…`);
    const score = await deps.score({
      converterId: converter.id,
      markdown,
      threshold: config.threshold,
    });
    if (!score) {
      // 打分不可用（没配密钥 / 请求失败）：后面的转换器也打不了分，直接用这一份
      attempts.push({ converterId: converter.id, ok: true });
      return {
        status: "converted",
        markdown,
        converterId: converter.id,
        rewritten: false,
        scored: false,
        attempts,
      };
    }

    scored = true;
    attempts.push({ converterId: converter.id, ok: true, score: score.score });
    if (!best || score.score > best.score) {
      best = {
        converterId: converter.id,
        markdown,
        score: score.score,
        reason: score.reason,
      };
    }

    if (score.score >= config.threshold) {
      return {
        status: "converted",
        markdown,
        converterId: converter.id,
        rewritten: false,
        scored: true,
        attempts,
      };
    }
    deps.onProgress?.(
      `${converter.name} 得分 ${score.score}/10，低于 ${config.threshold} 分，换下一个转换器…`,
    );
  }

  if (!best) {
    return {
      status: "failed",
      markdown: "",
      converterId: "",
      rewritten: false,
      scored,
      attempts,
      message:
        attempts
          .filter((attempt) => !attempt.ok)
          .map((attempt) => `${attempt.converterId}：${attempt.error ?? "转换失败"}`)
          .join("；") || "没有可用的转换器",
    };
  }

  // 所有转换器都没达标：让 AI 修得分最高的那一份
  deps.onProgress?.(`最高得分 ${best.score}/10，正在让 AI 修复…`);
  const fixed = await deps.rewrite({
    converterId: best.converterId,
    markdown: best.markdown,
    score: best.score,
    reason: best.reason,
  });
  if (fixed && fixed.trim()) {
    return {
      status: "converted",
      markdown: fixed,
      converterId: best.converterId,
      rewritten: true,
      scored: true,
      attempts,
    };
  }

  deps.onProgress?.("AI 修复没有返回可用结果，保留原始转换结果");
  return {
    status: "converted",
    markdown: best.markdown,
    converterId: best.converterId,
    rewritten: false,
    scored: true,
    attempts,
  };
}
