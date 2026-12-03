/**
 * Wiki 检索：按查询词给页面打分，在字符预算内拼出上下文。
 * 纯函数；预算单位是字符（与 contextTokenBudget 的估算保持简单一致）。
 */
import { normalizeVaultPath, titleFromPath } from "./paths";
import { normalizeTags } from "./tags";

export interface QueryDoc {
  path: string;
  title?: string;
  content: string;
  /** 页面标签，命中时加权 */
  tags?: string[];
}

export interface QuerySelection {
  docs: QueryDoc[];
  text: string;
  /** 是否因预算截断（有页面未收录或内容被裁剪） */
  truncated: boolean;
}

const MIN_DOC_CHARS = 600;

/** 拆词：非字母数字分隔；CJK 长词额外补充二元组，提升中文命中率 */
export function queryTerms(query: string): string[] {
  const terms = new Set<string>();
  const normalized = query.toLowerCase().trim();
  if (!normalized) return [];

  for (const token of normalized.split(/[^\p{L}\p{N}]+/u)) {
    if (!token) continue;
    terms.add(token);
    if (token.length > 2 && /[\u3400-\u9fff]/.test(token)) {
      for (let index = 0; index < token.length - 1; index += 1) {
        terms.add(token.slice(index, index + 2));
      }
    }
  }
  return [...terms];
}

function scoreDoc(doc: QueryDoc, terms: string[]): number {
  const haystack = `${doc.title ?? ""}\n${doc.content}`.toLowerCase();
  const tagHaystack = normalizeTags(doc.tags ?? [], Number.MAX_SAFE_INTEGER).join(" ");
  let score = 0;
  for (const term of terms) {
    let index = haystack.indexOf(term);
    while (index !== -1) {
      score += term.length;
      index = haystack.indexOf(term, index + term.length);
    }
    // 标签是人工/AI 归纳的高密度关键词，命中权重更高
    index = tagHaystack.indexOf(term);
    while (index !== -1) {
      score += term.length * 3;
      index = tagHaystack.indexOf(term, index + term.length);
    }
  }
  return score;
}

export function selectQueryContext(
  docs: QueryDoc[],
  query: string,
  budgetChars: number,
): QuerySelection {
  const terms = queryTerms(query);
  const scored = docs
    .map((doc) => ({ doc, score: scoreDoc(doc, terms) }))
    .sort((a, b) => b.score - a.score || a.doc.path.localeCompare(b.doc.path, "zh-CN"));

  let candidates = scored.filter((item) => item.score > 0);
  if (candidates.length === 0) {
    // 没有命中时至少带上索引（若存在），再补一个页面，保证模型有上下文
    const index = docs.find((doc) => normalizeVaultPath(doc.path).toLowerCase().endsWith("index.md"));
    candidates = (index ? [{ doc: index, score: 0 }] : []).concat(
      scored.slice(0, index ? 1 : 2),
    );
  }

  const selected: QueryDoc[] = [];
  const blocks: string[] = [];
  let used = 0;
  let truncated = false;

  for (const { doc } of candidates) {
    if (used >= budgetChars) {
      truncated = true;
      break;
    }
    const remaining = budgetChars - used;
    const title = doc.title?.trim() || titleFromPath(doc.path);
    const header = `## [[${normalizeVaultPath(doc.path).replace(/\.md$/i, "")}|${title}]]`;
    const tags = normalizeTags(doc.tags ?? [], Number.MAX_SAFE_INTEGER);
    const tagLine = tags.length > 0 ? `\n标签：${tags.map((tag) => `#${tag}`).join(" ")}` : "";
    const allowance = Math.max(MIN_DOC_CHARS, remaining - header.length - tagLine.length - 8);
    const clipped = doc.content.length > allowance;
    const body = clipped
      ? `${doc.content.slice(0, allowance)}\n\n…（内容已截断）`
      : doc.content;
    const block = `${header}${tagLine}\n\n${body}`;
    blocks.push(block);
    selected.push(doc);
    used += block.length;
    if (clipped) truncated = true;
  }

  return { docs: selected, text: blocks.join("\n\n---\n\n"), truncated };
}
