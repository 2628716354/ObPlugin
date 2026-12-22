/**
 * `/explore` 探索短篇的纯逻辑：提示词、正文解析、问答解析、复盘渲染与元数据校验。
 *
 * 这里不依赖 obsidian / DOM，单测可直接跑；Vault 读写在 ui/wiki-service.ts。
 * 闭环：生成短篇 → ask 提问 → grill me 拷打 → 把问答复盘追加回短篇。
 */
import type {
  ExploreMastery,
  ExploreMeta,
  ExploreRound,
  PendingExploreGrill,
} from "../llm/types";
import { stringArray, uniqueStrings } from "../../../core/array";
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
const EXPLORE_PROPERTY_LINE = new RegExp(`^${EXPLORE_PROPERTY}\\s*:\\s*(.*)$`, "i");

/** 短篇正文送进提示词的最大字符数，避免长文挤占预算 */
const ESSAY_MAX_CHARS = 8000;
/** 掌握档案里盲点 / 已掌握要点的上限，避免提示词越滚越大 */
export const MAX_MASTERY_POINTS = 5;
/** 持续累积的已掌握要点上限 */
const MAX_COVERED_POINTS = 8;
/** 掌握等级上限（5 = 能讲给别人 / 处理边界） */
export const MAX_MASTERY_LEVEL = 5;

const MASTERY_LEVEL_LABELS = [
  "未测 / 完全不会",
  "听过术语",
  "能跟着理解",
  "大部分答对",
  "独立掌握",
  "能讲给别人 / 处理边界",
] as const;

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

/**
 * 探索短篇的固定格式要求：`/explore` 生成与文档右键「调整格式」共用这一份，
 * 调整测试格式时只改这里，避免生成与调整效果不一致。
 */
export function exploreFormatRequirements(): string[] {
  return [
    "- 固定使用四个二级标题，标题文字不要改、不要增删小节，按顺序写；每个小节内部按下面的模板输出，不要把所有内容挤成一整段：",
    "  - ## 问题：用 2 条无序列表分别写「问题点」「目标」，每条以 `- **标签**：` 开头，一句话左右点明要解决的问题与目标；",
    "  - ## 尝试：用 Markdown 表格对比 2~3 种真实或常见的尝试，表头固定为 `| 尝试 | 做法 | 卡点 |`，每行一种尝试，说清做法和为什么不够好；",
    "  - ## 解决：用 2 条无序列表分别写「关键转折」「具体做法」，每条以 `- **标签**：` 开头，具体到它是怎么做的，不要只给结论；",
    "  - ## 为什么这样解决：不要分小点或列表，直接写成 1~2 段连贯文字，讲清原理、取舍（为什么不是别的方案、代价是什么）与适用边界；",
    "- 真实为主：按真实案例写；不确定的具体人名、年份、数字或引文不要编造，改用概括表述或换一个你确定了解的案例，也不要虚构个人经历。",
    "- 必须有知识含量：至少给出一个关键概念、一个具体例子或一个让人意外的细节，不要只说正确的废话。",
    "- 通俗易懂，像给聪明的中学生讲明白一件事；不要罗列参考文献。",
    "- 400~800 字；只输出 Markdown 正文。第一行必须是 `# 标题`，随后直接进入 `## 问题`；不要输出前言、解释、字数统计或代码围栏。",
  ];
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
          "主题：请从下面这些「已有 Wiki 页面」里挑一个（或把两三个关系密切的页面串起来），围绕其中一个具体难题、反直觉现象或工程取舍做一次延伸复盘，不要另起一个跟这些页面无关的全新话题。",
          "- 优先挑只有雏形、缺关键解释的页面；把几个页面串起来时，讲清它们之间被忽略的联系。",
          "- 正文第一段先用一句话点明出发点，例如「我们在《X》里记过它，但它背后的 Y 一直没讲透」。",
          "- 已有页面只是跳板：正文必须写出页面里没有的新知识，不要复述笔记里已有的段落。",
          "",
          `可选的已有 Wiki 页面（共 ${wikiTopics.length} 个${trimmedHint}）：`,
          ...wikiTopics,
        ]
      : [
          "主题：请你自己随机挑一个具体、真实、值得复盘的问题或难题。可以从科学发现、技术工程、产品设计、历史事件、生活决策、心理、经济、艺术中任选，避免过于宽泛；这是一次随机探索，尽量选读者平时不太会主动去查、但解决过程很有启发的问题。",
        ];

  const lines = [
    "你是一位擅长把复杂问题讲透的复盘作者。请为一位好奇的读者写一篇中文探索短篇，复盘一个具体问题是怎么被一步步解决的。",
    "",
    ...topicLines,
    "",
    "写作要求：",
    ...exploreFormatRequirements(),
  ];

  const avoid = options.avoidTitles.map((title) => title.trim()).filter(Boolean).slice(0, 20);
  if (avoid.length > 0) {
    lines.push("", `已经有这些短篇，请换一个不同的角度或主题：${avoid.join("、")}`);
  }
  return lines.join("\n");
}

/** 把已有短篇按最新固定格式整理；只重组结构，不新增原文没有的事实 */
export function buildExploreReformatPrompt(title: string, body: string): string {
  return [
    "你是一位严谨的编辑。下面是一篇探索短篇，请只按最新的固定格式重新整理它的结构，不要重写观点或补充新知识。",
    "",
    "整理要求：",
    "- 保留原标题不变，正文按下面的格式要求重新组织；",
    "- 按模板要求重新排版（列表 / 表格 / 段落）：只调整小节结构、排版格式、标题和表达顺序；不改变原意，不新增原文没有的事实、例子、人名、年份或数据；原文缺少某节素材时，用已有内容归纳到该节，某个条目没有素材就省略，不要编造；",
    "- 只输出整理后的 Markdown 正文（第一行是 `# 标题`），不要输出前言、解释、字数统计或代码围栏。",
    "",
    "格式要求：",
    ...exploreFormatRequirements(),
    "",
    `【原文】${title}`,
    "",
    body.trim(),
  ].join("\n");
}

/**
 * 只替换短篇正文，保留 frontmatter、一级标题、主题行与文末复盘段。
 * 供「调整格式」写回使用，避免重写元数据或覆盖已写回的问答。
 */
export function replaceExploreEssayBody(content: string, essayBody: string): string {
  const reviewIndex = content.lastIndexOf(EXPLORE_REVIEW_MARKER);
  const head = (reviewIndex >= 0 ? content.slice(0, reviewIndex) : content).trimEnd();
  const review = reviewIndex >= 0 ? content.slice(reviewIndex).trimEnd() : null;
  const lines = head.split(/\r?\n/);
  const h1 = lines.findIndex((line) => /^#\s+/.test(line));
  let rebuiltHead: string;
  if (h1 < 0) {
    rebuiltHead = `${head}\n\n${essayBody.trim()}`;
  } else {
    let bodyStart = h1 + 1;
    while (bodyStart < lines.length && lines[bodyStart].trim() === "") bodyStart += 1;
    if (bodyStart < lines.length && /^>\s*探索主题[:：]/.test(lines[bodyStart])) {
      bodyStart += 1;
      while (bodyStart < lines.length && lines[bodyStart].trim() === "") bodyStart += 1;
    }
    const prefix = lines.slice(0, bodyStart).join("\n").trimEnd();
    rebuiltHead = `${prefix}\n\n${essayBody.trim()}`;
  }
  return review ? `${rebuiltHead}\n\n${review}\n` : `${rebuiltHead}\n`;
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
    "右键本条消息可 ask 提问 / grill me 拷打 / explain 直接讲解 / 写回短篇。",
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
    const match = line.match(EXPLORE_PROPERTY_LINE);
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

/** 等级数字 → 中文档位，提示词与总结共用 */
export function masteryLevelLabel(level: number): string {
  const safe = Math.max(0, Math.min(MAX_MASTERY_LEVEL, Math.round(level)));
  return MASTERY_LEVEL_LABELS[safe];
}

/** 出题 / 讲解提示词里的掌握档案块 */
function formatMasteryProfile(mastery: ExploreMastery): string[] {
  return [
    "【读者掌握档案】",
    `- 当前等级：Lv.${mastery.level}/${MAX_MASTERY_LEVEL}（${masteryLevelLabel(mastery.level)}）`,
    `- 待复测盲点：${mastery.blindspots.length > 0 ? mastery.blindspots.join("；") : "暂无"}`,
    `- 已掌握要点：${mastery.covered.length > 0 ? mastery.covered.join("；") : "暂无"}`,
  ];
}

/** 点评后在对话 / 复盘段里展示的一行掌握度摘要 */
export function formatMasterySummary(mastery: ExploreMastery): string {
  const score =
    mastery.total > 0
      ? `${mastery.passed}/${mastery.total} 题通过`
      : "尚未测验";
  const base = `**掌握度**：Lv.${mastery.level}/${MAX_MASTERY_LEVEL}（${score}）`;
  const blind =
    mastery.blindspots.length > 0 ? ` · 待复测：${mastery.blindspots.join("；")}` : "";
  return `${base}${blind}`;
}

export function buildGrillPrompt(title: string, body: string, mastery?: ExploreMastery): string {
  const lines = [
    "你是一位严格的考官。根据下面的短篇，出不超过 3 道题，检查读者是否真的理解了。",
    "",
    "出题要求：",
    "- 题目要抓关键概念和容易误解的地方，不要问文中直接照抄的定义，也不要出纯记忆题；",
    "- 优先从这几类题型里挑：预测结果、解释原因、找漏洞（看似合理但错误的说法的漏洞）、迁移到新场景、连接两个概念；",
    "- 先想好标准答案再定题，确保每题都能依据短篇判定对错；最多 3 题，由易到难；",
    "- 不要给出答案或提示；每题一行，用 `1. ` `2. ` `3. ` 编号，只输出题目本身。",
  ];
  if (mastery) {
    lines.push("", ...formatMasteryProfile(mastery));
    if (mastery.blindspots.length > 0) {
      lines.push("- 优先复测待复测盲点：至少 1 题检验是否真的补上，但不要原样重复旧题；");
    } else {
      lines.push("- 上次没有明显盲点：这次提高难度，出迁移、找漏洞或连接概念的综合题；");
    }
    if (mastery.covered.length > 0) {
      lines.push("- 已掌握要点可用于迁移 / 综合题，不要重复考同一基础定义。");
    }
  }
  lines.push("", `【短篇】${title}`, "", clipBody(body));
  return lines.join("\n");
}

export function buildGrillEvaluatePrompt(
  title: string,
  body: string,
  qa: ExploreQA[],
  mastery?: ExploreMastery,
): string {
  const lines = [
    "你是一位严格的考官。请根据短篇逐题点评读者的作答。",
    "",
    "判级规则（严格执行）：",
    "- 只有完整答出关键要点、逻辑正确才判「通过」；半对、含糊、只复述术语或者说了结论却讲不出原因，都不算通过；",
    "- 方向对但漏掉关键一环判「有遗漏」；答错核心概念、空白或答非所问判「未掌握」；",
    "- 不要奉承，不要替读者补全他没说出的理解，也不要把标准答案整段抄出来；",
    "- 每题先用一句话指出具体遗漏、误解或答对之处，再给一个更窄的追问（只问一个问题，不附答案）；答对时可以反问「如果……还成立吗？」施压；",
    "- 错题变式：对判为「有遗漏」或「未掌握」的题，在逐题点评之后附变式题——考同一个考点但换角度（换问法、换场景或反向提问），不照搬原题、不附答案，用于下一轮重练；",
    "- 最后用不超过 30 字给出下一步建议。",
  ];
  if (mastery) {
    lines.push(
      "",
      `【上次掌握档案】Lv.${mastery.level}/${MAX_MASTERY_LEVEL}（${masteryLevelLabel(mastery.level)}）`,
      `- 待复测盲点：${mastery.blindspots.length > 0 ? mastery.blindspots.join("；") : "暂无"}`,
      `- 已掌握要点：${mastery.covered.length > 0 ? mastery.covered.join("；") : "暂无"}`,
    );
  }
  lines.push(
    "",
    `【短篇】${title}`,
    "",
    clipBody(body),
    "",
    "【作答】",
    ...qa.map(
      (item, index) => `${index + 1}. 问：${item.question}\n   答：${item.answer || "（未作答）"}`,
    ),
    "",
    "输出格式（严格按此，最多 3 条，按题号）：",
    "1. 通过｜有遗漏｜未掌握：<具体点评>",
    "变式题：<考同一个考点、换角度或换场景的新题，不照搬原题、不附答案>",
    "【掌握度】通过=<通过题数> 总数=<总题数> 已掌握=<要点；要点> 待复测=<盲点；盲点>",
    "（「已掌握」「待复测」用分号分隔、各不超过 5 条；没有写「无」）",
    "（变式题只给本轮「有遗漏」或「未掌握」的题，每题最多 1 道、整轮最多 2 道，每行以 `变式题：` 开头；全部通过就不写变式题）",
  );
  return lines.join("\n");
}

/** 逃生口：跳过考试，直接针对掌握档案里的盲点讲透 */
export function buildExplainPrompt(title: string, body: string, mastery?: ExploreMastery): string {
  const lines = [
    "你是一位耐心的老师。读者刚读完下面的探索短篇，请直接、清楚地讲解，不要再出题考他。",
    "",
    "讲解要求：",
    "- 先一句话说明这篇短篇最核心的一个概念；",
    "- 待复测盲点要逐一讲透：是什么、为什么、常见误解是什么，各配一个具体例子；",
    "- 已掌握的部分一句话带过，不要整篇复述原文；",
    "- 篇幅 300~600 字，分点讲，用日常语言；",
    "- 最后用一句话告诉读者怎么用自己的话复述或验证是否真的懂了。",
  ];
  if (mastery) {
    lines.push("", ...formatMasteryProfile(mastery));
    if (mastery.blindspots.length === 0) {
      lines.push("- 还没有明显盲点：挑短篇里最重要、最容易误解的 2~3 个点讲透。");
    }
  }
  lines.push("", `【短篇】${title}`, "", clipBody(body));
  return lines.join("\n");
}

/** 单题判词；unknown = 模型没按格式给出判断 */
export type GrillVerdict = "pass" | "partial" | "fail" | "unknown";

export interface GrillEvaluation {
  /** 给读者看的点评正文（已去掉【掌握度】机器行） */
  feedback: string;
  passed: number;
  total: number;
  verdicts: GrillVerdict[];
  covered: string[];
  /** undefined = 模型没写待复测也推不出来，更新时保留旧盲点 */
  blindspots?: string[];
  /** 是否给出了可用的判级信号（判词行或【掌握度】块） */
  recognized: boolean;
  /** 错题变式题（从点评里抽出，最多 3 道，不含答案） */
  variants: string[];
}

const VERDICT_BY_LABEL: Record<string, GrillVerdict> = {
  通过: "pass",
  有遗漏: "partial",
  未掌握: "fail",
};

/** 分号 / 顿号分隔的要点清单：去掉「无」、去重、截断 */
function parseMasteryPoints(text: string, limit: number): string[] {
  const raw = text
    .trim()
    .replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, "");
  if (!raw || /^(无|没有|暂无|none|n\/a|-|—|–)$/i.test(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[；;、]/)) {
    const item = part
      .trim()
      .replace(/^[-*·•]\s*/, "")
      .replace(/[。；;、]+$/, "")
      .slice(0, 80);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}

function parseCount(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = value.match(/\d+/);
  if (!match) return undefined;
  const count = Number(match[0]);
  return Number.isFinite(count) ? count : undefined;
}

/**
 * 解析模型 grill 点评：逐题判词 + 末尾 `【掌握度】…` 机器行。
 * 机器行不展示给读者，由调用方替换成 `formatMasterySummary()`。
 */
export function parseGrillEvaluation(raw: string, qa: ExploreQA[]): GrillEvaluation {
  const feedbackLines: string[] = [];
  const verdicts: GrillVerdict[] = [];
  const variants: string[] = [];
  let blockBody: string | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const block = line.match(/^\s*【\s*掌握(?:度|情况)\s*】\s*(.*)$/);
    if (block) {
      blockBody = block[1] ?? "";
      continue;
    }
    // 变式题单独收集，不留在点评正文里（下一轮 grill 先作答）
    const variant = line.match(
      /^\s*(?:[-*•]\s*)?(?:\*\*)?\s*(?:错题)?变式题?\s*(?:\*\*)?\s*[：:]\s*(?:\*\*)?\s*(.+?)\s*$/,
    );
    if (variant) {
      const question = variant[1].replace(/\*\*$/g, "").trim();
      if (question && variants.length < MAX_EXPLORE_QUESTIONS && !variants.includes(question)) {
        variants.push(question);
      }
      continue;
    }
    feedbackLines.push(line);
    const plain = line.replace(/\*\*/g, "").trim();
    const verdict = plain.match(
      /^(\d+)\s*[.、)]\s*(?:(?:判断|点评)\s*[：:]\s*)?(通过|有遗漏|未掌握)(?:[：:，,、.\-—]\s*|\s+)?(.*)$/,
    );
    if (verdict && verdicts.length < MAX_EXPLORE_QUESTIONS) {
      verdicts.push(VERDICT_BY_LABEL[verdict[2]] ?? "unknown");
    }
  }

  let blockPassed: number | undefined;
  let blockTotal: number | undefined;
  let blockCovered: string[] | undefined;
  let blockBlindspots: string[] | undefined;
  if (blockBody !== null) {
    const positions: { key: string; start: number; end: number }[] = [];
    const keyRe = /(通过|总数|已掌握|待复测)\s*[=＝:：]\s*/g;
    let match: RegExpExecArray | null;
    while ((match = keyRe.exec(blockBody))) {
      positions.push({ key: match[1], start: match.index, end: keyRe.lastIndex });
    }
    const values: Record<string, string> = {};
    positions.forEach((pos, index) => {
      const next = positions[index + 1]?.start ?? blockBody.length;
      values[pos.key] = blockBody.slice(pos.end, next).trim();
    });
    blockPassed = parseCount(values["通过"]);
    blockTotal = parseCount(values["总数"]);
    if ("已掌握" in values) blockCovered = parseMasteryPoints(values["已掌握"], MAX_MASTERY_POINTS);
    if ("待复测" in values) blockBlindspots = parseMasteryPoints(values["待复测"], MAX_MASTERY_POINTS);
  }

  const qaTotal = Math.max(0, Math.min(MAX_EXPLORE_QUESTIONS, qa.length));
  const total =
    qaTotal > 0
      ? qaTotal
      : Math.max(0, Math.min(MAX_EXPLORE_QUESTIONS, blockTotal ?? verdicts.length));
  const verdictPassed = verdicts.filter((item) => item === "pass").length;
  const passed = Math.max(0, Math.min(total, blockPassed ?? verdictPassed));

  let blindspots = blockBlindspots;
  if (blindspots === undefined && verdicts.length > 0) {
    const derived: string[] = [];
    const count = Math.min(qa.length, verdicts.length);
    for (let index = 0; index < count; index += 1) {
      if (verdicts[index] === "pass") continue;
      const question = qa[index]?.question.trim().slice(0, 80);
      if (question) derived.push(question);
    }
    // 全对时不给盲点信号，保留旧档案里的盲点（可能只是这轮没考到）
    if (derived.length > 0) blindspots = derived.slice(0, MAX_MASTERY_POINTS);
  }

  return {
    feedback: feedbackLines.join("\n").trim(),
    passed,
    total,
    verdicts,
    covered: blockCovered ?? [],
    ...(blindspots !== undefined ? { blindspots } : {}),
    recognized: blockBody !== null || verdicts.length > 0,
    variants,
  };
}

/** 由通过比例推等级：全对才到 4，连续全对（上次已 4+）才升 5；半对不算对 */
export function deriveMasteryLevel(
  passed: number,
  total: number,
  answered: number,
  previousLevel = 0,
): number {
  const previous = Math.max(0, Math.min(MAX_MASTERY_LEVEL, Math.round(previousLevel)));
  if (total <= 0 || answered <= 0) return previous;
  const correct = Math.max(0, Math.min(total, Math.round(passed)));
  if (correct === total) return previous >= 4 ? MAX_MASTERY_LEVEL : 4;
  const ratio = correct / total;
  if (ratio >= 2 / 3) return 3;
  if (ratio >= 1 / 3) return 2;
  return 1;
}

/** 新要点在前合并去重，保留上限 */
function mergeMasteryPoints(previous: string[], next: string[], limit: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of [...next, ...previous]) {
    const value = item.trim().slice(0, 80);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= limit) break;
  }
  return result;
}

/** 一轮 grill 结束后合并掌握档案：等级按证据重算，盲点替换、已掌握累积 */
export function updateExploreMastery(
  previous: ExploreMastery | undefined,
  evaluation: GrillEvaluation,
  answers: string[],
  at: number,
): ExploreMastery {
  const total = Math.max(0, Math.min(MAX_EXPLORE_QUESTIONS, Math.round(evaluation.total)));
  const passed = Math.max(0, Math.min(total, Math.round(evaluation.passed)));
  const answered = answers
    .slice(0, total > 0 ? total : answers.length)
    .filter((item) => item.trim().length > 0).length;
  const level = deriveMasteryLevel(passed, total, answered, previous?.level ?? 0);
  const blindspots = (evaluation.blindspots ?? previous?.blindspots ?? []).slice(
    0,
    MAX_MASTERY_POINTS,
  );
  const covered = mergeMasteryPoints(previous?.covered ?? [], evaluation.covered, MAX_COVERED_POINTS);
  return {
    level,
    passed,
    total,
    blindspots,
    covered,
    updatedAt: at,
  };
}

/** 校验持久化的掌握档案；字段坏了整块丢掉，不拖垮元数据 */
export function normalizeExploreMastery(value: unknown): ExploreMastery | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.level !== "number" || !Number.isFinite(value.level)) return undefined;
  const level = Math.max(0, Math.min(MAX_MASTERY_LEVEL, Math.round(value.level)));
  const total =
    typeof value.total === "number" && Number.isFinite(value.total)
      ? Math.max(0, Math.min(MAX_EXPLORE_QUESTIONS, Math.round(value.total)))
      : 0;
  const passed =
    typeof value.passed === "number" && Number.isFinite(value.passed)
      ? Math.max(0, Math.min(total, Math.round(value.passed)))
      : 0;
  const cleanPoints = (input: unknown, limit: number): string[] =>
    uniqueStrings(
      stringArray(input)
        .map((item) => item.trim().slice(0, 80))
        .filter(Boolean),
    ).slice(0, limit);
  return {
    level,
    passed,
    total,
    blindspots: cleanPoints(value.blindspots, MAX_MASTERY_POINTS),
    covered: cleanPoints(value.covered, MAX_COVERED_POINTS),
    updatedAt:
      typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt)
        ? value.updatedAt
        : 0,
  };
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
  const label = round.kind === "ask" ? "提问" : round.kind === "grill" ? "拷打" : "讲解";
  const aiLabel = round.kind === "ask" ? "解答" : round.kind === "grill" ? "点评" : "讲解";
  const lines = [`### 第 ${index + 1} 轮 · ${label}`];
  if (round.questions.length > 0) {
    lines.push("");
    for (const question of round.questions) lines.push(`- 问：${question}`);
    if (round.answers.length > 0) {
      lines.push("", "**我的作答**", "");
      round.answers.forEach((answer, i) => {
        lines.push(`${i + 1}. ${answer || "（未作答）"}`);
      });
    }
  }
  if (round.ai.trim()) {
    lines.push("", `**AI ${aiLabel}**`, "", round.ai.trim());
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
      if (round.kind !== "ask" && round.kind !== "grill" && round.kind !== "explain") continue;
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
  const mastery = normalizeExploreMastery(data.mastery);
  return {
    path: data.path,
    title: data.title,
    rounds,
    written,
    ...(pendingGrill ? { pendingGrill } : {}),
    ...(mastery ? { mastery } : {}),
  };
}

function cloneMastery(mastery: ExploreMastery): ExploreMastery {
  return {
    ...mastery,
    blindspots: [...mastery.blindspots],
    covered: [...mastery.covered],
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
    ...(meta.mastery ? { mastery: cloneMastery(meta.mastery) } : {}),
  };
}
