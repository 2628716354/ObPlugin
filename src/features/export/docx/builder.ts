/**
 * 【DOCX 渲染后端】
 * 只负责把共享遍历层产出的语义事件转成 docx 对象；节点分派、行内格式、
 * 列表/表格结构、图片查找都在 render/walk.ts 里，与 PDF 后端共用。
 * 本层不读写文件；保存见 save.ts。
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  HighlightColor,
  ImageRun,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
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
import { DOCX_NUMBERING, LIST_HANGING, LIST_LEVEL_INDENT, listNumbering } from "./list";

/* ============================ 可微调常量 ============================ */

/** A4 页边距 2cm 后内容区约 640px（96dpi），超过则等比缩小；窄图不放大 */
const MAX_IMAGE_WIDTH_PX = 640;
/** 单张图片最大高度，避免超长截图撑满整页 */
const MAX_IMAGE_HEIGHT_PX = 900;

/** 默认正文字体与字号（字号单位：半磅，21 = 10.5pt） */
const BODY_FONT = "Microsoft YaHei";
const BODY_FONT_SIZE = 21;
/** 标题字号（半磅）：H1~H6 */
const HEADING_FONT_SIZES = [36, 32, 28, 26, 24, 22];
/** 代码字体 */
const CODE_FONT = "Consolas";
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
  doc: Document;
  missing: MissingImage[];
}

type DocBlock = Paragraph | Table;
type DocRun = TextRun | ImageRun;
type HeadingLevelValue = (typeof HeadingLevel)[keyof typeof HeadingLevel];
/** docx 的 ImageRun 只接受这四种格式 */
type DocxImageType = "png" | "jpg" | "gif" | "bmp";

/** 入口：把整篇 mdast 转成 docx Document */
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

  const children = await walkRoot<DocBlock, DocRun>(root, ctx, createDocxRenderer());
  if (children.length === 0) {
    children.push(new Paragraph({ children: [new TextRun("（空笔记）")] }));
  }

  const doc = new Document({
    creator: "Obsidian",
    title,
    description: `由 Obsidian 笔记「${title}」导出`,
    // Word 真列表：有序/无序各一套编号定义，段落通过 numbering 引用
    numbering: DOCX_NUMBERING,
    // ↓↓↓ 需要调整默认样式时改这里：字体 / 字号 / 行距 / 标题字号 ↓↓↓
    styles: {
      default: {
        document: {
          run: { font: BODY_FONT, size: BODY_FONT_SIZE },
          paragraph: { spacing: { line: 300, after: 100 } }, // line: 300 = 1.25 倍行距
        },
        heading1: headingStyle(0),
        heading2: headingStyle(1),
        heading3: headingStyle(2),
        heading4: headingStyle(3),
        heading5: headingStyle(4),
        heading6: headingStyle(5),
      },
    },
    sections: [
      {
        properties: {
          page: {
            // A4：210mm x 297mm，单位 twip（1mm ≈ 56.7 twip）
            size: { width: 11906, height: 16838 },
            // 上下左右各 2cm 页边距
            margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
          },
        },
        children,
      },
    ],
  });

  return { doc, missing };
}

/* ============================ Renderer 实现 ============================ */

function createDocxRenderer(): Renderer<DocBlock, DocRun> {
  return {
    /* ---------- 行内 ---------- */
    text: (value, format) => makeTextRun(value, format),
    inlineCode: (value, format) =>
      new TextRun({
        text: value,
        font: CODE_FONT,
        size: 18,
        color: "A31515",
        bold: format.bold,
        italics: format.italics,
      }),
    lineBreak: () => new TextRun({ break: 1 }),
    image: (image) => renderImage(image),
    missing: (label) => new TextRun({ text: label, bold: true, color: MISSING_COLOR }),

    /* ---------- 块级 ---------- */
    heading: (depth, inline) => [
      new Paragraph({
        children: inline,
        heading: headingLevel(depth),
        // 段落级大纲级别：部分阅读器（WPS）不读样式里的 outlineLvl，必须落在段落上
        outlineLevel: depth - 1,
      }),
    ],
    paragraph: (inline, options) => [renderParagraph(inline, options)],
    code: (value) => [renderCode(value)],
    thematicBreak: () => [
      new Paragraph({
        children: [],
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CCCCCC", space: 1 } },
        spacing: { before: 120, after: 120 },
      }),
    ],
    // 引用块缩进已在 paragraph 上加好，这里直接展开
    blockquote: (children) => children,
    // 列表编号落在段落自身（numbering），这里按顺序展开成扁平 Paragraph 序列
    list: (items) => items.flatMap((item) => item.blocks),
    table: (rows) => [renderTable(rows)],
    fallbackText: (text) => [new Paragraph({ children: [new TextRun(text)] })],
  };
}

function makeTextRun(text: string, format: InlineFormat): TextRun {
  return new TextRun({
    text,
    bold: format.bold || undefined,
    italics: format.italics || undefined,
    strike: format.strike || undefined,
    underline: format.underline ? {} : undefined,
    // Obsidian 的 ==高亮==：用 Word 的黄色底纹，与 Obsidian 观感一致
    highlight: format.highlight ? HighlightColor.YELLOW : undefined,
  });
}

/**
 * 段落统一构造：引用块 / 列表项 / 普通段落三种形态由 options 区分。
 * 列表项首段走 Word 真编号（任务列表退化为 ☑/☐ 文本前缀），同项后续段落只缩进。
 * 整段只有一张图片时居中显示，更像文档里的插图。
 */
function renderParagraph(runs: DocRun[], options: ParagraphOptions): Paragraph {
  if (options.blockquote) {
    return new Paragraph({ children: runs, indent: { left: 480 }, spacing: { after: 60 } });
  }

  if (options.marker) {
    const numbering = listNumbering(options.marker);
    if (numbering) {
      return new Paragraph({ children: runs, numbering, spacing: { after: 40 } });
    }
    // 任务列表：Word 没有复选框编号格式，用 ☑/☐ 前缀 + 悬挂缩进模拟
    return new Paragraph({
      children: [new TextRun(listItemText(options.marker)), ...runs],
      indent: { left: LIST_LEVEL_INDENT * (options.marker.level + 1), hanging: LIST_HANGING },
      spacing: { after: 40 },
    });
  }

  if (options.indentLevel !== undefined) {
    return new Paragraph({
      children: runs,
      indent: { left: LIST_LEVEL_INDENT * (options.indentLevel + 1) },
      spacing: { after: 40 },
    });
  }

  const onlyImage = options.onlyImage && runs.length === 1 && runs[0] instanceof ImageRun;
  return new Paragraph({
    children: runs,
    alignment: onlyImage ? AlignmentType.CENTER : undefined,
  });
}

/** 代码块按行输出，保留换行，使用等宽字体 + 浅灰底 */
function renderCode(value: string): Paragraph {
  const runs: TextRun[] = [];
  value.split("\n").forEach((line, index) => {
    if (index > 0) runs.push(new TextRun({ break: 1 }));
    runs.push(new TextRun({ text: line, font: CODE_FONT, size: 18, color: "333333" }));
  });
  return new Paragraph({
    children: runs,
    shading: { type: ShadingType.CLEAR, fill: "F5F5F5" },
    spacing: { before: 80, after: 120 },
  });
}

/** 表格：通栏 + 细灰边框，首行为表头（加粗、浅灰底、跨页重复） */
function renderTable(rows: TableRowModel<DocRun>[]): Table {
  const tableRows = rows.map(
    (row) =>
      new TableRow({
        children: row.cells.map(
          (runs) =>
            new TableCell({
              children: [new Paragraph({ children: runs })],
              shading: row.header ? { type: ShadingType.CLEAR, fill: "EFEFEF" } : undefined,
              margins: { top: 60, bottom: 60, left: 120, right: 120 },
            }),
        ),
        tableHeader: row.header,
      }),
  );

  return new Table({
    rows: tableRows,
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: tableBorder(),
      bottom: tableBorder(),
      left: tableBorder(),
      right: tableBorder(),
      insideHorizontal: tableBorder(),
      insideVertical: tableBorder(),
    },
  });
}

/** 图片节点 → ImageRun；格式已被共享层过滤，这里只做尺寸与 alt 处理 */
function renderImage(image: ResolvedInlineImage): DocRun {
  const { ref, meta, bytes } = image;
  const size = computeImageSize(meta.width, meta.height, ref.width, ref.height);

  return new ImageRun({
    type: meta.format as DocxImageType,
    data: bytes,
    transformation: { width: size.width, height: size.height },
    altText: { name: ref.displayName, description: ref.linkpath, title: ref.displayName },
  });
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

/* ============================ 小工具 ============================ */

function headingLevel(depth: number): HeadingLevelValue {
  switch (depth) {
    case 1:
      return HeadingLevel.HEADING_1;
    case 2:
      return HeadingLevel.HEADING_2;
    case 3:
      return HeadingLevel.HEADING_3;
    case 4:
      return HeadingLevel.HEADING_4;
    case 5:
      return HeadingLevel.HEADING_5;
    default:
      return HeadingLevel.HEADING_6;
  }
}

/** 标题默认样式：黑色加粗，字号按层级递减，并写入大纲级别（Word 导航窗格据此生成目录树） */
function headingStyle(level: number) {
  return {
    // 内置样式名必须是小写的 "heading N"（OOXML 规范），WPS 靠名字识别内置标题
    name: `heading ${level + 1}`,
    run: { font: BODY_FONT, size: HEADING_FONT_SIZES[level], bold: true, color: "1A1A1A" },
    paragraph: {
      spacing: { before: level === 0 ? 240 : 160, after: 100 },
      keepNext: true, // 标题与下一段同页
      outlineLevel: level, // 0~5 对应 1~6 级大纲，Word 导航窗格左栏自动显示
    },
  };
}

function tableBorder() {
  return { style: BorderStyle.SINGLE, size: 4, color: "999999" };
}
