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

/** 设置面板改完后通知所有已挂载的面板重新读取设置 */
export const TOC_REFRESH_EVENT = "obplugin:toc-refresh";

/** 一条大纲项 */
export interface TocHeading {
  /** 标题级别 1~6 */
  level: number;
  /** 去掉 Markdown 标记后的显示文本 */
  text: string;
  /** 标题所在行号（0 基） */
  line: number;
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

/**
 * 把标题原文转成纯文本：去掉 HTML 标签、双链 / 链接、强调符号、注释与行内代码。
 * 清理后为空时回退到原文，宁可显示带标记的文字也不显示空白项。
 */
export function cleanHeadingText(raw: string): string {
  let text = String(raw ?? "");
  text = text.replace(/<br\s*\/?>/gi, " ");
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, "");
  text = text.replace(/%%[\s\S]*?%%/g, "");
  text = text.replace(/!\[\[[^\]]*\]\]/g, "");
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  text = text.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2");
  text = text.replace(/\[\[([^\]]*)\]\]/g, "$1");
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/==([\s\S]*?)==/g, "$1");
  text = text.replace(/~~([\s\S]*?)~~/g, "$1");
  text = text.replace(/(\*\*|__)([\s\S]*?)\1/g, "$2");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/_([^_]+)_/g, "$1");
  text = text.replace(/`+([^`]*)`+/g, "$1");
  text = text.replace(/\s+/g, " ").trim();
  return text || String(raw ?? "").trim();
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

/** 可折叠的项（有子标题的下标） */
export function collapsibleIndices(outline: readonly TocHeading[]): number[] {
  const result: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    if (hasChildrenAt(outline, i)) result.push(i);
  }
  return result;
}
