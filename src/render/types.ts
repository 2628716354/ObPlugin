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
