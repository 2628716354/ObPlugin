/**
 * 【PDF 渲染层】
 * 把 mdast 转成独立 HTML：图片内嵌为 data URI，样式内联，
 * 然后交给隐藏窗口打印成 PDF（见 pdf/export.ts）。本层不读写文件。
 */
import type { Root } from "mdast";
import type { ImageResolver } from "../images/resolve";

type MdNode = any;

export async function renderHtml(root: Root, resolver: ImageResolver, title: string): Promise<string> {
  const blocks: string[] = [];
  for (const node of root.children as MdNode[]) {
    blocks.push(await renderBlock(node, resolver));
  }

  return [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8" />',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${PRINT_CSS}</style>`,
    "</head><body>",
    blocks.join("\n") || "<p>（空笔记）</p>",
    "</body></html>",
  ].join("\n");
}

/* ============================ 块级 ============================ */

async function renderBlock(node: MdNode, resolver: ImageResolver): Promise<string> {
  switch (node.type) {
    case "heading": {
      const depth = Math.min(Math.max(Number(node.depth) || 1, 1), 6);
      return `<h${depth}>${await renderInline(node.children ?? [], resolver, {})}</h${depth}>`;
    }

    case "paragraph": {
      const onlyImage =
        (node.children ?? []).length === 1 &&
        ["image", "wikiImage"].includes(node.children[0]?.type);
      const html = await renderInline(node.children ?? [], resolver, {});
      return onlyImage ? `<p class="pdf-center">${html}</p>` : `<p>${html}</p>`;
    }

    case "list":
      return renderList(node, resolver);

    case "table":
      return renderTable(node, resolver);

    case "blockquote": {
      const inner: string[] = [];
      for (const child of node.children ?? []) {
        inner.push(await renderBlock(child, resolver));
      }
      return `<blockquote>${inner.join("\n")}</blockquote>`;
    }

    case "code":
      return `<pre><code>${escapeHtml(String(node.value ?? ""))}</code></pre>`;

    case "thematicBreak":
      return "<hr />";

    // 前置元数据、链接定义、脚注定义、内嵌 HTML 不进入 PDF 正文
    case "yaml":
    case "definition":
    case "footnoteDefinition":
    case "html":
      return "";

    default: {
      const text = node.value;
      if (typeof text === "string" && text.trim()) return `<p>${escapeHtml(text)}</p>`;
      if (Array.isArray(node.children)) {
        const inner: string[] = [];
        for (const child of node.children) inner.push(await renderBlock(child, resolver));
        return inner.join("\n");
      }
      return "";
    }
  }
}

async function renderList(node: MdNode, resolver: ImageResolver): Promise<string> {
  const tag = node.ordered ? "ol" : "ul";
  const start = node.ordered && typeof node.start === "number" && node.start !== 1 ? ` start="${node.start}"` : "";
  const items: string[] = [];

  for (const item of node.children ?? []) {
    const parts: string[] = [];
    for (const child of item.children ?? []) {
      if (child.type === "list") {
        parts.push(await renderList(child, resolver));
      } else if (child.type === "paragraph") {
        parts.push(await renderInline(child.children ?? [], resolver, {}));
      } else {
        parts.push(await renderBlock(child, resolver));
      }
    }
    items.push(`<li>${parts.join("\n")}</li>`);
  }

  return `<${tag}${start}>${items.join("\n")}</${tag}>`;
}

async function renderTable(node: MdNode, resolver: ImageResolver): Promise<string> {
  const rows: string[] = [];

  for (let rowIndex = 0; rowIndex < (node.children ?? []).length; rowIndex++) {
    const row = node.children[rowIndex];
    const tag = rowIndex === 0 ? "th" : "td";
    const cells: string[] = [];

    for (const cell of row.children ?? []) {
      const parts: string[] = [];
      for (const block of cell.children ?? []) {
        if (block.type === "paragraph") {
          parts.push(await renderInline(block.children ?? [], resolver, {}));
        } else {
          parts.push(await renderBlock(block, resolver));
        }
      }
      cells.push(`<${tag}>${parts.join("<br />")}</${tag}>`);
    }

    rows.push(`<tr>${cells.join("")}</tr>`);
  }

  return `<table>${rows.join("")}</table>`;
}

/* ============================ 行内 ============================ */

interface InlineFormat {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  underline?: boolean;
  code?: boolean;
}

async function renderInline(nodes: MdNode[], resolver: ImageResolver, format: InlineFormat): Promise<string> {
  const out: string[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out.push(wrapText(String(node.value ?? ""), format));
        break;
      case "strong":
        out.push(await renderInline(node.children ?? [], resolver, { ...format, bold: true }));
        break;
      case "emphasis":
        out.push(await renderInline(node.children ?? [], resolver, { ...format, italics: true }));
        break;
      case "delete":
        out.push(await renderInline(node.children ?? [], resolver, { ...format, strike: true }));
        break;
      case "inlineCode":
        out.push(`<code>${escapeHtml(String(node.value ?? ""))}</code>`);
        break;
      case "link":
        // PDF 里不保留可点击链接，只保留下划线样式
        out.push(await renderInline(node.children ?? [], resolver, { ...format, underline: true }));
        break;
      case "break":
        out.push("<br />");
        break;
      case "image":
      case "wikiImage":
        out.push(await renderImage(node, resolver));
        break;
      case "html":
        break;
      default:
        if (typeof node.value === "string" && node.value) {
          out.push(wrapText(node.value, format));
        } else if (Array.isArray(node.children)) {
          out.push(await renderInline(node.children, resolver, format));
        }
        break;
    }
  }

  return out.join("");
}

function wrapText(text: string, format: InlineFormat): string {
  if (!text) return "";
  let out = escapeHtml(text);
  if (format.underline) out = `<span class="pdf-underline">${out}</span>`;
  if (format.strike) out = `<s>${out}</s>`;
  if (format.italics) out = `<em>${out}</em>`;
  if (format.bold) out = `<strong>${out}</strong>`;
  return out;
}

async function renderImage(node: MdNode, resolver: ImageResolver): Promise<string> {
  const isWiki = node.type === "wikiImage";
  const linkpath: string = isWiki ? String(node.linkpath ?? "") : String(node.url ?? "");
  const displayName = shortName(linkpath) || "空图片路径";

  if (!linkpath) return missingHtml(displayName);

  const lookup = await resolver.resolve(linkpath);
  if (!lookup.image) return missingHtml(displayName);

  const { meta, bytes } = lookup.image;
  const fmt = String(meta.format);
  const mime = fmt === "svg" ? "svg+xml" : fmt === "jpg" ? "jpeg" : fmt;
  const base64 = Buffer.from(bytes).toString("base64");
  const size =
    isWiki && (node.width || node.height)
      ? `${node.width ? ` width="${Number(node.width)}"` : ""}${node.height ? ` height="${Number(node.height)}"` : ""}`
      : "";

  return `<img src="data:image/${mime};base64,${base64}"${size} alt="${escapeHtml(displayName)}" />`;
}

function missingHtml(name: string): string {
  return `<span class="pdf-missing">【图片缺失：${escapeHtml(name)}】</span>`;
}

/* ============================ 样式与小工具 ============================ */

const PRINT_CSS = `
@page { size: A4; margin: 20mm; }
* { box-sizing: border-box; }
body { margin: 0; width: 642.52px; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; font-size: 10.5pt; line-height: 1.65; color: #1a1a1a; }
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
.pdf-center { text-align: center; }
.pdf-underline { text-decoration: underline; }
.pdf-missing { color: #c00000; font-weight: 600; }
hr { border: none; border-top: 1px solid #ccc; margin: 1.2em 0; }
`;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortName(path: string): string {
  const clean = path.split("#")[0].split("?")[0];
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return index >= 0 ? clean.slice(index + 1) : clean;
}
