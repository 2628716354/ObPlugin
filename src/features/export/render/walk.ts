/**
 * 共享 mdast 遍历层。
 * DOCX 与 PDF 两个后端只实现 Renderer 接口：块/行内节点分派、行内格式累积、
 * 列表层级、表格表头、图片解析与缺失上报都统一在这里，新增语法只改一处。
 */
import type { Root } from "mdast";
import type { ImageMeta } from "../images/meta";
import type { ImageResolver } from "../images/resolve";
import { stripObsidianComments } from "../../../core/markdown";
import { resolveInlineImage, type ResolvedInlineImage } from "./image";
import {
  htmlToText,
  isImageNode,
  missingImageLabel,
  rootChildren,
  splitHighlight,
  type InlineFormat,
  type MdNode,
} from "./types";

export interface MissingImageReport {
  linkpath: string;
  reason: string;
}

/** walkRoot 内部收集的脚注定义，遍历结束后统一渲染到文末 */
interface CollectedFootnote {
  identifier: string;
  children: MdNode[];
}

export interface WalkContext {
  resolver: ImageResolver;
  /** 原始 Markdown：table-plus 据此提取表格注释；不传则导出不套用增强 */
  markdown?: string;
  /** 表格增强的全局默认（来自 settings.tablePlus） */
  tableDefaults?: import("../../table-plus/export-meta").TablePlusDefaults;
  /**
   * 后端能力过滤：返回 false 时按「缺失」处理并上报。
   * DOCX 用它排除 docx 无法嵌入的 WebP/SVG；PDF 不传即接受全部格式。
   */
  accept?: (meta: ImageMeta) => boolean;
  /** 图片缺失/格式不可用时上报（DOCX 用于导出后提示，PDF 可不传） */
  onMissing?: (report: MissingImageReport) => void;
  /**
   * 把链接解析成可点击地址；返回 null / 不传都按纯文字处理。
   * HTML / EPUB 会用它把 `[[笔记#小节]]` 换成章内锚点或跨章链接。
   */
  resolveLink?: (url: string) => string | null;
  /** 内部使用：收集脚注定义，walkRoot 末尾统一渲染。外部无需设置。 */
  _footnotes?: CollectedFootnote[];
  /** 内部使用：列表序号计数器，保证同篇文档内每个 list 有唯一 id。外部无需设置。 */
  _listSeq?: number;
  /** 表格增强：按 mdast 表格顺序传入的视图模型（由 walkRoot 从 markdown 自动生成） */
  tableViews?: import("../../table-plus/core/style").TableViewModel[];
  /** 内部使用：当前是第几个 table（与 tableViews 下标对应） */
  _tableIndex?: number;
}

/* ============================ 行内 ============================ */

export interface InlineEmitter<TInline> {
  text(value: string, format: InlineFormat): TInline;
  inlineCode(value: string, format: InlineFormat): TInline;
  lineBreak(): TInline;
  image(image: ResolvedInlineImage): TInline;
  missing(label: string): TInline;
  /** 可选：把链接渲染成可点击元素；不实现则退化为下划线文字 */
  link?(href: string, content: TInline[], format: InlineFormat): TInline;
  /** 可选：原样输出行内 HTML（HTML 导出用，调用方已消毒） */
  rawHtml?(raw: string): TInline;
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
      case "text": {
        // %%注释%% 在 Obsidian 里不可见；==高亮== 是 Obsidian 核心语法，拆成独立片段
        const value = stripObsidianComments(node.value ?? "");
        for (const piece of splitHighlight(value)) {
          if (!piece.text) continue;
          out.push(emitter.text(piece.text, piece.highlight ? { ...format, highlight: true } : format));
        }
        break;
      }
      case "strong":
        out.push(...(await walkInline(node.children ?? [], ctx, emitter, { ...format, bold: true })));
        break;
      case "emphasis":
        out.push(...(await walkInline(node.children ?? [], ctx, emitter, { ...format, italics: true })));
        break;
      case "delete":
        out.push(...(await walkInline(node.children ?? [], ctx, emitter, { ...format, strike: true })));
        break;
      case "link": {
        // 显示文字照旧保留下划线；有 resolveLink + link 发射器时才生成真正可点击的链接
        const content = await walkInline(node.children ?? [], ctx, emitter, { ...format, underline: true });
        const href = node.url ? ctx.resolveLink?.(String(node.url)) : null;
        if (href && emitter.link) {
          out.push(emitter.link(href, content, format));
        } else {
          out.push(...content);
        }
        break;
      }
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
      case "footnoteReference": {
        // [^1] 渲染为可见的上标式标记 [1]，定义在文末统一渲染，避免正文丢字
        const id = node.label || node.identifier || "?";
        out.push(emitter.text(`[${id}]`, format));
        break;
      }
      case "linkReference":
        // 引用式链接：保留下划线文字（与普通 link 一致）；URL 不在导出中可点击
        out.push(
          ...(await walkInline(node.children ?? [], ctx, emitter, { ...format, underline: true })),
        );
        break;
      case "imageReference": {
        // 不解析 definition 取真实图片，至少保住 alt/label 文本，避免静默丢失
        const alt = node.alt || node.label || node.identifier || "";
        if (alt) out.push(emitter.text(alt, format));
        break;
      }
      case "html": {
        // 行内 HTML 多为 <span>/<br> 之类：<br> 转成换行，HTML 导出时原样保留，其余取可见文本
        const raw = String(node.value ?? "").trim();
        if (/^<br\s*\/?>$/i.test(raw)) {
          out.push(emitter.lineBreak());
          break;
        }
        if (emitter.rawHtml) {
          out.push(emitter.rawHtml(raw));
          break;
        }
        const text = htmlToText(raw);
        if (text) out.push(emitter.text(text, format));
        break;
      }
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

/**
 * 列表项首段的语义标记。
 * 共享层只描述「这是哪种列表的第几项」，具体怎么呈现交给后端：
 * DOCX 映射成 Word 真编号（任务列表退化为文本前缀），PDF 忽略（由 list() 输出 ul/ol）。
 */
export interface ListItemMarker {
  kind: "ordered" | "bullet" | "task";
  /** 层级，从 0 开始 */
  level: number;
  /** 该列表的起始序号（ordered 有效，默认 1） */
  start: number;
  /** 本项序号（ordered 有效，已含 start 偏移） */
  index: number;
  /** 同一篇文档里每个 list 的唯一编号，后端用它区分相邻列表、避免跨列表续编号 */
  listId: number;
  /** 任务列表勾选状态（kind = task 时有效） */
  checked?: boolean;
}

export interface ParagraphOptions {
  onlyImage: boolean;
  /** 列表项**首段**的标记；同一项的后续段落不设 */
  marker?: ListItemMarker;
  /** 列表层级，从 0 开始（首段与后续段落都设，后端据此缩进） */
  indentLevel?: number;
  /** 引用块内的段落 */
  blockquote?: boolean;
}

export interface ListMeta {
  ordered: boolean;
  start: number;
  level: number;
  /** 与 ListItemMarker.listId 一致 */
  listId: number;
}

export interface ListItemModel<TBlock> {
  index: number;
  blocks: TBlock[];
  /** GFM 任务列表勾选状态；undefined 表示普通列表项 */
  checked?: boolean;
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
  table(rows: TableRowModel<TInline>[], view?: import("../../table-plus/core/style").TableViewModel): TBlock[];
  fallbackText(text: string): TBlock[];
  /** 可选：原样输出块级 HTML（HTML 导出用，调用方已消毒） */
  rawBlock?(html: string): TBlock[];
}

export interface Renderer<TBlock, TInline>
  extends InlineEmitter<TInline>,
    BlockEmitter<TBlock, TInline> {}

const BULLETS = ["•", "◦", "▪"];

/**
 * 列表项的纯文本标记。
 * 给不支持真编号的场景用：任务列表复选框、DOCX 里没有对应编号格式的降级。
 */
export function listItemText(marker: ListItemMarker): string {
  if (marker.kind === "task") return marker.checked ? "☑ " : "☐ ";
  if (marker.kind === "ordered") return `${marker.index}. `;
  return `${BULLETS[marker.level % BULLETS.length]} `;
}

function clampDepth(depth: number | undefined): number {
  return Math.min(Math.max(Math.trunc(depth ?? 1) || 1, 1), 6);
}

function onlyImage(children: MdNode[]): boolean {
  return children.length === 1 && isImageNode(children[0]);
}

/** 统计 mdast 里的表格数（含引用 / 列表内的嵌套表格），用于校验源码扫描顺序是否对得上 */
function countTables(root: Root): number {
  let count = 0;
  const visit = (nodes: MdNode[]): void => {
    for (const node of nodes) {
      if (node.type === "table") count += 1;
      const children = (node as { children?: MdNode[] }).children;
      if (Array.isArray(children)) visit(children);
    }
  };
  visit(rootChildren(root));
  return count;
}

/** 遍历整篇文档，返回扁平的块片段；脚注定义在文末统一渲染 */
export async function walkRoot<TBlock, TInline>(
  root: Root,
  ctx: WalkContext,
  renderer: Renderer<TBlock, TInline>,
): Promise<TBlock[]> {
  if (!ctx.tableViews && ctx.markdown && ctx.tableDefaults) {
    // 延迟导入避免 export 模块与 table-plus 之间的初始化环
    const { exportTableViews } = await import("../../table-plus/export-meta");
    const count = countTables(root);
    const views = exportTableViews(ctx.markdown, ctx.tableDefaults, count);
    if (views.length === count) ctx.tableViews = views;
  }
  const blocks = await walkBlocks(rootChildren(root), ctx, renderer);

  const notes = ctx._footnotes;
  if (notes && notes.length > 0) {
    blocks.push(...renderer.thematicBreak());
    for (const note of notes) {
      blocks.push(...(await renderFootnoteDefinition(note, ctx, renderer)));
    }
  }

  return blocks;
}

/** 渲染一条脚注定义：首段行内前置 `[id]: ` 标记，其余块照常遍历 */
async function renderFootnoteDefinition<TBlock, TInline>(
  note: CollectedFootnote,
  ctx: WalkContext,
  renderer: Renderer<TBlock, TInline>,
): Promise<TBlock[]> {
  const children = note.children;
  const marker = `[${note.identifier}]: `;
  const out: TBlock[] = [];
  const first = children[0];

  if (first && first.type === "paragraph") {
    const inline = await walkInline(first.children ?? [], ctx, renderer);
    out.push(
      ...renderer.paragraph([renderer.text(marker, {}), ...inline], { onlyImage: false }),
    );
    for (let i = 1; i < children.length; i++) {
      out.push(...(await walkBlocks([children[i]], ctx, renderer, 0)));
    }
  } else {
    out.push(...renderer.fallbackText(marker.trim()));
    out.push(...(await walkBlocks(children, ctx, renderer, 0)));
  }

  return out;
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
          const tableIndex = ctx._tableIndex ?? 0;
          ctx._tableIndex = tableIndex + 1;
          out.push(...renderer.table(rows, ctx.tableViews?.[tableIndex]));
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
        // 前置元数据、链接定义不进入正文
        case "yaml":
        case "definition":
          break;
        case "html": {
          // 块级 HTML（<div> / <details> / <table> 手写…）直接跳过会让整块内容消失；
          // HTML 导出原样保留（调用方消毒），其余后端剥离标签保留可见文本
          const raw = String(node.value ?? "");
          if (renderer.rawBlock) {
            out.push(...renderer.rawBlock(raw));
            break;
          }
          const text = htmlToText(raw);
          if (text) out.push(...renderer.fallbackText(text));
          break;
        }
        case "footnoteDefinition": {
          // 脚注定义暂存到 ctx，walkRoot 文末统一渲染，否则脚注正文整段丢失
          ctx._footnotes ??= [];
          ctx._footnotes.push({
            identifier: node.label || node.identifier || "?",
            children: node.children ?? [],
          });
          break;
        }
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
  const listId = (ctx._listSeq = (ctx._listSeq ?? 0) + 1);
  const start = typeof node.start === "number" ? node.start : 1;
  const meta: ListMeta = {
    ordered: Boolean(node.ordered),
    start,
    level,
    listId,
  };
  const items: ListItemModel<TBlock>[] = [];
  let index = start;

  for (const item of node.children ?? []) {
    const checked = typeof item.checked === "boolean" ? item.checked : undefined;
    const kind: ListItemMarker["kind"] =
      checked !== undefined ? "task" : meta.ordered ? "ordered" : "bullet";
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
            marker: first ? { kind, level, start, index, listId, checked } : undefined,
            indentLevel: level,
          }),
        );
      } else {
        blocks.push(...(await walkBlocks([child], ctx, renderer, level)));
      }
      first = false;
    }

    items.push({ index, blocks, checked });
    if (meta.ordered) index++;
  }

  return renderer.list(items, meta);
}
