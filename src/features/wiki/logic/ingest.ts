/**
 * Wiki ingest：解析 AI 返回的 JSON 并校验页面路径。
 *
 * AI 约定返回：
 * ```json
 * { "summary": "一句话总结", "pages": [{ "path": "wiki/主题/页面.md", "title": "页面", "content": "..." }] }
 * ```
 * 解析失败、路径越界、内容缺失都会抛出明确错误，由界面提示用户重试。
 */
import {
  normalizeWikiPagePath,
  slugifyTitle,
  titleFromPath,
} from "./paths";
import { normalizeTags } from "./tags";

export interface IngestPage {
  path: string;
  title: string;
  content: string;
  /** 模型生成的标签，已按规则规范化 */
  tags?: string[];
}

export interface IngestResult {
  summary: string;
  pages: IngestPage[];
}

/** 去掉 ```json ... ``` 包裹，兼容模型喜欢加解释文字的情况 */
export function stripCodeFence(raw: string): string {
  const text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) return text.slice(start, end + 1);
  return text;
}

/** 解析 AI 输出；结构不合法时抛错 */
export function parseIngestResponse(raw: string): IngestResult {
  const text = stripCodeFence(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("AI 返回内容不是合法 JSON，无法写入 Wiki");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("AI 返回的 JSON 必须是对象");
  }

  const record = data as Record<string, unknown>;
  const list = Array.isArray(record.pages) ? record.pages : [];
  if (list.length === 0) throw new Error("AI 未返回任何页面");

  const pages: IngestPage[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const page = item as Record<string, unknown>;
    const title = typeof page.title === "string" ? page.title.trim() : "";
    const content = typeof page.content === "string" ? page.content : "";
    const rawPath = typeof page.path === "string" && page.path.trim()
      ? page.path.trim()
      : `${slugifyTitle(title)}.md`;
    pages.push({
      path: rawPath,
      title: title || titleFromPath(rawPath),
      content,
      tags: normalizeTags(page.tags, 20),
    });
  }
  if (pages.length === 0) throw new Error("AI 返回的页面缺少有效字段");

  return {
    summary: typeof record.summary === "string" ? record.summary.trim() : "",
    pages,
  };
}

/** 把页面路径规整到 `<root>/wiki` 下；任一非法即抛错 */
export function validateIngestPages(
  root: string,
  pages: IngestPage[],
  maxTags = 5,
): IngestPage[] {
  const result: IngestPage[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    const path = normalizeWikiPagePath(root, page.path);
    if (!path) throw new Error(`页面路径不合法：${page.path}`);
    if (seen.has(path)) throw new Error(`页面路径重复：${path}`);
    seen.add(path);
    result.push({
      path,
      title: page.title.trim() || titleFromPath(path),
      content: page.content,
      tags: normalizeTags(page.tags, maxTags),
    });
  }
  return result;
}
