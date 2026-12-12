/**
 * 【DOCX 渲染后端】
 * 把共享遍历层产出的语义事件转成自定义的文档模型，再由 serialize.ts 写成 OOXML。
 * 节点分派、行内格式、列表/表格结构、图片查找都在 render/walk.ts 里，与 PDF 后端共用。
 * 本层不读写文件；保存见 save.ts。
 *
 * 这里不依赖 docx 库（原先占 248 KB）：我们只用固定的一小组 OOXML 元素，
 * 自己拼 XML + fflate 打包即可，产物结构由 tests/ 里的解包断言兜底。
 */
import type { Root } from "mdast";
import { DOCX_IMAGE_FORMATS } from "../images/meta";
import type { ImageResolver } from "../images/resolve";
import type { ResolvedInlineImage } from "../render/image";
import type { InlineFormat } from "../render/types";
import {
  walkRoot,
  listItemText,
  type ParagraphOptions,
  type Renderer,
  type TableRowModel,
  type WalkContext,
} from "../render/walk";
import { LIST_HANGING, LIST_LEVEL_INDENT, listNumbering } from "./list";
import { NumberingBuilder } from "./numbering";
import {
  buildDocxPackage,
  type DocBlock,
  type DocParagraph,
  type DocRun,
  type DocTableRow,
  type ImagePart,
  type ParagraphProps,
  type RunStyle,
} from "./serialize";

/* ============================ 可微调常量 ============================ */

/** A4 页边距 2cm 后内容区约 640px（96dpi），超过则等比缩小；窄图不放大 */
const MAX_IMAGE_WIDTH_PX = 640;
/** 单张图片最大高度，避免超长截图撑满整页 */
const MAX_IMAGE_HEIGHT_PX = 900;

/** 默认正文字体与字号（字号单位：半磅，21 = 10.5pt） */
const BODY_FONT = "Microsoft YaHei";
/** 代码字体 */
const CODE_FONT = "Consolas";
/** 代码块字号（半磅） */
const CODE_FONT_SIZE = 18;
/** 缺失图片提示文字的颜色（Word 十六进制 RGB） */
const MISSING_COLOR = "C00000";

/* ============================ 对外接口 ============================ */

export interface MissingImage {
  /** 笔记中写的原始链接 */
  linkpath: string;
  /** 失败原因，便于排查 */
  reason: string;
}

export interface BuildResult {
  /** 打包好的 .docx 字节流 */
  bytes: Uint8Array;
  missing: MissingImage[];
}

/** 入口：把整篇 mdast 转成 .docx 字节流 */
export async function buildDocument(
  root: Root,
  resolver: ImageResolver,
  title: string,
): Promise<BuildResult> {
  const missing: MissingImage[] = [];
  const ctx: WalkContext = {
    resolver,
    // DOCX 不能嵌 WebP/SVG：交给共享层按「缺失」统一处理，PDF 后端不做此过滤
    accept: (meta) => DOCX_IMAGE_FORMATS.has(meta.format),
    onMissing: (report) => missing.push({ linkpath: report.linkpath, reason: report.reason }),
  };

  const writer = new DocxWriter();
  const blocks = await walkRoot<DocBlock, DocRun>(root, ctx, createDocxRenderer(writer));
  if (blocks.length === 0) {
    blocks.push(paragraph([textRun("（空笔记）", {})]));
  }

  const bytes = buildDocxPackage({
    title,
    description: `由 Obsidian 笔记「${title}」导出`,
    creator: "Obsidian",
    blocks,
    images: writer.images,
    numbering: writer.numbering,
  });

  return { bytes, missing };
}

/** 收集图片部件与编号实例：渲染过程中边用边登记，最后一次性写进包体 */
class DocxWriter {
  readonly images: ImagePart[] = [];
  readonly numbering = new NumberingBuilder();

  addImage(image: ResolvedInlineImage, width: number, height: number, alt: string): DocRun {
    const format = image.meta.format;
    const ext = format === "jpg" ? "jpg" : format;
    const index = this.images.length + 1;
    const name = `image${index}.${ext}`;
    const part: ImagePart = {
      name,
      path: `word/media/${name}`,
      contentType: `image/${ext === "jpg" ? "jpeg" : ext}`,
      relId: `rIdImage${index}`,
      bytes: image.bytes,
    };
    this.images.push(part);
    return { kind: "image", part, width, height, alt };
  }
}

/* ============================ Renderer 实现 ============================ */

/** 普通文本段 */
function textRun(text: string, style: RunStyle = {}): DocRun {
  return { kind: "text", text, style };
}

function paragraph(runs: DocRun[], props: ParagraphProps = {}): DocBlock {
  const paragraph: DocParagraph = { runs, props };
  return { kind: "paragraph", paragraph };
}

function createDocxRenderer(writer: DocxWriter): Renderer<DocBlock, DocRun> {
  return {
    /* ---------- 行内 ---------- */
    text: (value, format) => makeTextRun(value, format),
    inlineCode: (value, format) => ({
      kind: "text",
      text: value,
      style: {
        font: CODE_FONT,
        size: CODE_FONT_SIZE,
        color: "A31515",
        bold: format.bold,
        italics: format.italics,
      },
    }),
    lineBreak: () => ({ kind: "break" }),
    image: (image) => renderImage(writer, image),
    missing: (label) => ({ kind: "text", text: label, style: { bold: true, color: MISSING_COLOR } }),

    /* ---------- 块级 ---------- */
    heading: (depth, inline) => [
      paragraph(inline, {
        style: `Heading${Math.min(Math.max(depth, 1), 6)}`,
        // 段落级大纲级别：部分阅读器（WPS）不读样式里的 outlineLvl，必须落在段落上
        outlineLevel: depth - 1,
      }),
    ],
    paragraph: (inline, options) => [renderParagraph(inline, options, writer)],
    code: (value) => [renderCode(value)],
    thematicBreak: () => [
      paragraph([], { bottomBorder: true, spacingBefore: 120, spacingAfter: 120 }),
    ],
    // 引用块缩进已在 paragraph 上加好，这里直接展开
    blockquote: (children) => children,
    // 列表编号落在段落自身（numbering），这里按顺序展开成扁平段落序列
    list: (items) => items.flatMap((item) => item.blocks),
    table: (rows) => [{ kind: "table", rows: toTableRows(rows) }],
    fallbackText: (text) => [paragraph([makeTextRun(text, {})])],
  };
}

function makeTextRun(text: string, format: InlineFormat): DocRun {
  return {
    kind: "text",
    text,
    style: {
      bold: format.bold,
      italics: format.italics,
      strike: format.strike,
      underline: format.underline,
      // Obsidian 的 ==高亮==：用 Word 的黄色底纹，与 Obsidian 观感一致
      highlight: format.highlight,
    },
  };
}

/**
 * 段落统一构造：引用块 / 列表项 / 普通段落三种形态由 options 区分。
 * 列表项首段走 Word 真编号（任务列表退化为 ☑/☐ 文本前缀），同项后续段落只缩进。
 * 整段只有一张图片时居中显示，更像文档里的插图。
 */
function renderParagraph(runs: DocRun[], options: ParagraphOptions, writer: DocxWriter): DocBlock {
  if (options.blockquote) {
    return paragraph(runs, { indentLeft: 480, spacingAfter: 60 });
  }

  if (options.marker) {
    const numbering = listNumbering(options.marker);
    if (numbering) {
      return paragraph(runs, {
        style: "ListParagraph",
        // 编号实例在这里登记，同一列表复用同一个 numId
        numbering: { numId: writer.numbering.numIdFor(numbering), level: numbering.level },
        spacingAfter: 40,
      });
    }
    // 任务列表：Word 没有复选框编号格式，用 ☑/☐ 前缀 + 悬挂缩进模拟
    return paragraph([textRun(listItemText(options.marker)), ...runs], {
      indentLeft: LIST_LEVEL_INDENT * (options.marker.level + 1),
      indentHanging: LIST_HANGING,
      spacingAfter: 40,
    });
  }

  if (options.indentLevel !== undefined) {
    return paragraph(runs, {
      indentLeft: LIST_LEVEL_INDENT * (options.indentLevel + 1),
      spacingAfter: 40,
    });
  }

  const onlyImage = options.onlyImage && runs.length === 1 && runs[0].kind === "image";
  return paragraph(runs, onlyImage ? { align: "center" } : {});
}

/** 代码块按行输出，保留换行，使用等宽字体 + 浅灰底 */
function renderCode(value: string): DocBlock {
  const runs: DocRun[] = [];
  value.split("\n").forEach((line, index) => {
    if (index > 0) runs.push({ kind: "break" });
    runs.push({
      kind: "text",
      text: line,
      style: { font: CODE_FONT, size: CODE_FONT_SIZE, color: "333333" },
    });
  });
  return paragraph(runs, { shadingFill: "F5F5F5", spacingBefore: 80, spacingAfter: 120 });
}

/** 表格：通栏 + 细灰边框，首行为表头（加粗、浅灰底、跨页重复） */
function toTableRows(rows: TableRowModel<DocRun>[]): DocTableRow[] {
  return rows.map((row) => ({
    header: row.header,
    cells: row.cells.map((runs) =>
      row.header ? runs.map((run) => toBold(run)) : runs,
    ),
  }));
}

/** 表头单元格的加粗（run 级别加，不动段落） */
function toBold(run: DocRun): DocRun {
  if (run.kind !== "text") return run;
  return { ...run, style: { ...run.style, bold: true } };
}

/** 图片节点 → 图片部件；格式已被共享层过滤，这里只做尺寸与 alt 处理 */
function renderImage(writer: DocxWriter, image: ResolvedInlineImage): DocRun {
  const { ref, meta } = image;
  const size = computeImageSize(meta.width, meta.height, ref.width, ref.height);
  return writer.addImage(image, size.width, size.height, ref.displayName);
}

/**
 * 计算写入 docx 的图片尺寸：
 * - 默认使用原始像素，不做放大；
 * - 超过页宽 / 页高上限时等比缩小；
 * - wiki 语法 |300 / |300x200 显式尺寸优先，仍受上限约束。
 */
function computeImageSize(
  naturalWidth: number,
  naturalHeight: number,
  requestedWidth?: number,
  requestedHeight?: number,
): { width: number; height: number } {
  const safeW = naturalWidth > 0 ? naturalWidth : 480;
  const safeH = naturalHeight > 0 ? naturalHeight : 320;

  let width = requestedWidth ?? safeW;
  let height = requestedHeight ?? Math.round((width * safeH) / safeW);
  if (!requestedWidth && requestedHeight) {
    width = Math.round((requestedHeight * safeW) / safeH);
  }

  const scale = Math.min(1, MAX_IMAGE_WIDTH_PX / width, MAX_IMAGE_HEIGHT_PX / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
