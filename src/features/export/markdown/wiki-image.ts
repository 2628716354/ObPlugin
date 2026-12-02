/**
 * 【wiki 图片匹配层】—— remark 自定义插件
 *
 * 把 Obsidian 的 Wiki 图片语法 ![[图片名.png]] / ![[图片名.png|300]] / ![[图片名.png|300x200]]
 * / ![[图片名.png|说明文字]] 从普通文本节点中拆出来，替换为自定义节点 { type: "wikiImage" }，
 * 交给 docx 构造层处理。
 *
 * remark 解析后，![[...]] 只是一段 text，因此必须在 text 节点上做二次切分。
 */
import type { Plugin } from "unified";
import type { Root } from "mdast";

/** 自定义节点：wiki 图片 */
export interface WikiImageNode {
  type: "wikiImage";
  /** 图片在 Vault 内的链接路径（不含 # 锚点） */
  linkpath: string;
  /** |300 或 |300x200 中的宽度（px） */
  width?: number;
  /** |300x200 中的高度（px） */
  height?: number;
  /** 别名或替代文本，用于图片 alt */
  alt: string;
}

/** 匹配 ![[ ... ]]，内容中不允许出现 ] 或换行 */
const WIKI_IMAGE_RE = /!\[\[([^\]\n]+)\]\]/g;

/**
 * 插件本体：遍历整棵树，把含 wiki 图片的 text 节点就地切开。
 */
export const remarkWikiImages: Plugin<[], Root> = () => (tree: Root) => {
  splitInTree(tree);
};

/** 递归处理所有 children，text 节点做切分，其余节点继续下钻 */
function splitInTree(parent: { children?: unknown[] }): void {
  if (!Array.isArray(parent.children)) return;

  const next: unknown[] = [];
  for (const child of parent.children as Array<{ type?: string; value?: string; children?: unknown[] }>) {
    // 代码块/行内代码里的 ![[...]] 属于字面内容，不做转换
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

/** 把一段文本按 wiki 图片语法切成 [text | wikiImage] 序列；没有匹配时返回 null */
function splitTextValue(value: string): unknown[] | null {
  WIKI_IMAGE_RE.lastIndex = 0;
  if (!WIKI_IMAGE_RE.test(value)) return null;

  WIKI_IMAGE_RE.lastIndex = 0;
  const nodes: unknown[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = WIKI_IMAGE_RE.exec(value)) !== null) {
    if (match.index > cursor) {
      nodes.push({ type: "text", value: value.slice(cursor, match.index) });
    }
    nodes.push(parseWikiImage(match[1]));
    cursor = match.index + match[0].length;
  }

  if (cursor < value.length) {
    nodes.push({ type: "text", value: value.slice(cursor) });
  }
  return nodes;
}

/**
 * 解析 ![[...]] 内部内容：
 * - a.png            → 路径
 * - a.png|300        → 宽度
 * - a.png|300x200    → 宽高
 * - a.png|说明文字    → 别名（仅在不是尺寸格式时生效）
 */
function parseWikiImage(inner: string): WikiImageNode {
  const segments = inner.split("|").map((s) => s.trim());
  const linkpath = segments[0].split("#")[0].trim();

  let width: number | undefined;
  let height: number | undefined;
  let alt = "";

  for (const segment of segments.slice(1)) {
    const size = /^(\d+)(?:x(\d+))?$/i.exec(segment);
    if (size) {
      width = Number(size[1]);
      if (size[2]) height = Number(size[2]);
    } else if (segment) {
      alt = segment;
    }
  }

  return { type: "wikiImage", linkpath, width, height, alt: alt || linkpath };
}
