/**
 * AnyToMd 的 AI 环节：给转换结果打分、把得分最高的半成品交给模型修复。
 *
 * 这里全是纯逻辑（提示词 + 解析），不依赖 obsidian / 网络，方便单测；
 * 真正发请求在 `pipeline.ts` 里经 `features/wiki/llm/complete.ts` 完成，
 * 服务商 / 密钥沿用 Wiki 模块的设置，本模块不单独存 API 配置。
 */

/** 打分时最多看多少字符：打分只需要看结构与典型段落，长文全塞会烧 token */
export const SCORE_MAX_CHARS = 12_000;

/**
 * 让 AI 改写时最多看多少字符。
 * 改写是「整篇回写」，输入被截断必然丢掉后面的正文、输出也受模型 maxTokens 限制；
 * 超过这个长度就**不交给 AI**，宁可用转换器的原文，也不交付一份被截断的 Markdown。
 */
export const REWRITE_MAX_CHARS = 12_000;

/** 这份转换结果是否适合交给 AI 改写（太长的不改写，避免截断丢内容） */
export function canRewrite(markdown: string): boolean {
  const length = markdown.trim().length;
  return length > 0 && length <= REWRITE_MAX_CHARS;
}

/** 一次打分的结果 */
export interface MarkdownScore {
  /** 1~10 的整数 */
  score: number;
  /** 一句话扣分理由（喂给改写提示词） */
  reason: string;
}

export interface ScorePromptInput {
  fileName: string;
  converterName: string;
  markdown: string;
}

/** 截断长文并留下明确标记，避免模型以为文档到此结束 */
export function trimForPrompt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n…（已截断，原文共 ${text.length} 字）`;
}

/** 打分提示词：要求只回一行 JSON，便于解析 */
export function buildScorePrompt(input: ScorePromptInput): string {
  return `你是 Markdown 文档质检员。下面这份 Markdown 是由「${input.converterName}」把文件「${input.fileName}」自动转换得到的。

请按下面四点给它的可用性打分（1~10 分，10 分最好）：
1. 结构：标题层级、段落、列表是否还原
2. 内容：文字是否完整，有没有丢段落、重复段落
3. 表格 / 代码 / 链接：是否保留且可读
4. 噪音：有没有页眉页脚、页码、乱码、转换器日志

只输出一行 JSON，不要输出其它任何内容：
{"score": 8, "reason": "一句话说明主要扣分点"}

待评估的 Markdown：
<<<
${trimForPrompt(input.markdown, SCORE_MAX_CHARS)}
>>>`;
}

export interface RewritePromptInput {
  fileName: string;
  converterName: string;
  markdown: string;
  score: number;
  reason: string;
}

/** 兜底改写提示词：只修排版，不编内容 */
export function buildRewritePrompt(input: RewritePromptInput): string {
  return `你是 Markdown 排版与修复专家。文件「${input.fileName}」由「${input.converterName}」自动转换，质检得分 ${input.score}/10，主要问题：${input.reason || "结构混乱"}

请在不改变原意、不新增任何信息的前提下修复这份 Markdown，直接输出修复后的**完整正文**：
- 只保留一个一级标题，修正各级标题层级
- 把被拆散的段落、列表、表格、代码块还原
- 删除页眉页脚、页码、横线、转换器日志等噪音
- 不要输出解释，也不要用代码块把整篇结果包起来

待修复的 Markdown：
<<<
${trimForPrompt(input.markdown, REWRITE_MAX_CHARS)}
>>>`;
}

/** 把模型返回的分数夹到 1~10 的整数 */
function clampScore(value: number): number {
  return Math.min(10, Math.max(1, Math.round(value)));
}

/** 从文本里取第一个 `{...}` 块并解析 */
function firstJsonObject(raw: string): Record<string, unknown> | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[0]);
    return parsed !== null && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * 解析打分回复。
 *
 * 模型经常不老实：包一层 ```json、加一句「评分如下」、把分数写成 "8" 或 `8/10`。
 * 依次尝试 JSON → `score: 8` → `8/10`；都认不出返回 null（调用方按「打分不可用」处理）。
 */
export function parseScore(raw: string): MarkdownScore | null {
  const text = raw ?? "";
  const payload = firstJsonObject(text);
  const reasonOf = (value: unknown): string =>
    typeof value === "string" ? value.trim().slice(0, 200) : "";

  if (payload) {
    const rawScore = payload.score ?? payload["得分"] ?? payload["分数"];
    const numeric =
      typeof rawScore === "number"
        ? rawScore
        : typeof rawScore === "string"
          ? Number.parseFloat(rawScore)
          : Number.NaN;
    if (Number.isFinite(numeric)) {
      return {
        score: clampScore(numeric),
        reason: reasonOf(payload.reason ?? payload["理由"] ?? payload["说明"]),
      };
    }
  }

  const keyed = text.match(/(?:score|得分|分数)\s*[:：]\s*"?(\d+(?:\.\d+)?)/i);
  if (keyed) return { score: clampScore(Number.parseFloat(keyed[1])), reason: "" };

  const ratio = text.match(/(\d+(?:\.\d+)?)\s*\/\s*10/);
  if (ratio) return { score: clampScore(Number.parseFloat(ratio[1])), reason: "" };

  return null;
}
