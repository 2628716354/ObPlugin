/**
 * PDF / EPUB 共用的 HTML 渲染器。
 *
 * 节点分派仍由 render/walk.ts 统一负责；这里只把语义事件翻成 HTML 标签。
 * 两个后端的差异（图片 src、缺失/下划线/居中 class、标题锚点）通过配置注入，
 * 避免 `renderTable` / `wrapText` / 列表分派在 pdf 与 epub 各写一份。
 */
import type { ResolvedInlineImage } from "./image";
import { escapeHtml } from "../../../core/escape";
import { type InlineFormat } from "./types";
import type { Renderer, TableRowModel } from "./walk";
import { cellPresentation, colWidthStyle, type TableViewModel } from "../../table-plus/core/style";
import { exportBg, exportFg } from "../../table-plus/export-meta";

export interface HtmlRendererConfig {
  /** 图片地址：PDF 用 data URI，EPUB 用相对路径 */
  imageSrc: (image: ResolvedInlineImage) => string;
  missingClass: string;
  underlineClass: string;
  centerClass: string;
  /** 自定义标题标签（EPUB 需要插入锚点 id 并登记目录），默认 <hN> */
  heading?: (depth: number, content: string) => string;
  /** 可点击链接（HTML / EPUB）；不传则链接退化为下划线文字（PDF / DOCX） */
  link?: (href: string, content: string) => string;
  /** 原样输出 HTML（调用方负责消毒，如 HTML 导出）；不传则只取可见文本 */
  rawHtml?: (raw: string) => string;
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

export function renderHtmlTable(rows: TableRowModel<string>[], view?: TableViewModel): string {
  const classes = ["obplugin-export-table"];
  if (view) {
    if (view.zebra) classes.push("tp-zebra");
    if (view.compact) classes.push("tp-compact");
    if (view.threeLine) classes.push("tp-three-line");
    if (view.sticky) classes.push("tp-sticky");
    if (view.freeze) classes.push("tp-freeze");
  }
  const colgroup = view?.widths.some((width) => width !== null)
    ? `<colgroup>${view.widths
        .map((width) => {
          const style = colWidthStyle(width);
          return `<col${style ? ` style="${style}"` : ""} />`;
        })
        .join("")}</colgroup>`
    : "";

  const html = rows
    .map((row, rowIndex) => {
      const tag = row.header ? "th" : "td";
      const cells = row.cells
        .map((inline, columnIndex) => {
          const presentation = view ? cellPresentation(view, rowIndex, columnIndex) : null;
          const styles = [
            presentation?.style ?? "",
            presentation?.bg ? `background-color:${exportBg(presentation.bg)}` : "",
            presentation?.fg ? `color:${exportFg(presentation.fg)}` : "",
          ].filter(Boolean);
          const styleAttr = styles.length > 0 ? ` style="${styles.join(";")}"` : "";
          return `<${tag}${styleAttr}>${inline.join("")}</${tag}>`;
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  // 显式 thead/tbody：Chromium 打印时才会在每页重复表头，EPUB 阅读器也能正确区分
  const headerRow = rows[0]?.header ? html.slice(0, html.indexOf("</tr>") + 5) : "";
  const bodyRows = rows[0]?.header ? html.slice(headerRow.length) : html;
  return `<table class="${classes.join(" ")}">${colgroup}${
    headerRow ? `<thead>${headerRow}</thead>` : ""
  }<tbody>${bodyRows}</tbody></table>`;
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
    ...(config.link
      ? {
          link: (href: string, content: string[], _format: InlineFormat) =>
            `<a href="${escapeHtml(href)}">${content.join("")}</a>`,
        }
      : {}),
    ...(config.rawHtml
      ? {
          rawHtml: (raw: string) => config.rawHtml!(raw),
        }
      : {}),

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
    table: (rows, view) => [renderHtmlTable(rows, view)],
    fallbackText: (text) => [`<p>${escapeHtml(text)}</p>`],
    ...(config.rawHtml
      ? {
          rawBlock: (raw: string) => [config.rawHtml!(raw)],
        }
      : {}),
  };
}
