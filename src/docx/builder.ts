/**
 * 【docx 文档构造层】
 * 把 mdast 语法树映射为 docx 文档对象：
 *   - 块级：标题(#~######) / 段落 / 无序列表 / 有序列表 / 表格 / 代码块 / 引用 / 分割线
 *   - 行内：文本 / 粗体 / 斜体 / 删除线 / 行内代码 / 图片（含 wiki 图片）
 * 本层只做结构转换，不读写文件；图片查找见 images/resolve.ts，保存见 save.ts。
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  PageBreak,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableOfContents,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import type { Root } from "mdast";
import type { ImageResolver } from "../images/resolve";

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

interface RenderContext {
  resolver: ImageResolver;
  missing: MissingImage[];
}

type DocBlock = Paragraph | Table | TableOfContents;
type DocRun = TextRun | ImageRun;
type HeadingLevelValue = (typeof HeadingLevel)[keyof typeof HeadingLevel];
type MdNode = any; // mdast 节点（docx 自带的 TableRow 等同名类型易冲突，这里用 any 简化）

export interface BuildOptions {
  /** 是否在正文前插入 Word 目录域（笔记中没有标题时自动跳过） */
  includeToc?: boolean;
}

/** 入口：把整篇 mdast 转成 docx Document */
export async function buildDocument(
  root: Root,
  resolver: ImageResolver,
  title: string,
  options: BuildOptions = {},
): Promise<BuildResult> {
  const ctx: RenderContext = { resolver, missing: [] };
  const children: DocBlock[] = [];

  for (const node of root.children as MdNode[]) {
    try {
      await renderBlock(node, ctx, children);
    } catch (error) {
      // 单个块转换失败不影响整篇导出
      console.warn("[docx-image-export] 跳过无法转换的块：", node, error);
    }
  }

  if (children.length === 0) {
    children.push(new Paragraph({ children: [new TextRun("（空笔记）")] }));
  }

  // 目录放在正文最前，单独一页；页码需在 Word 中更新域后显示
  const hasHeading = (root.children as MdNode[]).some((node) => node.type === "heading");
  if (options.includeToc && hasHeading) {
    children.unshift(
      new TableOfContents("目录", { hyperlink: true, headingStyleRange: "1-3" }),
      new Paragraph({ children: [new PageBreak()] }),
    );
  }

  const doc = new Document({
    creator: "Obsidian",
    title,
    description: `由 Obsidian 笔记「${title}」导出`,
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

  return { doc, missing: ctx.missing };
}

/* ============================ 块级渲染 ============================ */

async function renderBlock(node: MdNode, ctx: RenderContext, out: DocBlock[]): Promise<void> {
  switch (node.type) {
    case "heading": {
      const runs = await renderInline(node.children ?? [], ctx, {});
      out.push(
        new Paragraph({
          children: runs,
          heading: headingLevel(node.depth),
        }),
      );
      break;
    }

    case "paragraph": {
      const runs = await renderInline(node.children ?? [], ctx, {});
      // 整段只有一张图片时居中显示，更像文档里的插图
      const onlyImage = runs.length === 1 && runs[0] instanceof ImageRun;
      out.push(
        new Paragraph({
          children: runs,
          alignment: onlyImage ? AlignmentType.CENTER : undefined,
        }),
      );
      break;
    }

    case "list":
      await renderList(node, 0, ctx, out);
      break;

    case "table":
      out.push(await renderTable(node, ctx));
      break;

    case "blockquote": {
      for (const child of node.children ?? []) {
        if (child.type === "paragraph") {
          const runs = await renderInline(child.children ?? [], ctx, {});
          out.push(
            new Paragraph({
              children: runs,
              indent: { left: 480 },
              spacing: { after: 60 },
            }),
          );
        } else {
          await renderBlock(child, ctx, out);
        }
      }
      break;
    }

    case "code": {
      // 代码块按行输出，保留换行，使用等宽字体 + 浅灰底
      const lines: string[] = String(node.value ?? "").split("\n");
      const runs: TextRun[] = [];
      lines.forEach((line, index) => {
        if (index > 0) runs.push(new TextRun({ break: 1 }));
        runs.push(new TextRun({ text: line, font: CODE_FONT, size: 18, color: "333333" }));
      });
      out.push(
        new Paragraph({
          children: runs,
          shading: { type: ShadingType.CLEAR, fill: "F5F5F5" },
          spacing: { before: 80, after: 120 },
        }),
      );
      break;
    }

    case "thematicBreak":
      out.push(
        new Paragraph({
          children: [],
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CCCCCC", space: 1 } },
          spacing: { before: 120, after: 120 },
        }),
      );
      break;

    // YAML 前置元数据、链接定义、脚注定义、内嵌 HTML 不进入 Word 正文
    case "yaml":
    case "definition":
    case "footnoteDefinition":
    case "html":
      break;

    default: {
      // 兜底：未知块级节点若带纯文本则按段落输出，避免内容丢失
      const text = node.value;
      if (typeof text === "string" && text.trim()) {
        out.push(new Paragraph({ children: [new TextRun(text)] }));
      }
      break;
    }
  }
}

/** 列表：用文本前缀 + 缩进模拟，不依赖 numbering.xml，渲染结果稳定可控 */
async function renderList(node: MdNode, level: number, ctx: RenderContext, out: DocBlock[]): Promise<void> {
  const bullets = ["•", "◦", "▪"];
  let index = typeof node.start === "number" ? node.start : 1;

  for (const item of node.children ?? []) {
    const marker = node.ordered ? `${index}. ` : `${bullets[level % bullets.length]} `;
    const left = 420 * (level + 1);
    let firstBlock = true;

    for (const child of item.children ?? []) {
      if (child.type === "list") {
        // 嵌套列表：层级 +1 继续渲染
        await renderList(child, level + 1, ctx, out);
        firstBlock = false;
        continue;
      }

      if (child.type === "paragraph") {
        const runs = await renderInline(child.children ?? [], ctx, {});
        out.push(
          new Paragraph({
            children: firstBlock ? [new TextRun(marker), ...runs] : runs,
            indent: firstBlock ? { left, hanging: 260 } : { left },
            spacing: { after: 40 },
          }),
        );
        firstBlock = false;
      } else {
        // 列表项里的代码块/表格等，交给通用块渲染
        await renderBlock(child, ctx, out);
        firstBlock = false;
      }
    }

    if (node.ordered) index++;
  }
}

/** 表格：通栏 + 细灰边框，首行为表头（加粗、浅灰底、跨页重复） */
async function renderTable(node: MdNode, ctx: RenderContext): Promise<Table> {
  const rows: TableRow[] = [];
  const mdRows: MdNode[] = node.children ?? [];

  for (let rowIndex = 0; rowIndex < mdRows.length; rowIndex++) {
    const isHeader = rowIndex === 0;
    const cells: TableCell[] = [];

    for (const cell of mdRows[rowIndex].children ?? []) {
      const paragraphs: Paragraph[] = [];

      for (const block of cell.children ?? []) {
        if (block.type === "paragraph") {
          const runs = await renderInline(block.children ?? [], ctx, { bold: isHeader });
          paragraphs.push(new Paragraph({ children: runs }));
        } else {
          // 单元格内其他块级内容压平成行内文本
          const runs = await renderInline([block], ctx, { bold: isHeader });
          if (runs.length > 0) paragraphs.push(new Paragraph({ children: runs }));
        }
      }

      cells.push(
        new TableCell({
          children: paragraphs.length > 0 ? paragraphs : [new Paragraph({ children: [] })],
          shading: isHeader ? { type: ShadingType.CLEAR, fill: "EFEFEF" } : undefined,
          margins: { top: 60, bottom: 60, left: 120, right: 120 },
        }),
      );
    }

    rows.push(new TableRow({ children: cells, tableHeader: isHeader }));
  }

  return new Table({
    rows,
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

/* ============================ 行内渲染 ============================ */

interface InlineFormat {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  underline?: boolean;
}

/** 把行内节点渲染成 TextRun / ImageRun 序列 */
async function renderInline(nodes: MdNode[], ctx: RenderContext, format: InlineFormat): Promise<DocRun[]> {
  const runs: DocRun[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case "text":
        if (node.value) runs.push(makeTextRun(node.value, format));
        break;

      case "strong":
        runs.push(...(await renderInline(node.children ?? [], ctx, { ...format, bold: true })));
        break;

      case "emphasis":
        runs.push(...(await renderInline(node.children ?? [], ctx, { ...format, italics: true })));
        break;

      case "delete":
        runs.push(...(await renderInline(node.children ?? [], ctx, { ...format, strike: true })));
        break;

      case "inlineCode":
        runs.push(
          new TextRun({
            text: node.value ?? "",
            font: CODE_FONT,
            size: 18,
            color: "A31515",
            bold: format.bold,
            italics: format.italics,
          }),
        );
        break;

      case "link":
        // 链接保留文字（加下划线）；不生成 Word 超链接域，保证兼容性
        runs.push(...(await renderInline(node.children ?? [], ctx, { ...format, underline: true })));
        break;

      case "break":
        runs.push(new TextRun({ break: 1 }));
        break;

      case "image":
      case "wikiImage":
        runs.push(await renderImage(node, ctx));
        break;

      // 行内 HTML 等不输出
      case "html":
        break;

      default:
        if (typeof node.value === "string" && node.value) {
          runs.push(makeTextRun(node.value, format));
        } else if (Array.isArray(node.children)) {
          runs.push(...(await renderInline(node.children, ctx, format)));
        }
        break;
    }
  }

  return runs;
}

function makeTextRun(text: string, format: InlineFormat): TextRun {
  return new TextRun({
    text,
    bold: format.bold || undefined,
    italics: format.italics || undefined,
    strike: format.strike || undefined,
    underline: format.underline ? {} : undefined,
  });
}

/**
 * 【图片节点渲染】
 * 标准 markdown 图片取 node.url；wiki 图片取 node.linkpath（可能带显式宽高）。
 * 找不到图片或格式不支持时，输出红色文字提示，绝不让整篇导出崩溃。
 */
async function renderImage(node: MdNode, ctx: RenderContext): Promise<TextRun | ImageRun> {
  const isWiki = node.type === "wikiImage";
  const linkpath: string = isWiki ? String(node.linkpath ?? "") : String(node.url ?? "");
  const displayName = shortName(linkpath) || "(空图片路径)";

  if (!linkpath) {
    ctx.missing.push({ linkpath: "", reason: "图片路径为空" });
    return missingRun(displayName);
  }

  const lookup = await ctx.resolver.resolve(linkpath);
  if (!lookup.image) {
    ctx.missing.push({ linkpath, reason: lookup.error ?? "未知原因" });
    return missingRun(displayName);
  }

  const { meta, bytes } = lookup.image;
  const size = computeImageSize(
    meta.width,
    meta.height,
    isWiki ? node.width : undefined,
    isWiki ? node.height : undefined,
  );

  return new ImageRun({
    type: meta.format,
    data: bytes,
    transformation: { width: size.width, height: size.height },
    altText: { name: displayName, description: linkpath, title: displayName },
  });
}

/** 缺失图片的文字提示（红色加粗） */
function missingRun(name: string): TextRun {
  return new TextRun({ text: `【图片缺失：${name}】`, bold: true, color: MISSING_COLOR });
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

/** 标题默认样式：黑色加粗，字号按层级递减 */
function headingStyle(level: number) {
  return {
    run: { font: BODY_FONT, size: HEADING_FONT_SIZES[level], bold: true, color: "1A1A1A" },
    paragraph: {
      spacing: { before: level === 0 ? 240 : 160, after: 100 },
      keepNext: true, // 标题与下一段同页
    },
  };
}

function tableBorder() {
  return { style: BorderStyle.SINGLE, size: 4, color: "999999" };
}

/** 从链接里取文件名，用于提示文字 */
function shortName(path: string): string {
  const clean = path.split("#")[0].split("?")[0];
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return index >= 0 ? clean.slice(index + 1) : clean;
}
