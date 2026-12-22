/**
 * `/lint` 的全局体检：提示词与结果解析（纯逻辑，不依赖 obsidian）。
 *
 * 与 ingest 的区别：ingest 关注「一篇素材怎么拆成页面」，lint 关注
 * 「整个 Wiki 的结构是否合理」，允许合并重复页、删除空页/无用页。
 *
 * 两阶段（2026-12-10 用户拍板）：阶段一只出计划（不写正文，输出小、便宜），
 * 阶段二按预算分批把要改的页面全文发过去改写。这样既不用「首轮就尝试全量改写」，
 * 也不会出现「补一轮又补一轮」的链式追加。
 */
import { excerpt, stripCodeFence } from "./json";
import type { LintIssue } from "./lint";
import {
  hasUnsafeWikiPathChars,
  normalizeVaultPath,
  normalizeWikiPagePath,
  rewriteWikiLinks,
  titleFromPath,
  wikiRenameLinkPairs,
} from "./paths";
import { normalizeTags } from "./tags";

/** 送给模型的单个页面摘要 */
export interface LintPageDigest {
  path: string;
  title: string;
  tags: string[];
  /** 去掉 frontmatter 的正文 */
  body: string;
}

export interface LintPlanPage {
  path: string;
  title: string;
  content: string;
  tags: string[];
}

/** 阶段二的结果：要写回的页面 + 要删除的页面 */
export interface LintPlan {
  summary: string;
  pages: LintPlanPage[];
  delete: string[];
}

/** 阶段一的计划：只给路径，不写正文 */
export interface LintOutline {
  summary: string;
  /** 需要重写 / 合并 / 改标签的页面 */
  rewrite: string[];
  /** 计划删除的页面 */
  delete: string[];
}

/**
 * 阶段一每页最多给多少字：只够判断主题与是否重复，细读留给阶段二。
 * 给 2500 会让大 Wiki 的「出计划」变成一次几乎全量通读，代理要思考几分钟。
 */
const MAX_OUTLINE_PAGE_CHARS = 700;
/**
 * 阶段一正文总预算（硬上限）：计划阶段不该继承改写预算。
 * 之前直接沿用 `contextTokenBudget×2`（默认 16 万字），阶段一光输入就十几万字符，
 * 118 秒都算快的；这里压到 2.4 万字，目录仍然全量，够做结构判断。
 */
const MAX_OUTLINE_CHARS = 24_000;
/** 阶段一 `index.md` 最多带多少字：索引只用来认主题分组，超长就截断 */
const MAX_OUTLINE_INDEX_CHARS = 8_000;
/** 阶段一最多列多少条本地问题：几百条断链会把提示词撑大，且对结构判断没增益 */
const MAX_OUTLINE_ISSUES = 80;
/** 改写轮每页给多少字：这一轮就是拿全文来重写的，尽量别再截断 */
const MAX_FOCUS_PAGE_CHARS = 12_000;
/** 改写轮正文预算默认值：目录始终完整，只限制正文 */
const MAX_TOTAL_CHARS = 60_000;

export interface LintPromptInput {
  root: string;
  pages: LintPageDigest[];
  issues: LintIssue[];
  index: string;
  maxTags: number;
  /** 本轮正文总字符预算 */
  maxChars?: number;
  /** 本轮单页正文上限 */
  pageChars?: number;
}

/** 目录排序：问题多的页排前面，其次按路径 */
function orderPages(pages: LintPageDigest[], issues: LintIssue[]): LintPageDigest[] {
  const issueCount = new Map<string, number>();
  for (const issue of issues) {
    issueCount.set(issue.path, (issueCount.get(issue.path) ?? 0) + 1);
  }
  return pages.toSorted((a, b) => {
    const diff = (issueCount.get(b.path) ?? 0) - (issueCount.get(a.path) ?? 0);
    return diff !== 0 ? diff : a.path.localeCompare(b.path, "zh-CN");
  });
}

function issueLinesOf(issues: LintIssue[]): string {
  return issues.length > 0
    ? issues.map((issue) => `- [${issue.kind}] ${issue.path}：${issue.detail}`).join("\n")
    : "- 无";
}

function catalogOf(pages: LintPageDigest[]): string {
  return pages
    .map((page) => `- ${page.path}｜${page.title}｜${page.tags.join(", ") || "无标签"}`)
    .join("\n");
}

/** 按预算裁正文；返回节选块与页数 */
function excerptOf(
  ordered: LintPageDigest[],
  perPage: number,
  total: number,
): { blocks: string[]; pages: number } {
  let budget = total;
  const blocks: string[] = [];
  for (const page of ordered) {
    if (budget <= 0) break;
    const body = page.body.trim();
    const limit = Math.min(perPage, budget);
    const cut = body.slice(0, limit);
    budget -= cut.length;
    blocks.push(
      [
        `### ${page.path}`,
        `标题：${page.title}`,
        `标签：${page.tags.join(", ") || "（无）"}`,
        "",
        cut,
        cut.length < body.length ? "…（已截断）" : "",
      ]
        .join("\n")
        .trim(),
    );
  }
  return { blocks, pages: blocks.length };
}

const OUTLINE_SCHEMA =
  '{"summary":"整体结论与本次调整说明","rewrite":["要重写/合并/改标签的页面路径"],"delete":["要删除的页面路径"]}';

const PLAN_SCHEMA =
  '{"summary":"本次改写的说明","pages":[{"path":"...","title":"...","content":"完整正文（不含 frontmatter tags）","tags":["..."],"action":"update"}],"delete":["..."]}';

/**
 * 阶段一：只出计划。
 * 给全量目录 + 问题页优先的正文节选 + index，要求模型给出 rewrite / delete 路径，
 * 不要求输出任何页面正文——输出小、单轮就能定结构，也避免「改写没看全文的页」。
 */
export function buildLintOutlinePrompt(input: LintPromptInput): string {
  const { root, pages, issues, index, maxTags } = input;
  const ordered = orderPages(pages, issues);
  // 阶段一有自己的上限：即使调用方按改写预算传进来，也不会让计划阶段读十几万字
  const outlineChars = Math.min(input.maxChars ?? MAX_OUTLINE_CHARS, MAX_OUTLINE_CHARS);
  const { blocks, pages: shown } = excerptOf(
    ordered,
    Math.min(input.pageChars ?? MAX_OUTLINE_PAGE_CHARS, MAX_OUTLINE_PAGE_CHARS),
    outlineChars,
  );
  const indexText = index.trim();
  const indexBody = indexText
    ? indexText.slice(0, MAX_OUTLINE_INDEX_CHARS) +
      (indexText.length > MAX_OUTLINE_INDEX_CHARS ? "\n…（索引过长，已截断）" : "")
    : "（空）";
  // 问题清单按条数截断：几十条足够看出问题类型分布，几百条只会拖慢首字
  const shownIssues = issues.slice(0, MAX_OUTLINE_ISSUES);
  const hiddenIssues = issues.length - shownIssues.length;
  const issueText =
    issueLinesOf(shownIssues) +
    (hiddenIssues > 0 ? `\n- …另有 ${hiddenIssues} 条同类问题，按上面的类型分布理解即可` : "");

  return [
    "你是 Wiki 的维护者。请从整体结构出发做一次全局体检。",
    "**这一轮只输出调整计划，不要写任何页面正文**：正文会在下一轮由插件把全文发给你再改写。",
    "",
    "## 本地检查发现的问题",
    issueText,
    "",
    "## 当前 Wiki 索引",
    indexBody,
    "",
    `## 页面目录（根目录：${root || "Vault 根"}，共 ${pages.length} 个页面）`,
    catalogOf(ordered),
    "",
    `## 重点页面正文节选（问题页优先，每页最多 ${MAX_OUTLINE_PAGE_CHARS} 字，共 ${shown} 页，其余页面只有目录）`,
    ...blocks,
    "",
    "## 你的任务",
    "1. 先判断整体结构：主题分组是否混乱、是否存在重复/近重复页面、标签体系是否一致、断链/空页/缺标题等。",
    "2. `rewrite` 只放**确实需要改内容**的页面：内容重复要合并、结构要重排、标签要统一、断链要修、空洞/过时要补。合并重复页时，保留页写进 `rewrite`，被并入的源页写进 `delete`。`orphan-page`（没有其他页面链接到它）优先把该页并入相关主题页并 `delete`，或在相关页补 `[[指向它的链接]]`（把那个相关页放进 `rewrite`）；`cjk-bold` 按问题清单给的修法改语序或在标点一侧补半角空格（该页放进 `rewrite`）。",
    "3. `delete` 只放确认要删的页面（空页、无价值重复页、确认无用的断链页）。删除不可逆，宁可不删。",
    "4. 没有问题的页面不要放进来——不要为了整齐而大改正常页面。",
    "5. **这一轮不要逐字精读正文**：靠目录的路径/标题/标签、索引、问题清单和上面少量节选判断结构即可。拿不准要不要改的页面，直接放进 `rewrite`，下一轮会给全文由那一轮决定改不改。",
    "6. 只读目录 + 节选就能定的结构问题（删空页、合并重复页、统一标签）现在就定下来，不要留给下一轮。",
    `7. 路径必须位于 \`${root || ""}/wiki\` 下、以 .md 结尾，不得包含 \`..\`；文件名 / 目录名不得包含 #、|、^、[、] 等链接特殊字符（C# 写成 CSharp，正文链接里的 # 只用于标题小节）；标签最多 ${maxTags} 个。`,
    "",
    "只输出一个 JSON 对象，不要 Markdown 代码块、不要额外解释：",
    OUTLINE_SCHEMA,
  ].join("\n");
}

/**
 * 阶段二：给本批页面的全文，要求输出改写后的完整正文。
 * 问题清单只保留本批页面的条目，索引不再重复发送（阶段一已经用过）。
 */
export function buildLintRewritePrompt(input: {
  root: string;
  pages: LintPageDigest[];
  issues: LintIssue[];
  maxTags: number;
  /** 第几批 / 共几批，仅用于提示 */
  batch?: number;
  batches?: number;
  maxChars?: number;
  pageChars?: number;
}): string {
  const { root, pages, issues, maxTags } = input;
  const scoped = issues.filter((issue) => pages.some((page) => page.path === issue.path));
  const ordered = orderPages(pages, scoped);
  const { blocks, pages: shown } = excerptOf(
    ordered,
    input.pageChars ?? MAX_FOCUS_PAGE_CHARS,
    input.maxChars ?? MAX_TOTAL_CHARS,
  );
  const batches = input.batches ?? 1;
  const batchNote =
    batches > 1 && input.batch ? `（第 ${input.batch}/${batches} 批）` : "";

  return [
    `这是全局体检的改写阶段${batchNote}：上一步的计划已经把下面这些页面标为需要改，这里是它们的全文。`,
    "请直接给出这些页面修改后的完整内容，不要只给建议。",
    "",
    "## 这些页面的本地检查问题",
    issueLinesOf(scoped),
    "",
    `## 本批页面（共 ${pages.length} 个）`,
    catalogOf(ordered),
    "",
    `## 本批页面全文（共 ${shown} 页）`,
    ...blocks,
    "",
    "## 你的任务",
    "1. 只处理上面给了全文的页面，不要凭空改写没给正文的页面。",
    "2. 需要改就产出完整页面内容（保留全部有价值信息）；确实不需要改的页面不要出现在 `pages` 里。改写时顺手：按问题清单的修法消除 `cjk-bold`（调语序或在标点一侧补半角空格）；合并/改写后在正文用 `[[页面相对路径|标题]]` 链接相关页面，避免留下 `orphan-page`。",
    "3. 合并重复内容时，保留页写进 `pages`，被并入的源页写进 `delete`。",
    `4. 页面路径必须位于 \`${root || ""}/wiki\` 下、以 .md 结尾，不得包含 \`..\`；文件名 / 目录名不得包含 #、|、^、[、] 等链接特殊字符（C# 写成 CSharp，正文链接里的 # 只用于标题小节）；标签最多 ${maxTags} 个。`,
    "5. `pages` 里只放你实际改动的页面，action 固定为 update。",
    "6. frontmatter 的 author 等属性禁止写 `[[wiki 链接]]`（会在关系图谱生成孤立作者节点），请直接删除这类属性。",
    "",
    "只输出一个 JSON 对象，不要 Markdown 代码块、不要额外解释：",
    PLAN_SCHEMA,
  ].join("\n");
}

/**
 * 改写批次会要求模型输出整页 JSON，按 maxTokens 换算一个保守的输出字符预算：
 * 中文 JSON 约 2 字符/token，乘 1.4 留冗余，避免一次塞太多页导致响应被截断。
 */
export function rewriteOutputBudgetChars(maxTokens: number): number {
  return Math.max(4_000, Math.floor(Math.max(1, maxTokens) * 1.4));
}

/** 把待改写页面按字符预算分批；每批至少一页，避免超大页被切成无法改写的碎片 */
export function planRewriteBatches(
  pages: LintPageDigest[],
  maxChars: number,
  pageChars = MAX_FOCUS_PAGE_CHARS,
): LintPageDigest[][] {
  // 预算按本批正文总量算；单页再大也独占一批（循环里 current 非空才切）
  const limit = Math.max(1, maxChars);
  const batches: LintPageDigest[][] = [];
  let current: LintPageDigest[] = [];
  let used = 0;
  for (const page of pages) {
    const cost = Math.min(page.body.trim().length, pageChars) + 200;
    if (current.length > 0 && used + cost > limit) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(page);
    used += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function parseObject(raw: string): Record<string, unknown> {
  const text = stripCodeFence(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    const truncated = !text.trimEnd().endsWith("}");
    const hint = truncated
      ? "可能原因：输出被截断（可在「高级设置」调大 maxTokens，或先减少 Wiki 页面数量）。"
      : "可能原因：AI 返回了 JSON 之外的说明文字。";
    throw new Error(`AI 返回内容不是合法 JSON，无法应用全局调整。${hint}\n原文开头：\n${excerpt(raw, 400)}`);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`AI 返回的 JSON 必须是对象。\n原文开头：\n${excerpt(raw, 400)}`);
  }
  return data as Record<string, unknown>;
}

/** 解析阶段一的计划；路径必须位于 `<root>/wiki`，不存在的页面直接忽略（不值得整单失败） */
export function parseLintOutline(raw: string, root: string, existing: string[]): LintOutline {
  const record = parseObject(raw);
  const summary = typeof record.summary === "string" ? record.summary.trim() : "";
  const existingSet = new Set(existing);

  const rewrite: string[] = [];
  for (const item of Array.isArray(record.rewrite) ? record.rewrite : []) {
    if (typeof item !== "string" || !item.trim()) continue;
    const path = normalizeWikiPagePath(root, item.trim());
    if (!path || !existingSet.has(path)) continue;
    if (!rewrite.includes(path)) rewrite.push(path);
  }

  const deletePaths: string[] = [];
  for (const item of Array.isArray(record.delete) ? record.delete : []) {
    if (typeof item !== "string" || !item.trim()) continue;
    const path = normalizeWikiPagePath(root, item.trim());
    if (!path || !existingSet.has(path)) continue;
    if (!deletePaths.includes(path)) deletePaths.push(path);
  }

  return { summary, rewrite, delete: deletePaths };
}

/** 解析阶段二的改写结果；页面与删除路径都必须位于 `<root>/wiki` */
export function parseLintPlan(
  raw: string,
  root: string,
  maxTags: number,
  existing: string[],
): LintPlan {
  const record = parseObject(raw);
  const summary = typeof record.summary === "string" ? record.summary.trim() : "";

  const pages: LintPlanPage[] = [];
  const seen = new Set<string>();
  const linkPairs: { from: string; to: string }[] = [];
  for (const item of Array.isArray(record.pages) ? record.pages : []) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const page = item as Record<string, unknown>;
    const rawPath = typeof page.path === "string" ? page.path.trim() : "";
    if (!rawPath) continue;
    const path = normalizeWikiPagePath(root, rawPath);
    if (!path) throw new Error(`页面路径不合法：${rawPath}`);
    if (seen.has(path)) throw new Error(`页面路径重复：${path}`);
    seen.add(path);
    if (hasUnsafeWikiPathChars(rawPath)) {
      linkPairs.push(...wikiRenameLinkPairs(root, normalizeVaultPath(rawPath), path));
    }
    const content = typeof page.content === "string" ? page.content : "";
    // 空正文会直接把原页面清空：宁可本批失败，也不能静默覆盖
    if (!content.trim()) throw new Error(`页面内容为空，拒绝覆盖：${path}`);
    pages.push({
      path,
      title:
        (typeof page.title === "string" ? page.title.trim() : "") || titleFromPath(path),
      content,
      tags: normalizeTags(page.tags, maxTags),
    });
  }
  if (linkPairs.length > 0) {
    for (const page of pages) {
      page.content = rewriteWikiLinks(page.content, linkPairs);
    }
  }

  const existingSet = new Set(existing);
  const deletePaths: string[] = [];
  for (const item of Array.isArray(record.delete) ? record.delete : []) {
    if (typeof item !== "string" || !item.trim()) continue;
    const path = normalizeWikiPagePath(root, item.trim());
    if (!path) throw new Error(`删除路径不合法：${item}`);
    if (!existingSet.has(path)) {
      throw new Error(`只能删除已存在的 Wiki 页面：${path}`);
    }
    if (!deletePaths.includes(path)) deletePaths.push(path);
  }

  return { summary, pages, delete: deletePaths };
}
