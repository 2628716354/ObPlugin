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
}

const MAX_PAGE_CHARS = 1000;
/** 正文节选总预算：只给重点页正文，目录始终完整，避免大体量 Wiki 把提示词撑到十几万字 */
const MAX_TOTAL_CHARS = 45_000;

/** 构造全局体检提示词：全量目录 + 问题页优先的正文节选 */
export function buildLintPrompt(input: {
  root: string;
  pages: LintPageDigest[];
  issues: LintIssue[];
  index: string;
  maxTags: number;
}): string {
  const { root, pages, issues, index, maxTags } = input;
  const issueLines =
    issues.length > 0
      ? issues.map((issue) => `- [${issue.kind}] ${issue.path}：${issue.detail}`).join("\n")
      : "- 无";

  const issueCount = new Map<string, number>();
  for (const issue of issues) {
    issueCount.set(issue.path, (issueCount.get(issue.path) ?? 0) + 1);
  }
  const ordered = [...pages].sort((a, b) => {
    const diff = (issueCount.get(b.path) ?? 0) - (issueCount.get(a.path) ?? 0);
    return diff !== 0 ? diff : a.path.localeCompare(b.path, "zh-CN");
  });

  const catalog = ordered
    .map((page) => `- ${page.path}｜${page.title}｜${page.tags.join(", ") || "无标签"}`)
    .join("\n");

  let budget = MAX_TOTAL_CHARS;
  const excerpts: string[] = [];
  for (const page of ordered) {
    if (budget <= 0) break;
    const body = page.body.trim();
    const limit = Math.min(MAX_PAGE_CHARS, budget);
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

  return [
    "你是 Wiki 的维护者。请从整体结构出发做一次全局体检，而不是逐篇改写。",
    "",
    "## 本地检查发现的问题",
    issueLines,
    "",
    "## 当前 Wiki 索引",
    index.trim() || "（空）",
    "",
    `## 页面目录（根目录：${root || "Vault 根"}，共 ${pages.length} 个页面）`,
    catalog,
    "",
    `## 重点页面正文节选（问题页优先，共 ${excerpts.length} 页）`,
    ...excerpts,
    "",
    "## 你的任务",
    "1. 先判断整体结构：主题分组是否混乱、是否存在重复/近重复页面、标签体系是否一致、断链/空页/缺标题等。",
    "2. 需要调整时，直接产出调整后的完整页面内容（不要只给建议）。可以合并重复页面：内容并入保留页，源页列入 delete。",
    "3. 可以删除空页面、无价值重复页、确认无用的断链页；删除前必须确认其内容已被保留页覆盖或确实无内容。",
    "4. 保留所有有价值的信息，宁可不改也不要丢内容；不要为了整齐而大改没有问题的页面。",
    `5. 页面路径必须位于 \`${root || ""}/wiki\` 下、以 .md 结尾，不得包含 \`..\`；标签最多 ${maxTags} 个。`,
    "6. pages 里只放你实际改动的页面，action 固定为 update；delete 放要删除的页面路径。",
    "7. frontmatter 的 author 等属性禁止写 `[[wiki 链接]]`（会在 Obsidian 关系图谱生成孤立作者节点），请直接删除这类属性，作者信息由 source 保留。",
    "8. 只有重点页面提供了正文节选；不要凭空改写未提供正文的页面，确有需要时在 summary 里说明，留待下一轮。",
    "",
    "只输出一个 JSON 对象，不要 Markdown 代码块、不要额外解释：",
    '{"summary":"整体结论与本次调整说明","pages":[{"path":"...","title":"...","content":"完整正文（不含 frontmatter tags）","tags":["..."],"action":"update"}],"delete":["..."]}',
  ].join("\n");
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

  return { summary, pages, delete: deletePaths };
}
