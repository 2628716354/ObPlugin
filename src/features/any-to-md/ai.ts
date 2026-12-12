/**
 * AnyToMd 的 AI 环节：给转换结果打分、把得分最高的半成品交给模型修复。
 *
 * 这里全是纯逻辑（提示词 + 解析），不依赖 obsidian / 网络，方便单测；
 * 真正发请求在 `pipeline.ts` 里经 `features/wiki/llm/complete.ts` 完成，
 * 服务商 / 密钥沿用 Wiki 模块的设置，本模块不单独存 API 配置。
 *
 * 修复是**分段**做的：PDF 转出来的长文常常上万字，整篇回写会撞模型输出上限、
 * 后半截直接丢；分段修复既能覆盖全文，单段失败也只影响那一段。
 */

/** 打分时看开头多少字符（够看清标题 / 段落 / 代码被拍平的样子） */
export const SCORE_HEAD_CHARS = 8_000;

/** 打分时再看结尾多少字符：页脚、页码、文末噪音都在这 */
export const SCORE_TAIL_CHARS = 2_000;

/** 修复时每段最多多少字符（约 4~6k token，留得出等长的输出） */
export const REWRITE_CHUNK_CHARS = 6_000;

/** 整篇修复的总预算：超过就不交给 AI，避免一份文件烧掉几百次请求 */
export const MAX_REWRITE_TOTAL = 120_000;

/** 一次打分的结果 */
export interface MarkdownScore {
  /** 1~10 的整数 */
  score: number;
  /** 一句话主要问题（喂给修复提示词） */
  reason: string;
}

export interface ScorePromptInput {
  fileName: string;
  converterName: string;
  markdown: string;
  /** 上一次回复解析不出分数时的第二次请求：把格式要求说得更死 */
  retry?: boolean;
}

/** 整篇转换结果是否在修复预算内（太长的不修，改成提示用户） */
export function rewriteWithinBudget(markdown: string): boolean {
  const length = markdown.trim().length;
  return length > 0 && length <= MAX_REWRITE_TOTAL;
}

/** 截断长文并留下明确标记，避免模型以为文档到此结束 */
export function trimForPrompt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n…（已截断，原文共 ${text.length} 字）`;
}

/**
 * 打分取样：开头一段 + 结尾一小段。
 * 只看开头会漏掉「每页 1 / 14 页码」「文末导航」这类噪音，只看中间看不出整体结构。
 */
export function sampleForScore(text: string): string {
  const limit = SCORE_HEAD_CHARS + SCORE_TAIL_CHARS;
  if (text.length <= limit) return text;
  const head = text.slice(0, SCORE_HEAD_CHARS);
  const tail = text.slice(-SCORE_TAIL_CHARS);
  return `${head}\n\n…（中间省略 ${text.length - limit} 字）…\n\n${tail}`;
}

/**
 * 打分提示词。
 *
 * 关键是**硬性缺陷封顶**：PDF 打出来的稿子（代码被拍平成普通行、每行一个段落、
 * 满页页码）只要按「整体看起来还行」打分就会拿到 8 分，永远走不到修复那一步。
 * 这里把用户最在意的几项写成封顶规则，让这类稿子稳定落在 3~5 分。
 */
export function buildScorePrompt(input: ScorePromptInput): string {
  return `你是 Markdown 文档质检员，判断这份由「${input.converterName}」从文件「${input.fileName}」转换出的 Markdown 能不能直接当原始素材用。

先看硬性缺陷（命中任意一条就封顶，不叠加）：
- 代码没有 \`\`\` 围栏、被拍平成普通行 → 最高 4 分
- 残留页眉 / 页脚 / 页码 / 打印时间戳，或 "复制代码" "代码解读复制代码" 这类按钮残留 → 最高 5 分
- 正文被硬换行拆成一行一段（段落没有合并） → 最高 5 分
- 标题没有用 # 分级，只是"一、" "1.1" 这样的纯文本 → 最高 6 分
- 表格被拍散成一行一格的碎片 → 最高 6 分
- 有明显重复段落、截断或乱码 → 最高 4 分

只有在没有任何硬性缺陷、标题层级 / 段落 / 代码块 / 表格都完整时，才给 7~10 分（10 分 = 可以直接当素材）。

${input.retry ? "上一次的回复无法解析。这次**只输出一行 JSON**，不要解释、不要 Markdown 代码块、不要换行：" : "只输出一行 JSON，不要输出其它内容："}
{"score": 4, "reason": "一句话说明最严重的问题"}

待评估的 Markdown：
<<<
${sampleForScore(input.markdown)}
>>>`;
}

export interface RewritePromptInput {
  fileName: string;
  converterName: string;
  markdown: string;
  /** AI 打分；结构有硬伤时没打分，这里缺省 */
  score?: number;
  reason: string;
  /** 分段修复时的段序号与总段数（从 1 开始）；不分段时都不传 */
  part?: number;
  total?: number;
  /** 上一次修复遗留的结构问题（本地校验结果）：带进提示词做一次针对性重试 */
  previousIssues?: string[];
}

/**
 * 修复提示词：只修排版，不编内容。
 *
 * 缺陷清单是「照着实测稿子写」的：PDF 打印稿的典型症状都在里面，
 * 模型不需要自己猜要修什么。
 */
export function buildRewritePrompt(input: RewritePromptInput): string {
  const segmented = input.total !== undefined && input.total > 1;
  const range = segmented ? `第 ${input.part}/${input.total} 段` : "全文";
  const chunkRule = segmented
    ? `
- 只处理给出的这${range}内容：不要写开场白 / 总结 / 结尾，不要补上一段已有的标题或段落
- 如果这段从半截段落或半截代码开始、结束，照原样保留这些行，不要补标题、不要补围栏外的说明`
    : "";

  // 本地校验判出上一次没修干净时，把遗留问题原样摆到模型面前，避免它再犯同样的错
  const retry =
    input.previousIssues && input.previousIssues.length > 0
      ? `
上一版仍有这些问题，这次必须逐条修掉：
${input.previousIssues.map((issue) => `- ${issue}`).join("\n")}
`
      : "";

  const diagnosis =
    input.score === undefined
      ? `本地结构校验发现这些问题：${input.reason || "结构混乱"}`
      : `质检得分 ${input.score}/10，主要问题：${input.reason || "结构混乱"}`;

  return `你是 Markdown 排版修复专家。文件「${input.fileName}」由「${input.converterName}」自动转换，${diagnosis}

请在不改变原意、不新增任何信息的前提下，把下面这${range}内容修成规范的 Markdown：
- 把被硬换行拆碎的正文合并成自然段落（中文段落之间不要空行就行，不要人为分行）
- 标题按层级补 # / ## / ###（"一、" 这类编号标题用 ##，"1.1" 这类用 ###）
- 代码用 \`\`\` 围栏包起来并标注语言，代码内的缩进与换行原样保留，不要把多行代码并成一行
- 表格还原成 Markdown 表格（| 列 | 列 |）
- 删除页眉页脚、页码、"1 / 14"、打印时间、横线、"复制代码" "代码解读复制代码" 等噪音
- 明显重复的段落只保留一份
- 不要输出解释，不要用 \`\`\` 把整段结果包起来${chunkRule}

示例（把逐行拆碎的内容合并、补标题，代码加围栏）：
输入：
一、坐标系
屏幕坐标和世界坐标之间需要
一层仿射变换，否则缩放后
点击位置会偏移。代码解读复制代码function toScreen(p: Point) {
return { x: p.x * zoom };
}
输出：
## 一、坐标系

屏幕坐标和世界坐标之间需要一层仿射变换，否则缩放后点击位置会偏移。

\`\`\`ts
function toScreen(p: Point) {
  return { x: p.x * zoom };
}
\`\`\`
${retry}
待修复的 Markdown：
<<<
${input.markdown}
>>>`;
}

/**
 * 把长文切成若干段：按空行切块，再按预算拼段；单块超预算时按行拆，单行超预算时硬切。
 * 切点落在代码块中间也没关系 —— 提示词要求模型原样保留半截代码，拼回去照样可读。
 */
export function splitForRewrite(markdown: string, limit = REWRITE_CHUNK_CHARS): string[] {
  const blocks = markdown.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";

  const flush = (): void => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };

  for (const block of blocks) {
    if (!block.trim()) continue;
    for (const piece of splitOversizedBlock(block, limit)) {
      if (!current) {
        current = piece;
        continue;
      }
      if (current.length + piece.length + 2 > limit) {
        flush();
        current = piece;
      } else {
        current += `\n\n${piece}`;
      }
    }
  }
  flush();
  return chunks;
}

/** 单块超过预算时按行拆；单行仍超过预算就硬切（几乎不会发生） */
function splitOversizedBlock(block: string, limit: number): string[] {
  if (block.length <= limit) return [block];
  const pieces: string[] = [];
  let current = "";
  for (const line of block.split("\n")) {
    if (line.length > limit) {
      if (current) {
        pieces.push(current);
        current = "";
      }
      for (let index = 0; index < line.length; index += limit) {
        pieces.push(line.slice(index, index + limit));
      }
      continue;
    }
    if (current && current.length + line.length + 1 > limit) {
      pieces.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/**
 * 去掉模型「把整段结果包进 ```markdown」的习惯。
 * 不剥掉的话，拼回去的文档会整篇变成一个大代码块，反而更难用。
 */
export function unwrapFence(text: string): string {
  const trimmed = (text ?? "").trim();
  const match = trimmed.match(/^```[a-zA-Z0-9_+-]*\n([\s\S]*?)\n?```$/);
  return match ? match[1].trim() : trimmed;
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
