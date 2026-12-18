/**
 * `/explore` 探索短篇的纯逻辑：提示词、正文解析、问答解析、复盘渲染与元数据校验。
 *
 * 这里不依赖 obsidian / DOM，单测可直接跑；Vault 读写在 ui/wiki-service.ts。
 * 闭环：生成短篇 → ask 提问 → grill me 拷打 → 把问答复盘追加回短篇。
 */
import type { ExploreMeta, ExploreRound, PendingExploreGrill } from "../llm/types";
import { stringArray } from "../../../core/array";
import { splitFrontmatter } from "../../../core/frontmatter";
import { isRecord } from "../../../core/object";
import { hasParentSegment, slugifyTitle } from "./paths";
import { formatCompactDate, formatDateTime } from "../../../core/time";

/** 复盘段落的锚点：追加前先剥掉旧段落，避免重复写回时堆出多个标题 */
export const EXPLORE_REVIEW_MARKER = "<!-- obplugin:explore-review -->";
/** 每轮提问 / 拷打的上限 */
export const MAX_EXPLORE_QUESTIONS = 3;
/**
 * 探索短篇的 frontmatter 标记属性：文档内右键追问与底部悬浮输入条据此识别短篇。
 * 只用于 `/explore` 生成的 drafts 短篇，普通笔记不要带这个属性。
 */
export const EXPLORE_PROPERTY = "obplugin-explore";

/** 短篇正文送进提示词的最大字符数，避免长文挤占预算 */
const ESSAY_MAX_CHARS = 8000;

export interface ExploreEssay {
  /** 一级标题（已去掉 Markdown 的 `# `） */
  title: string;
  /** 去掉一级标题后的正文 */
  body: string;
}

/** 已有 Wiki 页面（随机选题时的出发点） */
export interface WikiTopic {
  title: string;
  tags?: string[];
}

export interface ExplorePromptOptions {
  /** 用户指定主题；空串表示随机 */
  topic: string;
  /** 已写过的短篇标题，随机选题时用于避重 */
  avoidTitles: string[];
  at: number;
  /** 已有 Wiki 页面；随机选题时从这些页面延伸，而不是凭空造一个新话题 */
  wikiTopics?: WikiTopic[];
}

/** 塞进提示词的 Wiki 页面上限，避免长 Wiki 挤占预算 */
export const MAX_WIKI_TOPICS = 40;

export interface ExploreQA {
  question: string;
  answer: string;
}

/** 模型有时会把整篇裹进 ```markdown 代码块，这里只剥最外层 */
function unwrapCodeFence(raw: string): string {
  const text = raw.trim();
  const match = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : text;
}

/** 正文截断，保证提示词不会因短篇过长而失焦 */
function clipBody(body: string): string {
  return body.length > ESSAY_MAX_CHARS
    ? `${body.slice(0, ESSAY_MAX_CHARS)}\n\n…（正文已截断）`
    : body;
}

/** 把 Wiki 页面列表压成提示词里的候选清单（去重、截断、最多 3 个标签） */
export function formatWikiTopics(topics: WikiTopic[], limit = MAX_WIKI_TOPICS): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const item of topics) {
    const title = item.title.trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    const tags = (item.tags ?? [])
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 3);
    lines.push(tags.length > 0 ? `- ${title}（标签：${tags.join("、")}）` : `- ${title}`);
    if (lines.length >= limit) break;
  }
  return lines;
}

export function buildExplorePrompt(options: ExplorePromptOptions): string {
  const topic = options.topic.trim();
  const allTopics = options.wikiTopics ?? [];
  const wikiTopics = formatWikiTopics(allTopics);
  // 只有真的因为条数上限被截断才提示「其余略」，去重不算截断
  const uniqueCount = new Set(
    allTopics.map((item) => item.title.trim()).filter(Boolean),
  ).size;
  const trimmedHint = wikiTopics.length < uniqueCount ? "，其余略" : "";
  const topicLines = topic
    ? [`主题：${topic}`]
    : wikiTopics.length > 0
      ? [
          "主题：请从下面这些「已有 Wiki 页面」里挑一个（或把两三个关系密切的页面串起来）做一次延伸探索，不要另起一个跟这些页面无关的全新话题。",
          "- 优先挑只有雏形、缺关键解释的页面；把几个页面串起来时，讲清它们之间被忽略的联系。",
          "- 正文第一段先用一句话点明出发点，例如「我们在《X》里记过它，但 Y 一直没讲透」。",
          "- 已有页面只是跳板：正文必须写出页面里没有的新知识，不要复述笔记里已有的段落。",
          "",
          `可选的已有 Wiki 页面（共 ${wikiTopics.length} 个${trimmedHint}）：`,
          ...wikiTopics,
        ]
      : [
          "主题：请你自己随机挑一个具体、有趣且值得了解的主题。可以从科学、历史、技术、生活、心理、经济、艺术中任选，避免过于宽泛；这是一次随机探索，尽量选读者平时不太会主动去查的东西。",
        ];

  const lines = [
    "你是一位擅长把复杂事物讲清楚的科普作者。请为一位好奇的读者写一篇中文探索短篇。",
    "",
    ...topicLines,
    "",
    "写作要求：",
    "- 通俗易懂，像给聪明的中学生讲明白一件事；先讲清它是什么，再讲清它为什么值得知道。",
    "- 必须有知识含量：至少给出一个关键概念、一个具体例子或一个让人意外的细节，不要只说正确的废话。",
    "- 400~800 字，结构清楚；最多再使用一个二级标题，不要罗列参考文献。",
    "- 只输出 Markdown 正文。第一行必须是 `# 标题`，随后直接开始正文；不要输出前言、解释、字数统计或代码围栏。",
  ];

  const avoid = options.avoidTitles.map((title) => title.trim()).filter(Boolean).slice(0, 20);
  if (avoid.length > 0) {
    lines.push("", `已经有这些短篇，请换一个不同的角度或主题：${avoid.join("、")}`);
  }
  return lines.join("\n");
}

/**
 * 从模型输出里取标题与正文。没有 `# 标题` 时用主题兜底，
 * 保证即使模型格式跑偏也能生成一篇可读的短篇，而不是直接失败。
 */
export function parseExploreEssay(raw: string, fallbackTopic: string): ExploreEssay {
  const text = unwrapCodeFence(raw);
  const heading = text.match(/^\s*#\s+(.+?)\s*$/m);
  if (!heading) {
    return {
      title: fallbackTopic.trim() ? `探索：${fallbackTopic.trim()}` : "随机探索",
      body: text,
    };
  }
  const title = heading[1].replace(/\*\*|`/g, "").trim().slice(0, 100) || "随机探索";
  const at = heading.index ?? 0;
  const body = `${text.slice(0, at)}${text.slice(at + heading[0].length)}`.trim();
  return { title, body };
}

/**
 * 对话里只保留入口，不存短篇全文：
 * 正文已经在主窗口打开，ask / grill 也从文件读正文，
 * 把全文留在会话消息里只会污染后续每轮对话的上下文。
 */
export function renderExploreChatEntry(meta: Pick<ExploreMeta, "path" | "title">): string {
  return [
    `📄 短篇已写入 [[${meta.path}|${meta.title}]]，正文已在主窗口打开。`,
    "右键本条消息可 ask 提问 / grill me 拷打 / 写回短篇。",
  ].join("\n");
}

/** 旧版探索消息把全文放在这个分隔符之后，读到时压缩成入口 */
export const LEGACY_EXPLORE_ENTRY_MARK = "\n\n---\n📄 已写入 [[";

export function renderExploreNote(essay: ExploreEssay, topic: string, at: number): string {
  const source = topic.trim() || "随机探索";
  return [
    "---",
    `${EXPLORE_PROPERTY}: true`,
    "---",
    "",
    `# ${essay.title}`,
    "",
    `> 探索主题：${source} ｜ 生成于 ${formatDateTime(at)}`,
    "",
    essay.body.trim(),
    "",
  ].join("\n");
}

/** metadataCache 的 frontmatter 值 → 是否探索短篇（兼容 YAML 布尔与 TRUE/1 字符串） */
export function isExploreFrontmatter(frontmatter: Record<string, unknown> | null | undefined): boolean {
  if (!frontmatter) return false;
  const value = frontmatter[EXPLORE_PROPERTY];
  if (value === true) return true;
  if (typeof value !== "string") return false;
  const normalized = value.trim().replace(/^['"]|['"]$/g, "").toLowerCase();
  return normalized === "true" || normalized === "yes" || normalized === "1";
}

/** 从文件原文判断 frontmatter 是否带探索标记（不依赖 metadataCache） */
export function hasExploreMarker(content: string): boolean {
  const { frontmatter } = splitFrontmatter(content);
  if (frontmatter === null) return false;
  for (const line of frontmatter.split(/\r?\n/)) {
    const match = line.match(new RegExp(`^${EXPLORE_PROPERTY}\\s*:\\s*(.*)$`, "i"));
    if (!match) continue;
    const value = match[1].trim().replace(/^['"]|['"]$/g, "");
    return /^(true|yes|1)$/i.test(value);
  }
  return false;
}

/**
 * 短篇文件名：`YYYYMMDD-标题.md`。
 * 只精确到天：一天写多篇时按标题区分，重名由调用方追加 `-1` / `-2` 后缀；
 * 具体生成时间记在正文的「生成于」里，文件名保持短、好读。
 */
export function exploreDraftFileName(title: string, at: number): string {
  return `${formatCompactDate(at)}-${slugifyTitle(title, "探索")}.md`;
}

export function buildAskPrompt(title: string, body: string, questions: string[]): string {
  return [
    "你是一位耐心的老师。下面是一篇短篇和读者读完后的疑问，请逐一解答。",
    "",
    "要求：按题号分别回答，最多 3 条；语言通俗，必要时举一个生活中的例子；",
    "问题超出短文范围时明确说明并作简短补充；不要寒暄，也不要复述整篇短文。",
    "",
    `【短篇】${title}`,
    "",
    clipBody(body),
    "",
    "【读者的疑问】",
    ...questions.map((question, index) => `${index + 1}. ${question}`),
  ].join("\n");
}

export function buildGrillPrompt(title: string, body: string): string {
  return [
    "你是一位严格的考官。根据下面的短篇，出不超过 3 道题，检查读者是否真的理解了。",
    "",
    "要求：题目要抓关键概念和容易误解的地方，不要问文中直接照抄的定义；",
    "不要给出答案或提示；每题一行，用 `1. ` `2. ` `3. ` 编号，只输出题目本身。",
    "",
    `【短篇】${title}`,
    "",
    clipBody(body),
  ].join("\n");
}

export function buildGrillEvaluatePrompt(
  title: string,
  body: string,
  qa: ExploreQA[],
): string {
  return [
    "你是一位严格的考官。请根据短篇逐题点评读者的作答。",
    "",
    "要求：最多 3 条，按题号；每条先给「通过 / 有遗漏 / 未掌握」的判断，再用一句话指出具体遗漏或纠正误解；",
    "最后用不超过 30 字给出总体建议；不要把标准答案整段抄出来。",
    "",
    `【短篇】${title}`,
    "",
    clipBody(body),
    "",
    "【作答】",
    ...qa.map(
      (item, index) => `${index + 1}. 问：${item.question}\n   答：${item.answer || "（未作答）"}`,
    ),
  ].join("\n");
}

/**
 * 把用户输入的一行一个问题 / 模型返回的编号题目规整成最多 3 条。
 * 兼容 `-`、`1.`、`1、`、`1)`、`问题：` 与加粗前缀。
 */
export function parseQuestions(raw: string, limit = MAX_EXPLORE_QUESTIONS): string[] {
  const result: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const question = line
      .trim()
      .replace(/^(?:[-*+]\s+|\d+[.、)]\s*)/, "")
      .replace(/^\*\*[^*]{1,12}\*\*[：:]\s*/, "")
      .replace(/^\*\*|\*\*$/g, "")
      .trim();
    if (!question) continue;
    result.push(question);
    if (result.length >= limit) break;
  }
  return result;
}

/** 单轮复盘块；index 从 0 开始，用于跨多次写回保持「第 N 轮」连续 */
function renderExploreRound(round: ExploreRound, index: number): string {
  const label = round.kind === "ask" ? "提问" : "拷打";
  const lines = [`### 第 ${index + 1} 轮 · ${label}`, ""];
  for (const question of round.questions) lines.push(`- 问：${question}`);
  if (round.answers.length > 0) {
    lines.push("", "**我的作答**", "");
    round.answers.forEach((answer, i) => {
      lines.push(`${i + 1}. ${answer || "（未作答）"}`);
    });
  }
  if (round.ai.trim()) {
    lines.push("", `**AI ${round.kind === "ask" ? "解答" : "点评"}**`, "", round.ai.trim());
  }
  return lines.join("\n").trimEnd();
}

/** 复盘段落（幂等：每次按完整轮次重建） */
export function renderExploreReview(rounds: ExploreRound[]): string {
  const lines = [EXPLORE_REVIEW_MARKER, "", "## 学与问（探索闭环）"];
  for (const [index, round] of rounds.entries()) {
    lines.push("", renderExploreRound(round, index));
  }
  return lines.join("\n").trimEnd();
}

/** 取出已有的复盘段（从锚点到文末）；没有锚点返回 null */
export function extractExploreReview(content: string): string | null {
  const index = content.lastIndexOf(EXPLORE_REVIEW_MARKER);
  return index >= 0 ? content.slice(index).trimEnd() : null;
}

/** 已有复盘段里的轮次数（`### 第 N 轮` 个数），用于追加时续编号 */
export function countExploreReviewRounds(review: string): number {
  return (review.match(/^### 第 \d+ 轮 /gm) ?? []).length;
}

/**
 * 只追加待写回的轮次，保留文末已有复盘段。
 * 用于「旧会话丢了、从文档重新建立入口」的情况：不能因为新元数据里只有新轮次
 * 就把用户之前已经写回短篇的问答覆盖掉。
 */
export function appendExploreReviewRounds(content: string, rounds: ExploreRound[]): string {
  if (rounds.length === 0) return content;
  const base = stripExploreReview(content);
  const existing = extractExploreReview(content);
  if (!existing) {
    const review = renderExploreReview(rounds);
    return base ? `${base}\n\n${review}\n` : `${review}\n`;
  }
  const offset = countExploreReviewRounds(existing);
  const appended = rounds
    .map((round, index) => renderExploreRound(round, offset + index))
    .join("\n\n");
  return `${existing}\n\n${appended}\n`;
}

/** 剥掉旧的复盘段落，只保留短篇原文 */
export function stripExploreReview(content: string): string {
  const index = content.lastIndexOf(EXPLORE_REVIEW_MARKER);
  return (index >= 0 ? content.slice(0, index) : content).trimEnd();
}

/** 把全量问答复盘写回短篇；重复调用不会产生重复段落 */
export function appendExploreReview(content: string, rounds: ExploreRound[]): string {
  const base = stripExploreReview(content);
  if (rounds.length === 0) return `${base}\n`;
  return `${base}\n\n${renderExploreReview(rounds)}\n`;
}

/** 反序列化会话时校验 explore 元数据，坏数据直接丢掉而不是让右键菜单崩掉 */
export function normalizeExploreMeta(value: unknown): ExploreMeta | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (typeof data.path !== "string" || !data.path.trim() || hasParentSegment(data.path)) return null;
  if (typeof data.title !== "string" || !data.title.trim()) return null;

  const rounds: ExploreRound[] = [];
  if (Array.isArray(data.rounds)) {
    for (const item of data.rounds.slice(0, 50)) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const round = item as Record<string, unknown>;
      if (round.kind !== "ask" && round.kind !== "grill") continue;
      rounds.push({
        kind: round.kind,
        at: typeof round.at === "number" && Number.isFinite(round.at) ? round.at : 0,
        questions: stringArray(round.questions).slice(0, MAX_EXPLORE_QUESTIONS),
        answers: stringArray(round.answers).slice(0, MAX_EXPLORE_QUESTIONS),
        ai: typeof round.ai === "string" ? round.ai : "",
      });
    }
  }
  const written =
    typeof data.written === "number" && Number.isFinite(data.written)
      ? Math.max(0, Math.min(rounds.length, Math.round(data.written)))
      : 0;

  let pendingGrill: PendingExploreGrill | undefined;
  if (isRecord(data.pendingGrill)) {
    const raw = data.pendingGrill;
    const questions = stringArray(raw.questions)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, MAX_EXPLORE_QUESTIONS);
    if (questions.length > 0) {
      pendingGrill = {
        at: typeof raw.at === "number" && Number.isFinite(raw.at) ? raw.at : 0,
        questions,
        answers: stringArray(raw.answers).slice(0, MAX_EXPLORE_QUESTIONS),
      };
    }
  }
  return {
    path: data.path,
    title: data.title,
    rounds,
    written,
    ...(pendingGrill ? { pendingGrill } : {}),
  };
}

/** 分支 / 追加消息时复制一份，避免新会话与原会话共享 rounds 引用 */
export function cloneExploreMeta(meta: ExploreMeta): ExploreMeta {
  return {
    path: meta.path,
    title: meta.title,
    written: meta.written,
    rounds: meta.rounds.map((round) => ({
      ...round,
      questions: [...round.questions],
      answers: [...round.answers],
    })),
    ...(meta.pendingGrill
      ? {
          pendingGrill: {
            at: meta.pendingGrill.at,
            questions: [...meta.pendingGrill.questions],
            answers: [...meta.pendingGrill.answers],
          },
        }
      : {}),
  };
}
