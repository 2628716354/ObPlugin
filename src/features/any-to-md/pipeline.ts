/**
 * 转换流水线：按设置里勾选的顺序逐个转换 → **先用本地结构校验判好坏** → 需要时
 * 才花 token 让 AI 打分 / 修复得分最高的那一份。
 *
 * 为什么把本地校验放在打分前面：实测 PDF 转出来的稿子经常"整篇没标题、代码全拍平"，
 * 这是本地规则一秒钟就能确定的硬伤，不必先问模型；之前打分回复一旦解析失败，
 * 整条修复链就被跳过，用户看到的就是"经手了但还是一坨"。
 *
 * 现在的判断顺序：
 * 1. 结构干净 → 才让 AI 复核语义（可关），过关即用；
 * 2. 结构有问题 → 不打分，直接换下一个转换器，全部试完仍不干净就交给 AI 修复；
 * 3. 关掉 AI → 用第一个成功的转换结果（保持旧行为，不烧 token）。
 *
 * 这里只做编排：转换、打分、改写都由调用方注入，方便单测（不需要 obsidian / 网络）。
 */
import { errorMessage } from "../../core/errors";
import type { MarkdownScore } from "./ai";
import { inspectMarkdown, issueSummary, type QualityIssue } from "./quality";

/** 一个候选转换器（id + 显示名，名字用于进度文案） */
export interface PipelineConverter {
  id: string;
  name: string;
}

export interface PipelineConfig {
  /** 依次尝试的转换器（顺序即设置面板里的勾选顺序） */
  converters: PipelineConverter[];
  /** 是否启用 AI 打分与修复 */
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
  /** 结构有问题时没有打分，这里缺省 */
  score?: number;
  /** 扣分理由；没打分时是本地校验的问题清单 */
  reason: string;
}

export interface PipelineDeps {
  /** 跑一个转换器，返回 Markdown；失败抛错 */
  convert(converterId: string): Promise<string>;
  /**
   * 转换结果的本地确定性整理（删页码/复制按钮残渣、升标题、合并硬换行、包代码围栏）。
   * 不花钱、不依赖模型；AI 不行时至少还有一份结构能看的稿子。
   */
  format?(markdown: string): string;
  /** AI 打分；结构已干净时才调用，返回 null 表示打分不可用 */
  score(input: PipelineScoreInput): Promise<MarkdownScore | null>;
  /** AI 修复；返回 null 表示没拿到可用结果 */
  rewrite(input: PipelineRewriteInput): Promise<string | null>;
  /**
   * 交给 AI 修复**之前**先把问题最少的那份原文交出去（调用方落盘）。
   * 这样 AI 失败也不会丢结果，用户还能看到"原文先出来了、然后被原地升级"。
   */
  onRawReady?(markdown: string, converterId: string): Promise<void> | void;
  /** 进度文案回调（同一条 Notice 不断更新） */
  onProgress?: (text: string) => void;
}

/** 单次尝试的记录：失败带原因，成功带本地问题数与可能的分数 */
export interface PipelineAttempt {
  converterId: string;
  ok: boolean;
  error?: string;
  /** 本地结构校验判出的问题数（0 = 结构干净） */
  issues?: number;
  /** AI 得分；未打分（关掉 / 不可用 / 结构不干净）时缺省 */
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

/** 参与比较的候选：问题数优先，其次 AI 分数 */
interface Candidate {
  converterId: string;
  markdown: string;
  issues: QualityIssue[];
  score: MarkdownScore | null;
}

/** 问题少的更好；问题数相同时看有没有 AI 分数（有分数的更可信） */
function shouldReplace(current: Candidate, next: Candidate): boolean {
  if (next.issues.length !== current.issues.length) {
    return next.issues.length < current.issues.length;
  }
  return (next.score?.score ?? -1) > (current.score?.score ?? -1);
}

export async function runPipeline(
  config: PipelineConfig,
  deps: PipelineDeps,
): Promise<PipelineOutcome> {
  const attempts: PipelineAttempt[] = [];
  let best: Candidate | null = null;
  let scored = false;

  const converted = (markdown: string, converterId: string, rewritten: boolean): PipelineOutcome => ({
    status: "converted",
    markdown,
    converterId,
    rewritten,
    scored,
    attempts: [...attempts],
  });

  for (const converter of config.converters) {
    deps.onProgress?.(`转换 · ${converter.name}`);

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

    // 先本地整理：机械缺陷（页码/标题/围栏/硬换行）不该指望模型来修
    const formatted = deps.format ? deps.format(markdown) : markdown;
    if (!formatted.trim()) {
      attempts.push({ converterId: converter.id, ok: false, error: "本地整理后内容为空" });
      continue;
    }

    const issues = inspectMarkdown(formatted);

    // 关掉 AI：第一个成功的转换结果（已本地整理）就是最终结果
    if (!config.aiEnabled) {
      attempts.push({ converterId: converter.id, ok: true, issues: issues.length });
      return converted(formatted, converter.id, false);
    }

    // 结构已干净才值得花 token 复核语义；结构有硬伤时打分没有意义（必然要修）
    let score: MarkdownScore | null = null;
    if (issues.length === 0) {
      deps.onProgress?.(`AI 复核 · ${converter.name}`);
      score = await deps.score({
        converterId: converter.id,
        markdown: formatted,
        threshold: config.threshold,
      });
      if (score) scored = true;
    }

    const candidate: Candidate = { converterId: converter.id, markdown: formatted, issues, score };
    attempts.push({
      converterId: converter.id,
      ok: true,
      issues: issues.length,
      score: score?.score,
    });
    if (!best || shouldReplace(best, candidate)) best = candidate;

    if (issues.length === 0 && (!score || score.score >= config.threshold)) {
      return converted(formatted, converter.id, false);
    }

    if (issues.length > 0) {
      deps.onProgress?.(`换下一个 · ${converter.name} 有 ${issues.length} 处问题`);
    } else {
      deps.onProgress?.(
        `换下一个 · ${converter.name} ${score?.score ?? 0}/10 低于 ${config.threshold}`,
      );
    }
  }

  if (!best) {
    return {
      status: "failed",
      markdown: "",
      converterId: "",
      rewritten: false,
      scored,
      attempts: [...attempts],
      message:
        attempts
          .filter((attempt) => !attempt.ok)
          .map((attempt) => `${attempt.converterId}：${attempt.error ?? "转换失败"}`)
          .join("；") || "没有可用的转换器",
    };
  }

  // 需要修复：先把原文落盘，再让 AI 在它基础上改
  await deps.onRawReady?.(best.markdown, best.converterId);

  if (best.issues.length > 0) {
    deps.onProgress?.(`AI 修复 · 原文 ${best.issues.length} 处问题`);
  } else {
    deps.onProgress?.(`AI 修复 · 得分 ${best.score?.score ?? 0}/10`);
  }

  const fixed = await deps.rewrite({
    converterId: best.converterId,
    markdown: best.markdown,
    score: best.score?.score,
    reason: best.issues.length > 0 ? issueSummary(best.issues) : (best.score?.reason ?? ""),
  });
  if (fixed && fixed.trim()) {
    return converted(fixed, best.converterId, true);
  }

  deps.onProgress?.("AI 修复无结果 · 保留原文");
  return converted(best.markdown, best.converterId, false);
}
