/**
 * 悬浮大纲的纯逻辑层：标题清理、大纲构建、滚动定位、折叠可见性与搜索。
 *
 * 不依赖 obsidian / DOM，可直接单测；面板只负责把这里的结果映射成 DOM。
 * 标题位置沿用 Obsidian metadataCache 的 `position.start.line`（0 基），
 * 与 `MarkdownView.currentMode.getScroll()` 的行号是同一坐标系。
 */

/** 大纲显示在窗格哪一侧 */
export const TOC_POSITIONS = ["left", "right"] as const;
export type TocPosition = (typeof TOC_POSITIONS)[number];

/** 面板宽度（rem）允许范围 */
export const TOC_MIN_WIDTH = 10;
export const TOC_MAX_WIDTH = 30;
export const TOC_DEFAULT_WIDTH = 18;

/** 面板字号（rem）允许范围 */
export const TOC_MIN_FONT = 0.6;
export const TOC_MAX_FONT = 1;
export const TOC_DEFAULT_FONT = 0.7;

/** 设置面板改完后通知所有已挂载的面板重新读取设置 */
export const TOC_REFRESH_EVENT = "obplugin:toc-refresh";

/** 标题里的一段文字；带 href 的段落是链接（双链目标或外部 URL） */
export interface TocSegment {
  /** 显示出来的纯文字 */
  text: string;
  /** 双链目标（可为 `笔记#小标题`）或外部 URL；普通文字没有该字段 */
  href?: string;
}

/** 一条大纲项 */
export interface TocHeading {
  /** 标题级别 1~6 */
  level: number;
  /** 去掉 Markdown 标记后的显示文本 */
  text: string;
  /** 标题所在行号（0 基） */
  line: number;
  /** 按链接切好的显示分段，面板据此把链接部分渲染成可点击文字 */
  segments: TocSegment[];
}

/** metadataCache 给出的标题结构（只取用到的字段，便于测试构造） */
export interface HeadingLike {
  heading: string;
  level: number;
  position?: { start?: { line?: number } };
}

function isPosition(value: unknown): value is TocPosition {
  return value === "left" || value === "right";
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

export function normalizePosition(value: unknown): TocPosition {
  return isPosition(value) ? value : "left";
}

export function normalizeWidth(value: unknown): number {
  if (isBlank(value)) return TOC_DEFAULT_WIDTH;
  const width = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(width)) return TOC_DEFAULT_WIDTH;
  return Math.min(TOC_MAX_WIDTH, Math.max(TOC_MIN_WIDTH, Math.round(width)));
}

export function normalizeMaxLevel(value: unknown): number {
  if (isBlank(value)) return 6;
  const level = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(level)) return 6;
  return Math.min(6, Math.max(1, Math.round(level)));
}

/** 字号保留一位小数，避免输入框里出现 0.7000000001 */
export function normalizeFontSize(value: unknown): number {
  if (isBlank(value)) return TOC_DEFAULT_FONT;
  const size = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(size)) return TOC_DEFAULT_FONT;
  return Math.round(Math.min(TOC_MAX_FONT, Math.max(TOC_MIN_FONT, size)) * 10) / 10;
}

/** 链接在掩码文本里的占位符；用私用区字符，正常标题不会出现 */
const LINK_MARK_OPEN = "\uE000";
const LINK_MARK_CLOSE = "\uE001";
const LINK_PATTERN = /(!?)\[\[([^\]]*)\]\]|(!?)\[([^\]]*)\]\(([^)]*)\)/g;
const LINK_MARK_PATTERN = new RegExp(`${LINK_MARK_OPEN}(\\d+)${LINK_MARK_CLOSE}`, "g");

/** 去掉标题里的行内标记（HTML / 注释 / 强调 / 高亮 / 删除线 / 行内代码） */
function stripInlineMarks(raw: string): string {
  let text = String(raw ?? "");
  text = text.replace(/<br\s*\/?>/gi, " ");
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, "");
  text = text.replace(/%%[\s\S]*?%%/g, "");
  text = text.replace(/==([\s\S]*?)==/g, "$1");
  text = text.replace(/~~([\s\S]*?)~~/g, "$1");
  text = text.replace(/(\*\*|__)([\s\S]*?)\1/g, "$2");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/_([^_]+)_/g, "$1");
  text = text.replace(/`+([^`]*)`+/g, "$1");
  return text.replace(/\s+/g, " ").trim();
}

/** 链接显示文字：别名可能还带强调标记，清完为空就回退原文 */
function linkText(raw: string): string {
  return stripInlineMarks(raw) || String(raw ?? "").trim();
}

/**
 * 把标题原文拆成「纯文字 / 链接」分段。
 *
 * 链接先换成占位符再整体清理行内标记，这样 `**[[笔记]]**` 这类嵌套写法不会把链接弄坏；
 * 嵌入笔记与图片整段丢掉；清理后什么都没剩时回退原文（宁可显示标记也不显示空白项）。
 */
export function parseHeadingSegments(raw: string): TocSegment[] {
  const source = String(raw ?? "");
  const links: TocSegment[] = [];
  let masked = "";
  let last = 0;
  LINK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LINK_PATTERN.exec(source)) !== null) {
    masked += source.slice(last, match.index);
    last = match.index + match[0].length;
    if (match[1] === "!" || match[3] === "!") continue;
    if (match[2] !== undefined) {
      const inner = match[2];
      const bar = inner.indexOf("|");
      const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
      const alias = bar >= 0 ? inner.slice(bar + 1).trim() : "";
      // `[[#小标题]]` 在 Obsidian 里显示为「小标题」，不带井号
      const text = linkText(alias || target).replace(/^#\s*/, "");
      links.push({ text: text || target, href: target });
    } else {
      const href = (match[5] ?? "").trim();
      links.push({ text: linkText(match[4] ?? "") || href, href });
    }
    masked += `${LINK_MARK_OPEN}${links.length - 1}${LINK_MARK_CLOSE}`;
  }
  masked += source.slice(last);

  const cleaned = stripInlineMarks(masked);
  const segments: TocSegment[] = [];
  LINK_MARK_PATTERN.lastIndex = 0;
  let cursor = 0;
  let mark: RegExpExecArray | null;
  while ((mark = LINK_MARK_PATTERN.exec(cleaned)) !== null) {
    const plain = cleaned.slice(cursor, mark.index);
    if (plain) segments.push({ text: plain });
    const link = links[Number(mark[1])];
    if (link) segments.push({ ...link });
    cursor = mark.index + mark[0].length;
  }
  const tail = cleaned.slice(cursor);
  if (tail) segments.push({ text: tail });

  // 相邻纯文字合并成一个节点，避免 DOM 里出现一串碎片 span
  const merged: TocSegment[] = [];
  for (const segment of segments) {
    const prev = merged[merged.length - 1];
    if (!segment.href && prev && !prev.href) prev.text += segment.text;
    else merged.push({ ...segment });
  }
  if (merged.length > 0) {
    merged[0].text = merged[0].text.replace(/^\s+/, "");
    merged[merged.length - 1].text = merged[merged.length - 1].text.replace(/\s+$/, "");
    const nonEmpty = merged.filter((segment) => segment.text.length > 0);
    if (nonEmpty.length > 0) return nonEmpty;
  }
  const fallback = source.trim();
  return fallback ? [{ text: fallback }] : [];
}

/** 标题原文 → 纯文本（链接只留显示文字）；清理后为空时回退原文 */
export function cleanHeadingText(raw: string): string {
  return parseHeadingSegments(raw)
    .map((segment) => segment.text)
    .join("");
}

/** metadataCache 的标题列表 → 大纲项；只保留 level 1~maxLevel 且行号有效的标题 */
export function buildOutline(
  headings: readonly HeadingLike[] | null | undefined,
  maxLevel: number = 6,
): TocHeading[] {
  const limit = normalizeMaxLevel(maxLevel);
  const outline: TocHeading[] = [];
  if (!Array.isArray(headings)) return outline;
  for (const heading of headings) {
    const level = Number(heading?.level);
    const line = Number(heading?.position?.start?.line);
    if (!Number.isFinite(level) || level < 1 || level > limit) continue;
    if (!Number.isFinite(line) || line < 0) continue;
    outline.push({
      level: Math.trunc(level),
      line: Math.trunc(line),
      text: cleanHeadingText(heading.heading),
      segments: parseHeadingSegments(heading.heading),
    });
  }
  return outline;
}

/**
 * 当前滚动位置对应的标题下标：最后一个起始行 ≤ 当前行的标题。
 * 还没滚动到第一个标题时返回 -1，由调用方决定是否高亮第一项。
 */
export function activeIndexAt(outline: readonly TocHeading[], line: number): number {
  if (outline.length === 0) return -1;
  if (!Number.isFinite(line) || line < outline[0].line) return -1;
  let low = 0;
  let high = outline.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (outline[mid].line <= line) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** 最近的上级标题下标（往前找第一个级别更小的），没有则 -1 */
export function parentIndexAt(outline: readonly TocHeading[], index: number): number {
  if (index <= 0 || index >= outline.length) return -1;
  const level = outline[index].level;
  for (let i = index - 1; i >= 0; i--) {
    if (outline[i].level < level) return i;
  }
  return -1;
}

/** 后面紧跟的标题级别更深，说明该项有子标题 */
export function hasChildrenAt(outline: readonly TocHeading[], index: number): boolean {
  if (index < 0 || index + 1 >= outline.length) return false;
  return outline[index + 1].level > outline[index].level;
}

/** 子标题区间 [index + 1, end)：第一个级别不大于自己的标题之前 */
export function subtreeEnd(outline: readonly TocHeading[], index: number): number {
  if (index < 0 || index >= outline.length) return index + 1;
  const level = outline[index].level;
  let end = index + 1;
  while (end < outline.length && outline[end].level > level) end++;
  return end;
}

/**
 * 每一行是否被折叠的祖先隐藏（直接返回布尔数组，面板据此设置 hidden）。
 * 用「折叠祖先级别栈」一次扫描：级别回退到不大于栈顶时说明已经离开那棵子树。
 */
export function hiddenFlags(
  outline: readonly TocHeading[],
  collapsed: ReadonlySet<number>,
): boolean[] {
  const flags: boolean[] = new Array(outline.length).fill(false);
  const openLevels: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const level = outline[i].level;
    while (openLevels.length > 0 && openLevels[openLevels.length - 1] >= level) {
      openLevels.pop();
    }
    flags[i] = openLevels.length > 0;
    if (collapsed.has(i)) openLevels.push(level);
  }
  return flags;
}

/** 从根到 index 的标题路径（含自身），由外到内；index 无效返回空数组 */
export function pathIndices(outline: readonly TocHeading[], index: number): number[] {
  if (index < 0 || index >= outline.length) return [];
  const path: number[] = [];
  let cursor = index;
  while (cursor >= 0) {
    path.unshift(cursor);
    cursor = parentIndexAt(outline, cursor);
  }
  return path;
}

/**
 * 「只展开当前标题」的折叠集合：把不在当前分支上的可折叠项全部收起。
 * 路径上的祖先保持展开，所以当前标题与它的同级标题仍可见，其它分支只剩一级。
 */
export function collapseExceptPath(
  outline: readonly TocHeading[],
  index: number,
): Set<number> {
  const keep = new Set(pathIndices(outline, index));
  const collapsed = new Set<number>();
  for (let i = 0; i < outline.length; i++) {
    if (hasChildrenAt(outline, i) && !keep.has(i)) collapsed.add(i);
  }
  return collapsed;
}

/** 搜索匹配的标题下标：忽略大小写，空格分隔的多个关键词需同时命中 */
export function searchIndices(outline: readonly TocHeading[], query: string): number[] {
  const terms = String(query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return [];
  const result: number[] = [];
  outline.forEach((heading, index) => {
    const text = heading.text.toLowerCase();
    if (terms.every((term) => text.includes(term))) result.push(index);
  });
  return result;
}

/** 搜索高亮的一段文字；hit 为 true 表示命中关键词 */
export interface HighlightSegment {
  text: string;
  hit: boolean;
}

/**
 * 按关键词把标题切成「普通 / 命中」分段，供面板把命中的字染上底色。
 * 多个关键词各自的命中区间会合并，重叠时不会把同一段文字拆两次。
 */
export function splitHighlight(text: string, query: string): HighlightSegment[] {
  const source = String(text ?? "");
  if (!source) return [];
  const terms = String(query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return [{ text: source, hit: false }];

  const lower = source.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    let from = 0;
    while (from <= lower.length - term.length) {
      const at = lower.indexOf(term, from);
      if (at < 0) break;
      ranges.push([at, at + term.length]);
      from = at + Math.max(1, term.length);
    }
  }
  if (ranges.length === 0) return [{ text: source, hit: false }];

  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }

  const result: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) result.push({ text: source.slice(cursor, start), hit: false });
    result.push({ text: source.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < source.length) result.push({ text: source.slice(cursor), hit: false });
  return result;
}

/** 可折叠的项（有子标题的下标） */
export function collapsibleIndices(outline: readonly TocHeading[]): number[] {
  const result: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    if (hasChildrenAt(outline, i)) result.push(i);
  }
  return result;
}
