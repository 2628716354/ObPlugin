/**
 * 共享 mdast 遍历层。
 * DOCX 与 PDF 两个后端只实现 Renderer 接口：块/行内节点分派、行内格式累积、
 * 列表层级、表格表头、图片解析与缺失上报都统一在这里，新增语法只改一处。
 */
import type { Root } from "mdast";
import type { ImageMeta } from "../images/meta";
import type { ImageResolver } from "../images/resolve";
import { resolveInlineImage, type ResolvedInlineImage } from "./image";
import {
  isImageNode,
  missingImageLabel,
  rootChildren,
  type InlineFormat,
  type MdNode,
} from "./types";

export interface MissingImageReport {
  linkpath: string;
  reason: string;
}

export interface WalkContext {
  resolver: ImageResolver;
  /**
   * 后端能力过滤：返回 false 时按「缺失」处理并上报。
   * DOCX 用它排除 docx 无法嵌入的 WebP/SVG；PDF 不传即接受全部格式。
   */
  accept?: (meta: ImageMeta) => boolean;
  /** 图片缺失/格式不可用时上报（DOCX 用于导出后提示，PDF 可不传） */
  onMissing?: (report: MissingImageReport) => void;
}

/* ============================ 行内 ============================ */

export interface InlineEmitter<TInline> {
  text(value: string, format: InlineFormat): TInline;
  inlineCode(value: string, format: InlineFormat): TInline;
  lineBreak(): TInline;
  image(image: ResolvedInlineImage): TInline;
  missing(label: string): TInline;
}

export async function walkInline<TInline>(
  nodes: MdNode[],
  ctx: WalkContext,
  emitter: InlineEmitter<TInline>,
  format: InlineFormat = {},
): Promise<TInline[]> {
  const out: TInline[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case "text":
        if (node.value) out.push(emitter.text(node.value, format));
        break;
      case "strong":
        out.push(...(await walkInline(node.children ?? [], ctx, emitter, { ...format, bold: true })));
        break;
      case "emphasis":
        out.push(...(await walkInline(node.children ?? [], ctx, emitter, { ...format, italics: true })));
        break;
      case "delete":
        out.push(...(await walkInline(node.children ?? [], ctx, emitter, { ...format, strike: true })));
        break;
      case "link":
        // 只保留文字与下划线样式，不生成可点击链接，保证两种格式兼容
        out.push(...(await walkInline(node.children ?? [], ctx, emitter, { ...format, underline: true })));
        break;
      case "inlineCode":
        out.push(emitter.inlineCode(node.value ?? "", format));
        break;
      case "break":
        out.push(emitter.lineBreak());
        break;
      case "image":
      case "wikiImage": {
        const lookup = await resolveInlineImage(node, ctx.resolver);
        const rejected = lookup.image && ctx.accept && !ctx.accept(lookup.image.meta);
        if (lookup.image && !rejected) {
          out.push(emitter.image(lookup.image));
        } else {
          const reason = rejected
            ? `当前导出格式不支持 ${lookup.image?.meta.format ?? ""} 图片`
            : (lookup.reason ?? "未知原因");
          ctx.onMissing?.({ linkpath: lookup.ref.linkpath, reason });
          out.push(emitter.missing(missingImageLabel(lookup.ref.displayName)));
        }
        break;
      }
      case "html":
        break;
      default:
        if (typeof node.value === "string" && node.value) {
          out.push(emitter.text(node.value, format));
        } else if (node.children) {
          out.push(...(await walkInline(node.children, ctx, emitter, format)));
        }
        break;
    }
  }

  return out;
}

/* ============================ 块级 ============================ */

export interface ParagraphOptions {
  onlyImage: boolean;
  /** 列表项首段的标记文本（DOCX 用文本前缀模拟列表，PDF 忽略） */
  bullet?: string;
  /** 列表层级，从 0 开始 */
  indentLevel?: number;
  /** 引用块内的段落 */
  blockquote?: boolean;
}

export interface ListMeta {
  ordered: boolean;
  start: number;
  level: number;
}

export interface ListItemModel<TBlock> {
  index: number;
  blocks: TBlock[];
}

export interface TableRowModel<TInline> {
  header: boolean;
  cells: TInline[][];
}

export interface BlockEmitter<TBlock, TInline> {
  heading(depth: number, inline: TInline[]): TBlock[];
  paragraph(inline: TInline[], options: ParagraphOptions): TBlock[];
  code(value: string): TBlock[];
  thematicBreak(): TBlock[];
  blockquote(children: TBlock[]): TBlock[];
  list(items: ListItemModel<TBlock>[], meta: ListMeta): TBlock[];
  table(rows: TableRowModel<TInline>[]): TBlock[];
  fallbackText(text: string): TBlock[];
}

export interface Renderer<TBlock, TInline>
  extends InlineEmitter<TInline>,
    BlockEmitter<TBlock, TInline> {}

const BULLETS = ["•", "◦", "▪"];

export function listMarker(meta: ListMeta, index: number): string {
  return meta.ordered ? `${index}. ` : `${BULLETS[meta.level % BULLETS.length]} `;
}

function clampDepth(depth: number | undefined): number {
  return Math.min(Math.max(Math.trunc(depth ?? 1) || 1, 1), 6);
}

function onlyImage(children: MdNode[]): boolean {
  return children.length === 1 && isImageNode(children[0]);
}

/** 遍历整篇文档，返回扁平的块片段 */
export function walkRoot<TBlock, TInline>(
  root: Root,
  ctx: WalkContext,
  renderer: Renderer<TBlock, TInline>,
): Promise<TBlock[]> {
  return walkBlocks(rootChildren(root), ctx, renderer);
}

export async function walkBlocks<TBlock, TInline>(
  nodes: MdNode[],
  ctx: WalkContext,
  renderer: Renderer<TBlock, TInline>,
  listLevel = 0,
): Promise<TBlock[]> {
  const out: TBlock[] = [];

  for (const node of nodes) {
    try {
      switch (node.type) {
        case "heading": {
          const inline = await walkInline(node.children ?? [], ctx, renderer);
          out.push(...renderer.heading(clampDepth(node.depth), inline));
          break;
        }
        case "paragraph": {
          const children = node.children ?? [];
          const inline = await walkInline(children, ctx, renderer);
          out.push(...renderer.paragraph(inline, { onlyImage: onlyImage(children) }));
          break;
        }
        case "list":
          out.push(...(await renderList(node, ctx, renderer, listLevel)));
          break;
        case "table": {
          const rows: TableRowModel<TInline>[] = [];
          const mdRows = node.children ?? [];
          for (let r = 0; r < mdRows.length; r++) {
            const cells: TInline[][] = [];
            for (const cell of mdRows[r].children ?? []) {
              // 首行按表头处理（DOCX 加粗 + 底纹，PDF 用 <th>）
              cells.push(
                await walkInline(cell.children ?? [], ctx, renderer, r === 0 ? { bold: true } : {}),
              );
            }
            rows.push({ header: r === 0, cells });
          }
          out.push(...renderer.table(rows));
          break;
        }
        case "blockquote": {
          const inner: TBlock[] = [];
          for (const child of node.children ?? []) {
            if (child.type === "paragraph") {
              const inline = await walkInline(child.children ?? [], ctx, renderer);
              inner.push(...renderer.paragraph(inline, { onlyImage: false, blockquote: true }));
            } else {
              inner.push(...(await walkBlocks([child], ctx, renderer, listLevel)));
            }
          }
          out.push(...renderer.blockquote(inner));
          break;
        }
        case "code":
          out.push(...renderer.code(String(node.value ?? "")));
          break;
        case "thematicBreak":
          out.push(...renderer.thematicBreak());
          break;
        // 前置元数据、链接定义、脚注定义、内嵌 HTML 不进入正文
        case "yaml":
        case "definition":
        case "footnoteDefinition":
        case "html":
          break;
        default: {
          const text = node.value;
          if (typeof text === "string" && text.trim()) {
            out.push(...renderer.fallbackText(text));
          } else if (node.children) {
            out.push(...(await walkBlocks(node.children, ctx, renderer, listLevel)));
          }
          break;
        }
      }
    } catch (error) {
      // 单个块转换失败不影响整篇导出（原先只有 DOCX 有这层保护）
      console.warn("[obplugin] 跳过无法转换的块：", node, error);
    }
  }

  return out;
}

async function renderList<TBlock, TInline>(
  node: MdNode,
  ctx: WalkContext,
  renderer: Renderer<TBlock, TInline>,
  level: number,
): Promise<TBlock[]> {
  const meta: ListMeta = {
    ordered: Boolean(node.ordered),
    start: typeof node.start === "number" ? node.start : 1,
    level,
  };
  const items: ListItemModel<TBlock>[] = [];
  let index = meta.start;

  for (const item of node.children ?? []) {
    const blocks: TBlock[] = [];
    let first = true;

    for (const child of item.children ?? []) {
      if (child.type === "list") {
        blocks.push(...(await renderList(child, ctx, renderer, level + 1)));
      } else if (child.type === "paragraph") {
        const children = child.children ?? [];
        const inline = await walkInline(children, ctx, renderer);
        blocks.push(
          ...renderer.paragraph(inline, {
            onlyImage: onlyImage(children),
            bullet: first ? listMarker(meta, index) : undefined,
            indentLevel: level,
          }),
        );
      } else {
        blocks.push(...(await walkBlocks([child], ctx, renderer, level)));
      }
      first = false;
    }

    items.push({ index, blocks });
    if (meta.ordered) index++;
  }

  return renderer.list(items, meta);
}
