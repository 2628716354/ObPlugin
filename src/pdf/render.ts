/**
 * 【PDF 渲染后端】
 * 把共享遍历层产出的语义事件转成打印用 HTML（图片内嵌为 data URI）。
 * 节点分派、行内格式、列表/表格结构与 DOCX 后端共用 render/walk.ts。
 * 不读写文件；打印成 PDF 见 pdf/export.ts。
 */
import type { Root } from "mdast";
import type { ImageResolver } from "../images/resolve";
import type { ResolvedInlineImage } from "../render/image";
import { escapeHtml, type InlineFormat } from "../render/types";
import {
  walkRoot,
  type MissingImageReport,
  type Renderer,
  type TableRowModel,
  type WalkContext,
} from "../render/walk";

export interface RenderHtmlResult {
  html: string;
  missing: MissingImageReport[];
}

export async function renderHtml(
  root: Root,
  resolver: ImageResolver,
  title: string,
): Promise<RenderHtmlResult> {
  const missing: MissingImageReport[] = [];
  const ctx: WalkContext = {
    resolver,
    // Chromium 能渲染全部已识别格式（含 WebP/SVG），不做能力过滤
    onMissing: (report) => missing.push(report),
  };
  const blocks = await walkRoot<string, string>(root, ctx, createPdfRenderer());

  const html = [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8" />',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${PRINT_CSS}</style>`,
    "</head><body>",
    blocks.join("\n") || "<p>（空笔记）</p>",
    "</body></html>",
  ].join("\n");

  return { html, missing };
}

/* ============================ Renderer 实现 ============================ */

function createPdfRenderer(): Renderer<string, string> {
  return {
    /* ---------- 行内 ---------- */
    text: (value, format) => wrapText(value, format),
    inlineCode: (value) => `<code>${escapeHtml(value)}</code>`,
    lineBreak: () => "<br />",
    image: (image) => renderImage(image),
    missing: (label) => `<span class="pdf-missing">${escapeHtml(label)}</span>`,

    /* ---------- 块级 ---------- */
    heading: (depth, inline) => [`<h${depth}>${inline.join("")}</h${depth}>`],
    paragraph: (inline, options) => [
      options.onlyImage
        ? `<p class="pdf-center">${inline.join("")}</p>`
        : `<p>${inline.join("")}</p>`,
    ],
    code: (value) => [`<pre><code>${escapeHtml(value)}</code></pre>`],
    thematicBreak: () => ["<hr />"],
    blockquote: (children) => [`<blockquote>${children.join("\n")}</blockquote>`],
    list: (items, meta) => {
      const tag = meta.ordered ? "ol" : "ul";
      const start = meta.ordered && meta.start !== 1 ? ` start="${meta.start}"` : "";
      const body = items
        .map((item) => {
          // 编号由 ul/ol 负责，任务列表的复选框需在此补 ☑/☐
          const checkbox = item.checked === undefined ? "" : item.checked ? "☑ " : "☐ ";
          return `<li>${checkbox}${item.blocks.join("\n")}</li>`;
        })
        .join("\n");
      return [`<${tag}${start}>${body}</${tag}>`];
    },
    table: (rows) => [renderTable(rows)],
    fallbackText: (text) => [`<p>${escapeHtml(text)}</p>`],
  };
}

function renderTable(rows: TableRowModel<string>[]): string {
  const html = rows
    .map((row) => {
      const tag = row.header ? "th" : "td";
      const cells = row.cells.map((inline) => `<${tag}>${inline.join("")}</${tag}>`).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  return `<table>${html}</table>`;
}

function wrapText(text: string, format: InlineFormat): string {
  if (!text) return "";
  let out = escapeHtml(text);
  if (format.highlight) out = `<mark>${out}</mark>`;
  if (format.underline) out = `<span class="pdf-underline">${out}</span>`;
  if (format.strike) out = `<s>${out}</s>`;
  if (format.italics) out = `<em>${out}</em>`;
  if (format.bold) out = `<strong>${out}</strong>`;
  return out;
}

function renderImage(image: ResolvedInlineImage): string {
  const { ref, meta, bytes } = image;
  const fmt = String(meta.format);
  const mime = fmt === "svg" ? "svg+xml" : fmt === "jpg" ? "jpeg" : fmt;
  const base64 = Buffer.from(bytes).toString("base64");
  const size = ref.width || ref.height
    ? `${ref.width ? ` width="${ref.width}"` : ""}${ref.height ? ` height="${ref.height}"` : ""}`
    : "";

  return `<img src="data:image/${mime};base64,${base64}"${size} alt="${escapeHtml(ref.displayName)}" />`;
}

/* ============================ 样式 ============================ */

const PRINT_CSS = `
@page { size: A4; margin: 20mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; font-size: 10.5pt; line-height: 1.65; color: #1a1a1a; }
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
table { width: 100%; border-collapse: collapse; margin: 0.8em 0; page-break-inside: avoid; }
th, td { border: 1px solid #999; padding: 5px 8px; text-align: left; vertical-align: top; }
th { background: #efefef; font-weight: 600; }
img { max-width: 100%; height: auto; }
mark { background: #fff3a3; color: inherit; padding: 0 1px; }
.pdf-center { text-align: center; }
.pdf-underline { text-decoration: underline; }
.pdf-missing { color: #c00000; font-weight: 600; }
hr { border: none; border-top: 1px solid #ccc; margin: 1.2em 0; }
`;
