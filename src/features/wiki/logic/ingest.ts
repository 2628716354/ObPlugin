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

export type IngestAction = "create" | "update" | "append";

export interface IngestPage {
  path: string;
  title: string;
  content: string;
  /** 模型生成的标签，已按规则规范化 */
  tags?: string[];
  /** 写入意图：新页面 / 覆盖已有页面 / 追加到已有页面；缺省按 create 处理 */
  action?: IngestAction;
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

/** 把 AI 原始输出压成可读片段，便于用户定位失败原因 */
function excerpt(raw: string, limit = 600): string {
  const text = raw.trim();
  if (!text) return "（空）";
  return text.length > limit ? `${text.slice(0, limit)}\n…（共 ${text.length} 字，已截断）` : text;
}

/**
 * 长笔记分段：优先按 1~6 级标题切分，再按字符预算合并；单节仍超预算时按空行段落硬切。
 * 目的是让每次请求只产出少量页面，避免 JSON 被输出 token 上限截断。
 */
export function splitIngestContent(content: string, maxChars = 5000): string[] {
  const text = content.trim();
  if (!text) return [""];
  if (maxChars <= 0 || text.length <= maxChars) return [text];

  const lines = text.split(/\r?\n/);
  const sections: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line) && current.length > 0) {
      sections.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) sections.push(current.join("\n"));

  const chunks: string[] = [];
  let buffer = "";
  const flush = (): void => {
    if (buffer.trim()) chunks.push(buffer.trim());
    buffer = "";
  };

  for (const section of sections) {
    if (section.length > maxChars) {
      flush();
      chunks.push(...splitLongSection(section, maxChars));
      continue;
    }
    if (buffer && buffer.length + 2 + section.length > maxChars) flush();
    buffer = buffer ? `${buffer}\n\n${section}` : section;
  }
  flush();

  return chunks.length > 0 ? chunks : [text];
}

/** 单个小标题下的内容仍超预算时，按空行分块、再按字符硬切 */
function splitLongSection(section: string, maxChars: number): string[] {
  const blocks = section.split(/\n{2,}/);
  const out: string[] = [];
  let buffer = "";

  for (const block of blocks) {
    if (block.length > maxChars) {
      if (buffer.trim()) out.push(buffer.trim());
      buffer = "";
      for (let i = 0; i < block.length; i += maxChars) {
        out.push(block.slice(i, i + maxChars));
      }
      continue;
    }
    if (buffer && buffer.length + 2 + block.length > maxChars) {
      out.push(buffer);
      buffer = "";
    }
    buffer = buffer ? `${buffer}\n\n${block}` : block;
  }
  if (buffer.trim()) out.push(buffer);
  return out;
}

/**
 * 合并多段解析出的页面：同一路径拼接正文（去掉重复的一级标题），标签取并集。
 */
export function mergeIngestPages(pages: IngestPage[]): IngestPage[] {
  const byPath = new Map<string, IngestPage>();

  for (const page of pages) {
    const existing = byPath.get(page.path);
    if (!existing) {
      byPath.set(page.path, { ...page, tags: [...(page.tags ?? [])] });
      continue;
    }
    const body = stripLeadingHeading(page.content).trim();
    const head = existing.content.trim();
    existing.content = head && body ? `${head}\n\n${body}` : head || body;
    existing.tags = Array.from(new Set([...(existing.tags ?? []), ...(page.tags ?? [])]));
    // 多段命中同一页面时，只要有覆盖/追加意图，按更强的 update 处理
    if (page.action === "update") existing.action = "update";
    else if (page.action === "append" && existing.action !== "update") existing.action = "append";
  }

  return [...byPath.values()];
}

function stripLeadingHeading(content: string): string {
  return content.replace(/^\s*#\s+.*(?:\r?\n)+/, "");
}

/** 只接受三种写入意图；缺省或非法值返回空对象（不写 action 字段，按 create 处理） */
function normalizeAction(value: unknown): { action?: IngestAction } {
  if (value === "create" || value === "update" || value === "append") return { action: value };
  return {};
}

/** 解析 AI 输出；结构不合法时抛错，并在消息里附带原文片段与可能原因 */
export function parseIngestResponse(raw: string): IngestResult {
  const text = stripCodeFence(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // 末尾不是 } 通常意味着输出被 token 上限截断，单独提示，避免用户反复重试
    const truncated = !text.trimEnd().endsWith("}");
    const hint = truncated
      ? "\n可能原因：输出被截断（可在「高级设置」调大 maxTokens，或把素材拆小后再试）。"
      : "\n可能原因：AI 返回了 JSON 之外的说明文字，或用了不支持的格式。";
    throw new Error(
      `AI 返回内容不是合法 JSON，无法写入 Wiki。${hint}\n原文开头：\n${excerpt(raw)}`,
    );
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`AI 返回的 JSON 必须是对象。\n原文开头：\n${excerpt(raw)}`);
  }

  const record = data as Record<string, unknown>;
  const list = Array.isArray(record.pages) ? record.pages : [];
  if (list.length === 0) {
    throw new Error(`AI 未返回任何页面。\n原文开头：\n${excerpt(raw)}`);
  }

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
      ...normalizeAction(page.action),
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
      ...(page.action ? { action: page.action } : {}),
    });
  }
  return result;
}
