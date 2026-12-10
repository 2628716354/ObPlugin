/**
 * `/lint` 的全局体检：提示词与结果解析（纯逻辑，不依赖 obsidian）。
 *
 * 与 ingest 的区别：ingest 关注「一篇素材怎么拆成页面」，lint 关注
 * 「整个 Wiki 的结构是否合理」，允许合并重复页、删除空页/无用页。
 */
import type { LintIssue } from "./lint";
import { normalizeWikiPagePath, titleFromPath } from "./paths";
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

export interface LintPlan {
  summary: string;
  pages: LintPlanPage[];
  delete: string[];
  /** 需要看全文才能改的页面：调用方据此发起「补齐轮」，一次 /lint 就能把活干完 */
  needFull: string[];
}

/** 首轮每页最多给多少字：够模型判断要不要改，长了就请求全文 */
const MAX_FIRST_PAGE_CHARS = 2500;
/** 补齐轮每页给多少字：这一轮就是拿全文来重写的，尽量别再截断 */
const MAX_FOCUS_PAGE_CHARS = 12_000;
/** 正文节选总预算默认值：目录始终完整，只限制正文，避免大体量 Wiki 把提示词撑爆 */
const MAX_TOTAL_CHARS = 60_000;

export interface LintPromptInput {
  root: string;
  pages: LintPageDigest[];
  issues: LintIssue[];
  index: string;
  maxTags: number;
  /** 补齐轮：1 为首轮，>1 表示只处理上一轮 needFull 的页面 */
  round?: number;
  /** 本轮正文总字符预算 */
  maxChars?: number;
  /** 本轮单页正文上限 */
  pageChars?: number;
}

/** 构造全局体检提示词：全量目录 + 问题页优先的正文节选；补齐轮只给指定页面全文 */
export function buildLintPrompt(input: LintPromptInput): string {
  const { root, pages, issues, index, maxTags } = input;
  const round = input.round ?? 1;
  const focus = round > 1;
  const perPage = input.pageChars ?? (focus ? MAX_FOCUS_PAGE_CHARS : MAX_FIRST_PAGE_CHARS);
  const total = input.maxChars ?? MAX_TOTAL_CHARS;

  // 补齐轮只重写本轮给了全文的页面：全量索引与别页的问题再也用不上，
  // 带上只是白烧输入。只保留本轮页面的问题，让模型知道该修什么。
  const focusPaths = focus ? new Set(pages.map((page) => page.path)) : null;
  const scopedIssues = focusPaths
    ? issues.filter((issue) => focusPaths.has(issue.path))
    : issues;
  const issueLines =
    scopedIssues.length > 0
      ? scopedIssues.map((issue) => `- [${issue.kind}] ${issue.path}：${issue.detail}`).join("\n")
      : "- 无";

  const issueCount = new Map<string, number>();
  for (const issue of scopedIssues) {
    issueCount.set(issue.path, (issueCount.get(issue.path) ?? 0) + 1);
  }
  const ordered = pages.toSorted((a, b) => {
    const diff = (issueCount.get(b.path) ?? 0) - (issueCount.get(a.path) ?? 0);
    return diff !== 0 ? diff : a.path.localeCompare(b.path, "zh-CN");
  });

  const catalog = ordered
    .map((page) => `- ${page.path}｜${page.title}｜${page.tags.join(", ") || "无标签"}`)
    .join("\n");

  let budget = total;
  const excerpts: string[] = [];
  for (const page of ordered) {
    if (budget <= 0) break;
    const body = page.body.trim();
    const limit = Math.min(perPage, budget);
    const cut = body.slice(0, limit);
    budget -= cut.length;
    excerpts.push(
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

  const intro = focus
    ? [
        `这是全局体检的补齐轮（第 ${round} 轮）：上一轮你请求了下面这些页面的全文。`,
        "本轮的正文就是这些页面，请直接给出需要修改的页面的完整内容。",
      ]
    : ["你是 Wiki 的维护者。请从整体结构出发做一次全局体检，而不是逐篇改写。"];

  const tasks = focus
    ? [
        "1. 本轮只处理下面给了全文的页面，其余页面上一轮已经处理或无需改动。",
        "2. 需要改就产出完整页面内容（不要只给建议），保留全部有价值信息；合并重复内容时把源页列入 delete。",
        "3. 确实还要看别的页面全文时，把路径放进 needFull；不要凭空改写没给正文的页面。",
        `4. 页面路径必须位于 \`${root || ""}/wiki\` 下、以 .md 结尾，不得包含 \`..\`；标签最多 ${maxTags} 个。`,
        "5. pages 里只放你实际改动的页面，action 固定为 update。",
      ]
    : [
        "1. 先判断整体结构：主题分组是否混乱、是否存在重复/近重复页面、标签体系是否一致、断链/空页/缺标题等。",
        "2. 需要调整时，直接产出调整后的完整页面内容（不要只给建议）。可以合并重复页面：内容并入保留页，源页列入 delete。",
        "3. 可以删除空页面、无价值重复页、确认无用的断链页；删除前必须确认其内容已被保留页覆盖或确实无内容。",
        "4. 保留所有有价值的信息，宁可不改也不要丢内容；不要为了整齐而大改没有问题的页面。",
        `5. 页面路径必须位于 \`${root || ""}/wiki\` 下、以 .md 结尾，不得包含 \`..\`；标签最多 ${maxTags} 个。`,
        "6. pages 里只放你实际改动的页面，action 固定为 update；delete 放要删除的页面路径。",
        "7. frontmatter 的 author 等属性禁止写 `[[wiki 链接]]`（会在 Obsidian 关系图谱生成孤立作者节点），请直接删除这类属性，作者信息由 source 保留。",
        "8. 尽量这一轮就把活干完：正文被截断（看到「…（已截断）」）或压根没给正文、但确实需要改写的页面，把路径放进 needFull，插件会自动补发全文再让你改一轮；不要凭空改写。",
        "9. 只读一遍就能定的问题（重复页合并、标签统一、删空页）必须这次改完，不要留到下一轮。",
      ];

  const sections: string[] = [
    ...intro,
    "",
    "## 本地检查发现的问题（本轮相关）",
    issueLines,
    "",
  ];
  // 索引只在首轮给：结构判断用得上，补齐轮重写页面用不上
  if (!focus) {
    sections.push("## 当前 Wiki 索引", index.trim() || "（空）", "");
  }
  sections.push(
    `## 页面目录（根目录：${root || "Vault 根"}，共 ${pages.length} 个页面）`,
    catalog,
    "",
    `## ${focus ? "本轮页面全文" : "重点页面正文节选"}（问题页优先，共 ${excerpts.length} 页）`,
    ...excerpts,
    "",
    "## 你的任务",
    ...tasks,
    "",
    "只输出一个 JSON 对象，不要 Markdown 代码块、不要额外解释：",
    '{"summary":"整体结论与本次调整说明","pages":[{"path":"...","title":"...","content":"完整正文（不含 frontmatter tags）","tags":["..."],"action":"update"}],"delete":["..."],"needFull":["..."]}',
  );
  return sections.join("\n");
}

function stripCodeFence(raw: string): string {
  const text = raw.trim();
  const match = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1] : text;
}

function excerpt(text: string): string {
  return text.trim().slice(0, 400);
}

/** 解析全局体检 JSON；页面与删除路径都必须位于 `<root>/wiki` */
export function parseLintPlan(
  raw: string,
  root: string,
  maxTags: number,
  existing: string[],
): LintPlan {
  const text = stripCodeFence(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    const truncated = !text.trimEnd().endsWith("}");
    const hint = truncated
      ? "可能原因：输出被截断（可在「高级设置」调大 maxTokens，或先减少 Wiki 页面数量）。"
      : "可能原因：AI 返回了 JSON 之外的说明文字。";
    throw new Error(`AI 返回内容不是合法 JSON，无法应用全局调整。${hint}\n原文开头：\n${excerpt(raw)}`);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`AI 返回的 JSON 必须是对象。\n原文开头：\n${excerpt(raw)}`);
  }

  const record = data as Record<string, unknown>;
  const summary = typeof record.summary === "string" ? record.summary.trim() : "";

  const pages: LintPlanPage[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(record.pages) ? record.pages : [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const page = item as Record<string, unknown>;
    const rawPath = typeof page.path === "string" ? page.path.trim() : "";
    if (!rawPath) continue;
    const path = normalizeWikiPagePath(root, rawPath);
    if (!path) throw new Error(`页面路径不合法：${rawPath}`);
    if (seen.has(path)) throw new Error(`页面路径重复：${path}`);
    seen.add(path);
    pages.push({
      path,
      title:
        (typeof page.title === "string" ? page.title.trim() : "") || titleFromPath(path),
      content: typeof page.content === "string" ? page.content : "",
      tags: normalizeTags(page.tags, maxTags),
    });
  }

  const existingSet = new Set(existing);
  const deletePaths: string[] = [];
  const deleteRaw = Array.isArray(record.delete) ? record.delete : [];
  for (const item of deleteRaw) {
    if (typeof item !== "string" || !item.trim()) continue;
    const path = normalizeWikiPagePath(root, item.trim());
    if (!path) throw new Error(`删除路径不合法：${item}`);
    if (!existingSet.has(path)) {
      throw new Error(`只能删除已存在的 Wiki 页面：${path}`);
    }
    if (!deletePaths.includes(path)) deletePaths.push(path);
  }

  // needFull：模型明确说「要改但没给全文」的页面，下一轮补发全文。
  // 只认已存在、且本轮没改也没删的页面；路径非法就忽略（不值得为它整单失败）。
  const needFull: string[] = [];
  const needRaw = Array.isArray(record.needFull) ? record.needFull : [];
  for (const item of needRaw) {
    if (typeof item !== "string" || !item.trim()) continue;
    const path = normalizeWikiPagePath(root, item.trim());
    if (!path || !existingSet.has(path)) continue;
    if (seen.has(path) || deletePaths.includes(path)) continue;
    if (!needFull.includes(path)) needFull.push(path);
  }

  return { summary, pages, delete: deletePaths, needFull };
}
