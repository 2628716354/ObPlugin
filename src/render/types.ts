/**
 * 共享 mdast 节点形状与通用小工具。
 * 用「字段明确、属性可选」的结构代替原先两个后端各写一份的 `type MdNode = any`：
 * 既能覆盖标准节点与自定义 wikiImage，又强制访问属性时处理 undefined。
 */
import type { Root } from "mdast";

export interface MdNode {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number;
  url?: string;
  linkpath?: string;
  width?: number;
  height?: number;
  alt?: string;
  /** GFM 任务列表项的勾选状态（remark-gfm 产出）；null/undefined = 普通列表项 */
  checked?: boolean | null;
  /** 脚注引用/定义、引用式链接/图片的标识 */
  identifier?: string;
  /** 引用式节点的可读标签 */
  label?: string;
  children?: MdNode[];
}

export interface InlineFormat {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  underline?: boolean;
  /** Obsidian 的 ==高亮== 语法；DOCX 用黄色底纹，PDF 用 <mark> */
  highlight?: boolean;
}

/** 图片节点的统一描述（未解析二进制） */
export interface ImageRef {
  linkpath: string;
  displayName: string;
  /** wiki 语法 |300 / |300x200 的显式尺寸 */
  width?: number;
  height?: number;
}

export function rootChildren(root: Root): MdNode[] {
  return root.children as unknown as MdNode[];
}

export function isImageNode(node: MdNode | undefined): boolean {
  return node?.type === "image" || node?.type === "wikiImage";
}

/** 从链接里取文件名，用于缺失提示与 alt */
export function shortName(path: string): string {
  const clean = path.split("#")[0].split("?")[0];
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return index >= 0 ? clean.slice(index + 1) : clean;
}

function positive(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function imageRefOf(node: MdNode): ImageRef {
  const isWiki = node.type === "wikiImage";
  const linkpath = isWiki ? String(node.linkpath ?? "") : String(node.url ?? "");
  return {
    linkpath,
    displayName: shortName(linkpath) || "(空图片路径)",
    width: isWiki ? positive(node.width) : undefined,
    height: isWiki ? positive(node.height) : undefined,
  };
}

export function missingImageLabel(displayName: string): string {
  return `【图片缺失：${displayName}】`;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 把块级/行内 HTML 转成可见纯文本。
 * 笔记里写 `<div>`、`<details>`、`<br>` 很常见，直接跳过会让整块内容凭空消失，
 * 所以这里保留文字、丢弃标签（`script`/`style` 的内容不是可见文本，一并去掉）。
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|details|summary|blockquote|pre)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    // &amp; 必须最后处理，否则 &amp;lt; 会被解成 <
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 去掉 Obsidian 的 %%注释%%（在 Obsidian 里不可见，导出也不该出现） */
export function stripObsidianComments(text: string): string {
  return text.includes("%%") ? text.replace(/%%[\s\S]*?%%/g, "") : text;
}

export interface TextPiece {
  text: string;
  highlight: boolean;
}

/**
 * 按 ==高亮== 切分文本节点。
 * 只处理同一个 text 节点内的标记；跨行内节点（如 ==**粗**==）不识别，按原文保留，
 * 宁可少一处高亮也不要把文字吞掉。
 */
export function splitHighlight(text: string): TextPiece[] {
  if (!text.includes("==")) return [{ text, highlight: false }];

  const pattern = /==([^=\n]+?)==/g;
  const pieces: TextPiece[] = [];
  let last = 0;

  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) pieces.push({ text: text.slice(last, match.index), highlight: false });
    pieces.push({ text: match[1], highlight: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last), highlight: false });

  return pieces;
}
