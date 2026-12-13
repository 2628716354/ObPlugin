/**
 * 【wiki 链接显示层】—— remark 自定义插件
 *
 * remark 不认识 Obsidian 的 `[[笔记]]` / `[[笔记|别名]]`，会原样当文本输出，
 * 导出的 PDF / DOCX / EPUB 里就会出现 `[[笔记|别名]]`。这里把它们换成阅读视图里的显示文字：
 * - `[[笔记]]`        → 笔记
 * - `[[笔记|别名]]`    → 别名
 * - `[[#小节]]`       → 小节
 * - `[[笔记#小节]]`    → 笔记 > 小节
 *
 * 只处理 text 节点，代码块与行内代码天然不受影响；`![[...]]` 是嵌入，交给图片 / 嵌入层。
 */
import type { Plugin } from "unified";
import type { Root } from "mdast";

/** `[[...]]`，内容中不允许出现 ] 或换行 */
const WIKI_LINK_RE = /\[\[([^\]\n]+)\]\]/g;

export const remarkWikiLinks: Plugin<[], Root> = () => (tree: Root) => {
  splitInTree(tree);
};

/** 递归处理所有 children，text 节点做切分，其余节点继续下钻 */
function splitInTree(parent: { children?: unknown[] }): void {
  if (!Array.isArray(parent.children)) return;

  const next: unknown[] = [];
  for (const child of parent.children as Array<{ type?: string; value?: string; children?: unknown[] }>) {
    if (child.type === "text" && typeof child.value === "string") {
      const parts = splitTextValue(child.value);
      if (parts) {
        next.push(...parts);
        continue;
      }
      next.push(child);
      continue;
    }
    splitInTree(child);
    next.push(child);
  }

  parent.children = next;
}

/** 把一段文本按 wiki 链接切成多个纯文本节点；没有普通链接时返回 null */
function splitTextValue(value: string): unknown[] | null {
  if (!value.includes("[[")) return null;

  WIKI_LINK_RE.lastIndex = 0;
  const nodes: unknown[] = [];
  let cursor = 0;
  let matched = false;
  let match: RegExpExecArray | null;

  while ((match = WIKI_LINK_RE.exec(value)) !== null) {
    // ![[...]] 是嵌入，不在这里处理（此时理论上已被 wiki 图片层替换）
    if (match.index > 0 && value[match.index - 1] === "!") continue;
    matched = true;
    if (match.index > cursor) {
      nodes.push({ type: "text", value: value.slice(cursor, match.index) });
    }
    // 生成内部链接节点：url 用 obwiki: 自定义协议携带目标笔记 / 小节，
    // 由 HTML / EPUB 后端决定能否解析成可点击链接；解析失败时退回纯文字（PDF / DOCX 即如此）
    const target = parseWikiLink(match[1]);
    nodes.push({
      type: "link",
      url: wikiLinkUrl(match[1]),
      children: [{ type: "text", value: target.display }],
    });
    cursor = match.index + match[0].length;
  }

  if (!matched) return null;
  if (cursor < value.length) nodes.push({ type: "text", value: value.slice(cursor) });
  return nodes;
}

/** `[[...]]` 内部内容 → 显示文字（表格里的 `\|` 按字面管道符处理） */
export function wikiLinkText(inner: string): string {
  return parseWikiLink(inner).display;
}

export interface WikiLinkTarget {
  /** 目标笔记（空表示当前笔记的小节链接 `[[#小节]]`） */
  note: string;
  /** 标题 / 块引用，空表示整篇笔记 */
  heading: string;
  /** 阅读视图里显示的文本 */
  display: string;
}

/** 拆解 `[[...]]` 内部内容：`笔记#小节|别名` */
export function parseWikiLink(inner: string): WikiLinkTarget {
  const raw = String(inner ?? "");
  const bar = firstUnescapedPipe(raw);
  const targetPart = (bar >= 0 ? raw.slice(0, bar) : raw).replace(/\\\|/g, "|").trim();
  const alias = (bar >= 0 ? raw.slice(bar + 1) : "").replace(/\\\|/g, "|").trim();

  const hash = targetPart.indexOf("#");
  const note = hash >= 0 ? targetPart.slice(0, hash).trim() : targetPart;
  const heading = hash >= 0 ? targetPart.slice(hash + 1).trim() : "";
  const display = alias || (note && heading ? `${note} > ${heading}` : heading || note || targetPart);
  return { note, heading, display };
}

/** 内部链接使用的自定义协议前缀（不会与真实 URL 冲突） */
const WIKI_SCHEME = "obwiki:";

/** `[[...]]` 内容 → 内部链接 url（JSON + URI 编码，中文标题安全） */
export function wikiLinkUrl(inner: string): string {
  const target = parseWikiLink(inner);
  return `${WIKI_SCHEME}${encodeURIComponent(JSON.stringify({ note: target.note, heading: target.heading }))}`;
}

/** 解析 `wikiLinkUrl()` 生成的 url；不是内部链接时返回 null */
export function parseWikiUrl(url: string): { note: string; heading: string } | null {
  if (!url.startsWith(WIKI_SCHEME)) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(url.slice(WIKI_SCHEME.length))) as {
      note?: unknown;
      heading?: unknown;
    };
    return {
      note: typeof parsed.note === "string" ? parsed.note : "",
      heading: typeof parsed.heading === "string" ? parsed.heading : "",
    };
  } catch {
    return null;
  }
}

/** 第一个未被反斜杠转义的 | 的下标 */
function firstUnescapedPipe(value: string): number {
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== "|") continue;
    let backslashes = 0;
    for (let back = index - 1; back >= 0 && value[back] === "\\"; back--) backslashes += 1;
    if (backslashes % 2 === 0) return index;
  }
  return -1;
}
