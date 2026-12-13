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
    nodes.push({ type: "text", value: wikiLinkText(match[1]) });
    cursor = match.index + match[0].length;
  }

  if (!matched) return null;
  if (cursor < value.length) nodes.push({ type: "text", value: value.slice(cursor) });
  return nodes;
}

/** `[[...]]` 内部内容 → 显示文字（表格里的 `\|` 按字面管道符处理） */
export function wikiLinkText(inner: string): string {
  const raw = String(inner ?? "");
  const bar = firstUnescapedPipe(raw);
  const targetPart = (bar >= 0 ? raw.slice(0, bar) : raw).replace(/\\\|/g, "|").trim();
  const alias = (bar >= 0 ? raw.slice(bar + 1) : "").replace(/\\\|/g, "|").trim();
  if (alias) return alias;

  const hash = targetPart.indexOf("#");
  if (hash < 0) return targetPart;
  const note = targetPart.slice(0, hash).trim();
  const heading = targetPart.slice(hash + 1).trim();
  if (note && heading) return `${note} > ${heading}`;
  return heading || note || targetPart;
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
