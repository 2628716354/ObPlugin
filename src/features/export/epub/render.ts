/**
 * 【EPUB 渲染后端】
 * 把共享遍历层产出的语义事件转成 XHTML 片段（图片引用相对路径，二进制由打包层写入 OEBPS/images）。
 * 节点分派、行内格式、列表/表格结构与 DOCX/PDF 后端共用 render/walk.ts。
 * 本层不读写文件；整书包结构见 epub/package.ts。
 */
import type { Root } from "mdast";
import type { ImageMeta } from "../images/meta";
import type { ImageResolver } from "../images/resolve";
import { createHtmlRenderer } from "../render/html";
import { buildHeadingAnchors, type HeadingAnchorPlan } from "../render/anchors";
import type { ResolvedInlineImage } from "../render/image";
import { htmlToText } from "../render/types";
import { walkRoot, type MissingImageReport, type WalkContext } from "../render/walk";

/**
 * EPUB 核心媒体类型只包含 PNG / JPEG / GIF / SVG。
 * WebP / BMP 在多数阅读器里无法显示，按后端能力过滤成缺失提示（与 DOCX 同一机制）。
 */
export const EPUB_IMAGE_FORMATS: ReadonlySet<ImageMeta["format"]> = new Set<ImageMeta["format"]>([
  "png",
  "jpg",
  "gif",
  "svg",
]);

const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
};

export interface EpubImageResource {
  /** 相对 OEBPS 的路径，如 images/img-1-1.png */
  fileName: string;
  mediaType: string;
  bytes: Uint8Array;
}

export interface EpubHeading {
  /** 1~6 */
  depth: number;
  /** 纯文本，用于目录 */
  label: string;
  /** 章内锚点 id */
  id: string;
}

export interface ChapterRenderResult {
  /** 章节 <body> 内部 HTML（不含 html/head） */
  body: string;
  images: EpubImageResource[];
  headings: EpubHeading[];
  missing: MissingImageReport[];
}

export interface ChapterRenderOptions {
  /** 章节序号（从 1 开始），用于图片文件名唯一 */
  chapterIndex: number;
  /** 锚点 id 前缀 */
  idPrefix: string;
  /** 原始 Markdown 与表格全局默认：启用 table-plus 增强 */
  table?: { markdown: string; defaults: import("../../table-plus/export-meta").TablePlusDefaults };
  /** 标题锚点计划（跨章链接需要提前知道其他章的锚点）；不传则按 idPrefix 顺序生成 */
  anchors?: HeadingAnchorPlan;
  /** 内部链接解析：返回 `chapter-2.xhtml#id` 这类相对地址，null 表示退回纯文字 */
  resolveLink?: (url: string) => string | null;
}

/** 渲染一个章节：返回 body HTML、本章图片资源、标题锚点与缺失图片报告 */
export async function renderEpubChapter(
  root: Root,
  resolver: ImageResolver,
  options: ChapterRenderOptions,
): Promise<ChapterRenderResult> {
  const images = new Map<string, EpubImageResource>();
  const headings: EpubHeading[] = [];
  const missing: MissingImageReport[] = [];
  let imageSeq = 0;
  let headingSeq = 0;

  /** 同一章内同一链接只写一份图片，返回相对 text/ 的 src */
  const imageSrc = (image: ResolvedInlineImage): string => {
    const existing = images.get(image.ref.linkpath);
    if (existing) return `../${existing.fileName}`;

    imageSeq += 1;
    const fileName = `images/img-${options.chapterIndex}-${imageSeq}.${image.meta.format}`;
    images.set(image.ref.linkpath, {
      fileName,
      mediaType: MEDIA_TYPES[image.meta.format] ?? "application/octet-stream",
      bytes: image.bytes,
    });
    return `../${fileName}`;
  };

  const anchors = options.anchors ?? buildHeadingAnchors(root, { prefix: options.idPrefix });
  const renderer = createHtmlRenderer({
    imageSrc,
    missingClass: "epub-missing",
    underlineClass: "epub-underline",
    centerClass: "epub-center",
    // 标题锚点取自预生成的计划：跨章链接在渲染前就能拿到目标 id
    heading: (depth, content) => {
      const id = anchors.ids[headingSeq] ?? `${options.idPrefix}-h${headingSeq + 1}`;
      headingSeq += 1;
      const html = `<h${depth} id="${id}">${content}</h${depth}>`;
      headings.push({ depth, label: htmlToText(content), id });
      return html;
    },
    // 阅读器支持可点击链接；解析不了的内部链接退回文字
    link: (href, content) => `<a href="${href}">${content}</a>`,
  });

  const ctx: WalkContext = {
    resolver,
    markdown: options.table?.markdown,
    tableDefaults: options.table?.defaults,
    // EPUB 阅读器对 WebP/BMP 支持不可靠，交给共享层按「缺失」统一处理
    accept: (meta) => EPUB_IMAGE_FORMATS.has(meta.format),
    onMissing: (report) => missing.push(report),
    resolveLink: options.resolveLink,
  };

  const blocks = await walkRoot<string, string>(root, ctx, renderer);
  return {
    body: blocks.join("\n") || "<p>（空笔记）</p>",
    images: [...images.values()],
    headings,
    missing,
  };
}

