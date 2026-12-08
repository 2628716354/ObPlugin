/**
 * Wiki 标签：规范化、frontmatter 读写、索引与统计。
 * 纯函数，不依赖 obsidian；Vault 读写由 WikiService 负责。
 *
 * 标签写在页面 YAML frontmatter 的 `tags` 字段，统一规则：
 * 小写、不带 `#`、空格转 `-`、允许 `主题/子主题`，每页建议 2~5 个。
 */
import { normalizeVaultPath, titleFromPath } from "./paths";

export interface TaggedPage {
  path: string;
  title?: string;
  tags?: string[];
}

export interface FrontmatterSplit {
  /** frontmatter 内部文本；没有 frontmatter 时为 null */
  frontmatter: string | null;
  /** 去掉 frontmatter 后的正文 */
  body: string;
}

export interface InvalidTag {
  /** 原始写法 */
  raw: string;
  /** 不合规原因 */
  reason: string;
}

export interface ParsedFrontmatterTags {
  /** 规范化后的标签（已去重、保序） */
  tags: string[];
  invalid: InvalidTag[];
  /** 规范化后重复出现的标签 */
  duplicates: string[];
  body: string;
  hasFrontmatter: boolean;
}

export interface TagGroup {
  tag: string;
  pages: TaggedPage[];
}

export interface CollectedTags {
  groups: TagGroup[];
  /** 没有任何标签的页面 */
  untagged: TaggedPage[];
}

/** frontmatter 块：开头 `---`，到下一行 `---` 结束（允许空块） */
const FRONTMATTER_PATTERN = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/;
const TAG_ITEM_PATTERN = /^\s*-\s+(.*)$/;
const LEGAL_TAG_PATTERN = /^[\p{L}\p{N}_\-/]+$/u;
const MAX_TAG_LENGTH = 64;

/** 单个标签规范化；非法或为空时返回空串 */
export function normalizeTag(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // 拒绝 `..` / `.` 路径段，避免标签索引里出现越界写法
  if (/(^|\/)\.{1,2}(\/|$)/.test(trimmed.replace(/^#+/, ""))) return "";

  const tag = trimmed
    .normalize("NFKC")
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_\-/]+/gu, "")
    .replace(/-{2,}/g, "-")
    .replace(/\/{2,}/g, "/");

  const segments = tag
    .split("/")
    .map((segment) => segment.replace(/^-+|-+$/g, ""))
    .filter((segment) => segment && segment !== "." && segment !== "..");
  const result = segments.join("/").slice(0, MAX_TAG_LENGTH).replace(/[-/]+$/, "");
  return result;
}

/** 批量规范化：去空、去重、限制数量；max <= 0 返回空数组 */
export function normalizeTags(raw: unknown, max = 5): string[] {
  if (max <= 0) return [];

  let items: unknown[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string") {
    items = raw.split(/[,，、\s]+/);
  }

  const result: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const tag = normalizeTag(item);
    if (!tag || result.includes(tag)) continue;
    result.push(tag);
    if (result.length >= max) break;
  }
  return result;
}

/** 拆分 frontmatter 与正文 */
export function splitFrontmatter(content: string): FrontmatterSplit {
  const match = content.match(FRONTMATTER_PATTERN);
  if (!match) return { frontmatter: null, body: content };
  return { frontmatter: match[1], body: content.slice(match[0].length) };
}

/** frontmatter 属性里的 wiki 链接：会被 Obsidian 解析成关系图谱节点 */
export interface FrontmatterLink {
  key: string;
  /** 去掉别名与锚点后的目标名 */
  target: string;
  raw: string;
}

const FRONTMATTER_LINK_PATTERN = /!?\[\[([^\]]+)\]\]/g;

/**
 * 收集 frontmatter 属性值中的 `[[wiki 链接]]`。
 * 这类链接（常见是 author）会在关系图谱里生成一个虚接作者的孤立节点。
 */
export function findFrontmatterLinks(content: string): FrontmatterLink[] {
  const { frontmatter } = splitFrontmatter(content);
  if (frontmatter === null) return [];

  const result: FrontmatterLink[] = [];
  let currentKey = "";
  const scan = (value: string): void => {
    FRONTMATTER_LINK_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FRONTMATTER_LINK_PATTERN.exec(value)) !== null) {
      const target = match[1].split("|")[0].split("#")[0].trim();
      if (target) result.push({ key: currentKey, target, raw: match[0] });
    }
  };

  for (const line of frontmatter.split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (pair) {
      currentKey = pair[1];
      scan(pair[2]);
      continue;
    }
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && currentKey) scan(item[1]);
  }
  return result;
}

/** 删除 frontmatter 中指定的属性（含其 YAML 块列表），保留其它键与正文 */
export function removeFrontmatterKeys(content: string, keys: string[]): string {
  if (keys.length === 0) return content;
  const { frontmatter, body } = splitFrontmatter(content);
  if (frontmatter === null) return content;

  const targets = new Set(keys.map((key) => key.toLowerCase()));
  const kept: string[] = [];
  let skipping = false;
  for (const line of frontmatter.split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z_][\w-]*)\s*:/);
    if (pair) {
      skipping = targets.has(pair[1].toLowerCase());
      if (!skipping) kept.push(line);
      continue;
    }
    if (skipping && /^\s+-\s+/.test(line)) continue;
    skipping = false;
    kept.push(line);
  }
  while (kept.length > 0 && !kept[kept.length - 1].trim()) kept.pop();
  if (kept.length === 0) return body;
  return `---\n${kept.join("\n")}\n---\n${body}`;
}

/** 会污染关系图谱的属性名：Web Clipper 常把作者写成 `[[作者名]]` */
export const AUTHOR_FRONTMATTER_KEYS = ["author", "authors", "creator"] as const;

/**
 * 去掉 frontmatter 中 author 等属性里的 `[[wiki 链接]]`（整个属性删除）。
 * 只处理确实含链接的属性：纯文本作者名原样保留，避免误删来源信息。
 */
export function stripAuthorLinks(
  content: string,
  keys: readonly string[] = AUTHOR_FRONTMATTER_KEYS,
): string {
  if (!content.includes("[[")) return content;
  const targets = new Set(keys.map((key) => key.toLowerCase()));
  const hits = new Set(
    findFrontmatterLinks(content)
      .filter((link) => targets.has(link.key.toLowerCase()))
      .map((link) => link.key),
  );
  if (hits.size === 0) return content;
  return removeFrontmatterKeys(content, [...hits]);
}

/** 不合规原因；合规返回 null */
function invalidTagReason(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "空标签";
  const value = trimmed.replace(/^#+/, "");
  if (!value) return "空标签";
  if (/\s/.test(value)) return "含空格";
  if (!LEGAL_TAG_PATTERN.test(value)) return "含非法字符";
  if (value.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    return "路径段非法";
  }
  if (value.length > MAX_TAG_LENGTH) return "标签过长";
  return null;
}

function splitTagValue(value: string): string[] {
  const text = value.trim();
  if (!text) return [];
  const inner = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  return inner
    .split(/[,，、]/)
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

/** 解析 frontmatter 中的 tags，返回规范化结果、问题与正文 */
export function parseFrontmatterTags(content: string): ParsedFrontmatterTags {
  const { frontmatter, body } = splitFrontmatter(content);
  if (frontmatter === null) {
    return { tags: [], invalid: [], duplicates: [], body: content, hasFrontmatter: false };
  }

  const lines = frontmatter.split(/\r?\n/);
  const rawItems: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^tags\s*:\s*(.*)$/);
    if (!match) continue;
    const value = match[1].trim();
    if (value) {
      rawItems.push(...splitTagValue(value));
    } else {
      // YAML 块列表：后续以 "- " 开头的行都属于 tags
      let cursor = index + 1;
      while (cursor < lines.length) {
        const item = lines[cursor].match(TAG_ITEM_PATTERN);
        if (!item) break;
        rawItems.push(item[1].trim());
        cursor += 1;
      }
      index = cursor - 1;
    }
  }

  const tags: string[] = [];
  const invalid: InvalidTag[] = [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();

  for (const raw of rawItems) {
    const reason = invalidTagReason(raw);
    if (reason) {
      invalid.push({ raw, reason });
      continue;
    }
    const tag = normalizeTag(raw);
    if (!tag) {
      invalid.push({ raw, reason: "无法规范化" });
      continue;
    }
    if (seen.has(tag)) {
      duplicates.add(tag);
      continue;
    }
    seen.add(tag);
    tags.push(tag);
  }

  return {
    tags,
    invalid,
    duplicates: [...duplicates],
    body,
    hasFrontmatter: true,
  };
}

/**
 * 写入标签，保留 frontmatter 中的其他键。
 * tags 为空时删除 tags 键；frontmatter 因此变空则整块移除。
 */
export function setTags(content: string, rawTags: string[]): string {
  const tags = normalizeTags(rawTags, Number.MAX_SAFE_INTEGER);
  const { frontmatter, body } = splitFrontmatter(content);

  if (frontmatter === null) {
    if (tags.length === 0) return content;
    return `---\ntags: [${tags.join(", ")}]\n---\n${body}`;
  }

  const lines = frontmatter.split(/\r?\n/);
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (/^tags\s*:/.test(lines[index])) {
      while (index + 1 < lines.length && TAG_ITEM_PATTERN.test(lines[index + 1])) {
        index += 1;
      }
      continue;
    }
    kept.push(lines[index]);
  }
  while (kept.length > 0 && !kept[kept.length - 1].trim()) kept.pop();

  if (tags.length > 0) kept.push(`tags: [${tags.join(", ")}]`);
  if (kept.length === 0) return body;
  return `---\n${kept.join("\n")}\n---\n${body}`;
}

/** 重命名标签；新旧相同或页面没有该标签时原样返回 */
export function renameTag(content: string, from: string, to: string): string {
  const source = normalizeTag(from);
  const target = normalizeTag(to);
  if (!source || !target) return content;

  const { tags } = parseFrontmatterTags(content);
  if (!tags.includes(source)) return content;
  return setTags(
    content,
    tags.map((tag) => (tag === source ? target : tag)),
  );
}

/** 删除标签；页面没有该标签时原样返回 */
export function removeTag(content: string, tag: string): string {
  const target = normalizeTag(tag);
  if (!target) return content;

  const { tags } = parseFrontmatterTags(content);
  if (!tags.includes(target)) return content;
  return setTags(
    content,
    tags.filter((item) => item !== target),
  );
}

/** 按标签分组并排序；没有标签的页面单独返回 */
export function collectTags(pages: TaggedPage[]): CollectedTags {
  const groups = new Map<string, TaggedPage[]>();
  const untagged: TaggedPage[] = [];

  for (const page of pages) {
    const tags = normalizeTags(page.tags ?? [], Number.MAX_SAFE_INTEGER);
    if (tags.length === 0) {
      untagged.push(page);
      continue;
    }
    for (const tag of tags) {
      const list = groups.get(tag) ?? [];
      list.push(page);
      groups.set(tag, list);
    }
  }

  const sortPages = (a: TaggedPage, b: TaggedPage): number =>
    (a.title?.trim() || titleFromPath(a.path)).localeCompare(
      b.title?.trim() || titleFromPath(b.path),
      "zh-CN",
    );

  return {
    groups: [...groups.entries()]
      .map(([tag, list]) => ({ tag, pages: list.slice().sort(sortPages) }))
      .sort((a, b) => a.tag.localeCompare(b.tag, "zh-CN")),
    untagged: untagged.sort(sortPages),
  };
}

function pageLink(page: TaggedPage): string {
  const title = page.title?.trim() || titleFromPath(page.path);
  const link = normalizeVaultPath(page.path).replace(/\.md$/i, "");
  return `- [[${link}|${title}]]`;
}

/** 生成 `<wikiRoot>/tags.md` 的标签索引 */
export function renderTagIndex(pages: TaggedPage[], updatedAt: number): string {
  const lines: string[] = [
    "# Wiki 标签索引",
    "",
    `> 自动生成，请勿手工编辑。最近更新：${formatTime(updatedAt)}。`,
    "",
  ];

  if (pages.length === 0) {
    lines.push("（暂无页面）", "");
    return lines.join("\n");
  }

  const { groups, untagged } = collectTags(pages);
  if (groups.length === 0) {
    lines.push("（暂无标签）", "");
  }

  for (const group of groups) {
    lines.push(`## ${group.tag}（${group.pages.length}）`, "");
    for (const page of group.pages) lines.push(pageLink(page));
    lines.push("");
  }

  if (untagged.length > 0) {
    lines.push(`## 未打标签（${untagged.length}）`, "");
    for (const page of untagged) lines.push(pageLink(page));
    lines.push("");
  }

  return lines.join("\n");
}

/** 收集所有已用标签（去重、排序），供 ingest 提示词复用 */
export function listAllTags(pages: TaggedPage[]): string[] {
  return collectTags(pages).groups.map((group) => group.tag);
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number): string => value.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
