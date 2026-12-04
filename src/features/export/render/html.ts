/**
 * PDF / EPUB 共用的 HTML 渲染器。
 *
 * 节点分派仍由 render/walk.ts 统一负责；这里只把语义事件翻成 HTML 标签。
 * 两个后端的差异（图片 src、缺失/下划线/居中 class、标题锚点）通过配置注入，
 * 避免 `renderTable` / `wrapText` / 列表分派在 pdf 与 epub 各写一份。
 */
import type { ResolvedInlineImage } from "./image";
import { escapeHtml, type InlineFormat } from "./types";
import type { Renderer, TableRowModel } from "./walk";

export interface HtmlRendererConfig {
  /** 图片地址：PDF 用 data URI，EPUB 用相对路径 */
  imageSrc: (image: ResolvedInlineImage) => string;
  missingClass: string;
  underlineClass: string;
  centerClass: string;
  /** 自定义标题标签（EPUB 需要插入锚点 id 并登记目录），默认 <hN> */
  heading?: (depth: number, content: string) => string;
}

/** wiki 语法 |300 / |300x200 的显式尺寸，其余交给 CSS max-width */
export function imageSizeAttrs(ref: ResolvedInlineImage["ref"]): string {
  if (!ref.width && !ref.height) return "";
  return `${ref.width ? ` width="${ref.width}"` : ""}${ref.height ? ` height="${ref.height}"` : ""}`;
}

export function wrapHtmlText(text: string, format: InlineFormat, underlineClass: string): string {
  if (!text) return "";
  let out = escapeHtml(text);
  if (format.highlight) out = `<mark>${out}</mark>`;
  if (format.underline) out = `<span class="${underlineClass}">${out}</span>`;
  if (format.strike) out = `<s>${out}</s>`;
  if (format.italics) out = `<em>${out}</em>`;
  if (format.bold) out = `<strong>${out}</strong>`;
  return out;
}

export function renderHtmlTable(rows: TableRowModel<string>[]): string {
  const html = rows
    .map((row) => {
      const tag = row.header ? "th" : "td";
      const cells = row.cells.map((inline) => `<${tag}>${inline.join("")}</${tag}>`).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  return `<table>${html}</table>`;
}

export function createHtmlRenderer(config: HtmlRendererConfig): Renderer<string, string> {
  return {
    /* ---------- 行内 ---------- */
    text: (value, format) => wrapHtmlText(value, format, config.underlineClass),
    inlineCode: (value) => `<code>${escapeHtml(value)}</code>`,
    lineBreak: () => "<br />",
    image: (image) =>
      `<img src="${config.imageSrc(image)}"${imageSizeAttrs(image.ref)} alt="${escapeHtml(image.ref.displayName)}" />`,
    missing: (label) => `<span class="${config.missingClass}">${escapeHtml(label)}</span>`,

    /* ---------- 块级 ---------- */
    heading: (depth, inline) => [
      config.heading
        ? config.heading(depth, inline.join(""))
        : `<h${depth}>${inline.join("")}</h${depth}>`,
    ],
    paragraph: (inline, options) => [
      options.onlyImage
        ? `<p class="${config.centerClass}">${inline.join("")}</p>`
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
    table: (rows) => [renderHtmlTable(rows)],
    fallbackText: (text) => [`<p>${escapeHtml(text)}</p>`],
  };
}
