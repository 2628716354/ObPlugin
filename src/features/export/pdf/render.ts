/**
 * 【PDF 渲染后端】
 * 把共享遍历层产出的语义事件转成打印用 HTML（图片内嵌为 data URI）。
 * 节点分派、行内格式、列表/表格结构与 DOCX 后端共用 render/walk.ts。
 * 不读写文件；打印成 PDF 见 pdf/export.ts。
 */
import type { Root } from "mdast";
import type { ResolvedInlineImage } from "../render/image";
import { createHtmlRenderer } from "../render/html";
import { escapeHtml } from "../render/types";
import { walkRoot, type MissingImageReport, type WalkContext } from "../render/walk";
import type { ImageResolver } from "../images/resolve";
import { buildPageCss, DEFAULT_PDF_SETTINGS, type PdfSettings } from "./options";

export interface RenderHtmlResult {
  html: string;
  missing: MissingImageReport[];
}

/** 只渲染正文块：打印文档与预览弹窗共用，避免预览另写一套遍历 */
export async function renderBlocks(
  root: Root,
  resolver: ImageResolver,
  table?: { markdown: string; defaults: import("../../table-plus/export-meta").TablePlusDefaults },
): Promise<{ blocks: string[]; missing: MissingImageReport[] }> {
  const missing: MissingImageReport[] = [];
  const ctx: WalkContext = {
    resolver,
    markdown: table?.markdown,
    tableDefaults: table?.defaults,
    // Chromium 能渲染全部已识别格式（含 WebP/SVG），不做能力过滤
    onMissing: (report) => missing.push(report),
  };
  const renderer = createHtmlRenderer({
    imageSrc: dataUri,
    missingClass: "pdf-missing",
    underlineClass: "pdf-underline",
    centerClass: "pdf-center",
  });
  const blocks = await walkRoot<string, string>(root, ctx, renderer);
  return { blocks, missing };
}

export async function renderHtml(
  root: Root,
  resolver: ImageResolver,
  title: string,
  settings: PdfSettings = DEFAULT_PDF_SETTINGS,
  table?: { markdown: string; defaults: import("../../table-plus/export-meta").TablePlusDefaults },
): Promise<RenderHtmlResult> {
  const { blocks, missing } = await renderBlocks(root, resolver, table);
  return { html: buildHtmlDocument(blocks, title, settings), missing };
}

/** 把正文块拼成完整打印文档；单篇与多篇合并导出共用 */
export function buildHtmlDocument(
  blocks: string[],
  title: string,
  settings: PdfSettings = DEFAULT_PDF_SETTINGS,
): string {
  return [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8" />',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${buildPageCss(settings)}\n${PDF_CSS}</style>`,
    "</head><body>",
    blocks.join("\n") || "<p>（空笔记）</p>",
    "</body></html>",
  ].join("\n");
}

/* ============================ 图片地址 ============================ */

/** PDF 把图片内嵌成 data URI（Chromium 能渲染全部已识别格式，含 WebP/SVG） */
function dataUri(image: ResolvedInlineImage): string {
  const fmt = String(image.meta.format);
  const mime = fmt === "svg" ? "svg+xml" : fmt === "jpg" ? "jpeg" : fmt;
  return `data:image/${mime};base64,${Buffer.from(image.bytes).toString("base64")}`;
}

/* ============================ 样式 ============================ */

/** 打印样式：打印文档直接内联，预览弹窗注入 Shadow DOM 复用同一份 */
export const PDF_CSS = `
* { box-sizing: border-box; }
body, .obplugin-pdf-page { margin: 0; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; font-size: 10.5pt; line-height: 1.65; color: #1a1a1a; }
h1, h2, h3, h4, h5, h6 { font-weight: 600; color: #1a1a1a; margin: 1.2em 0 0.5em; page-break-after: avoid; }
h1 { font-size: 18pt; margin-top: 0; }
h2 { font-size: 16pt; }
h3 { font-size: 14pt; }
h4 { font-size: 12pt; }
h5 { font-size: 11pt; }
h6 { font-size: 10.5pt; }
p { margin: 0.5em 0; }
ul, ol { margin: 0.5em 0; padding-left: 1.6em; }
li { margin: 0.2em 0; }
blockquote { margin: 0.6em 0; padding: 0.2em 0 0.2em 1em; border-left: 3px solid #d0d0d0; color: #444; }
pre { background: #f5f5f5; border-radius: 4px; padding: 10px 12px; white-space: pre-wrap; word-break: break-word; font-family: Consolas, "Courier New", monospace; font-size: 9pt; line-height: 1.5; page-break-inside: avoid; }
code { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; background: #f2f2f2; padding: 0 3px; border-radius: 3px; }
pre code { background: none; padding: 0; font-size: 9pt; }
table { width: 100%; border-collapse: collapse; margin: 0.8em 0; page-break-inside: auto; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; }
th, td { border: 1px solid #999; padding: 5px 8px; text-align: left; vertical-align: top; }
th { background: #efefef; font-weight: 600; }
/* table-plus：与阅读视图同名 class；颜色/对齐已内联，这里只管结构与密度 */
.obplugin-export-table.tp-zebra tbody tr:nth-child(even) td { background-color: #f6f6f6; }
.obplugin-export-table.tp-compact th, .obplugin-export-table.tp-compact td { padding: 2px 6px; }
.obplugin-export-table.tp-three-line { border-top: 1.5px solid #333; border-bottom: 1.5px solid #333; }
.obplugin-export-table.tp-three-line th { border: none; border-bottom: 1px solid #333; background: transparent; }
.obplugin-export-table.tp-three-line td { border: none; }
.obplugin-export-table.tp-freeze th:first-child, .obplugin-export-table.tp-freeze td:first-child { border-left: 1px solid #999; }
img { max-width: 100%; height: auto; }
mark { background: #fff3a3; color: inherit; padding: 0 1px; }
.pdf-center { text-align: center; }
.pdf-underline { text-decoration: underline; }
.pdf-missing { color: #c00000; font-weight: 600; }
hr { border: none; border-top: 1px solid #ccc; margin: 1.2em 0; }
/* 多篇合并导出：每篇笔记从新页开始，书签仍由各自标题生成 */
.pdf-chapter + .pdf-chapter { break-before: page; page-break-before: always; }
`;
