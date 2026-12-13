/**
 * 【HTML 单文件导出】
 *
 * 把一篇笔记（整行 `![[笔记]]` 已在导出流水线里内联）渲染成一个自包含的 .html：
 * - 图片 / 本地资源全部转成 data URI，CSS 内联，不依赖外部文件；
 * - 标题带可读锚点，`[[#标题]]` / `[[本篇#标题]]` 变成可点击的页内跳转；
 * - 手写 HTML 原样保留（先消毒），渲染后再扫一遍 `src` / `url(...)` 补漏；
 * - 输出 title / description / author / og:* 元数据，支持深浅色与打印。
 *
 * 不生成目录 / 搜索 / 主题切换这些站点能力，保持单文件分享的简单可靠。
 */
import { TFile, type App } from "obsidian";
import type { Root } from "mdast";
import { createHtmlRenderer } from "../render/html";
import { imageDataUri } from "../render/image";
import { escapeHtml } from "../../../core/escape";
import { walkRoot, type MissingImageReport, type WalkContext } from "../render/walk";
import { buildHeadingAnchors, headingAnchorKey, type HeadingAnchorPlan } from "../render/anchors";
import type { ImageResolver } from "../images/resolve";
import { parseWikiUrl } from "../markdown/wiki-link";
import { resolveNoteFile } from "../epub/links";
import { bytesToBase64, inlineHtmlAssets } from "./inline-assets";
import { sanitizeRawHtml } from "./sanitize";

export interface HtmlDocumentMeta {
  title: string;
  author?: string;
  description?: string;
  /** front matter 里的封面图（wiki 链接或路径），解析不到就忽略 */
  cover?: string;
  language?: string;
}

export interface HtmlBuildResult {
  html: string;
  missing: MissingImageReport[];
}

export interface HtmlBuildOptions {
  meta: HtmlDocumentMeta;
  /** 原始 Markdown 与表格增强默认值（与 PDF / EPUB 共用同一套解析） */
  table?: { markdown: string; defaults: import("../../table-plus/export-meta").TablePlusDefaults };
}

/** 扩展名 → MIME（只列单文件导出里值得内联的几类） */
const MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

/** 渲染单篇笔记为完整 HTML 文档 */
export async function buildSingleFileHtml(
  app: App,
  file: TFile,
  tree: Root,
  resolver: ImageResolver,
  options: HtmlBuildOptions,
): Promise<HtmlBuildResult> {
  const anchors = buildHeadingAnchors(tree);
  const missing: MissingImageReport[] = [];
  let headingIndex = 0;

  const renderer = createHtmlRenderer({
    imageSrc: imageDataUri,
    missingClass: "obplugin-html-missing",
    underlineClass: "obplugin-html-underline",
    centerClass: "obplugin-html-center",
    heading: (depth, content) => {
      const id = anchors.ids[headingIndex] ?? `section-${headingIndex + 1}`;
      headingIndex += 1;
      return `<h${depth} id="${escapeHtml(id)}">${content}<a class="obplugin-html-anchor" href="#${escapeHtml(id)}" aria-label="链接到此标题">#</a></h${depth}>`;
    },
    link: (href, content) => `<a href="${escapeHtml(href)}">${content}</a>`,
    rawHtml: sanitizeRawHtml,
  });

  const ctx: WalkContext = {
    resolver,
    markdown: options.table?.markdown,
    tableDefaults: options.table?.defaults,
    onMissing: (report) => missing.push(report),
    resolveLink: (url) => resolveHtmlLink(app, file, anchors, url),
  };

  const blocks = await walkRoot<string, string>(tree, ctx, renderer);
  const body = blocks.join("\n") || "<p>（空笔记）</p>";

  // 渲染后再扫一遍：手写 HTML 的 <img src>、<style> 里的 url(...) 都要内联
  const inlined = await inlineHtmlAssets(body, (url) => readVaultAsset(app, file, url));
  missing.push(
    ...inlined.missing.map((linkpath) => ({ linkpath, reason: "HTML 中的本地资源无法读取" })),
  );

  const cover = await resolveCover(resolver, options.meta.cover);
  return {
    html: renderHtmlDocument(inlined.html, options.meta, cover),
    missing,
  };
}

/** 解析内部链接：仅支持「本篇」的标题锚点；指向其他笔记时退回纯文字（单文件无多页） */
function resolveHtmlLink(
  app: App,
  file: TFile,
  anchors: HeadingAnchorPlan,
  url: string,
): string | null {
  if (/^(https?:|mailto:|tel:)/i.test(url)) return url;

  // Markdown 页内链接 [文字](#标题)
  if (url.startsWith("#")) {
    const id = anchors.byText.get(headingAnchorKey(safeDecode(url.slice(1))));
    return id ? `#${id}` : null;
  }

  const wiki = parseWikiUrl(url);
  if (!wiki) return null;

  const target = wiki.note ? resolveNoteFile(app, wiki.note, file.path) : file;
  if (!target || target.path !== file.path) return null;
  if (!wiki.heading) return "#";

  const id = anchors.byText.get(headingAnchorKey(wiki.heading));
  return id ? `#${id}` : null;
}

function safeDecode(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 读取 Vault 内的本地资源并转成 data URI；读不到返回 null */
async function readVaultAsset(app: App, file: TFile, url: string): Promise<string | null> {
  const cleaned = url.replace(/^\.?\//, "");
  const target =
    app.metadataCache.getFirstLinkpathDest(cleaned, file.path) ??
    app.vault.getAbstractFileByPath(cleaned);
  if (!(target instanceof TFile)) return null;

  const mime = MIME_TYPES[target.extension.toLowerCase()];
  if (!mime) return null;

  const bytes = new Uint8Array(await app.vault.readBinary(target));
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

/** 封面：front matter 里写了 cover / image 时尝试内联成 og:image */
async function resolveCover(resolver: ImageResolver, cover?: string): Promise<string | null> {
  const raw = String(cover ?? "").trim();
  if (!raw) return null;
  const cleaned = raw
    .replace(/^!?\[\[|\]\]$/g, "")
    .split("|")[0]
    .split("#")[0]
    .trim();
  if (!cleaned) return null;

  const lookup = await resolver.resolve(cleaned);
  if (!lookup.image) return null;
  return imageDataUri({
    ref: { linkpath: cleaned, displayName: cleaned },
    bytes: lookup.image.bytes,
    meta: lookup.image.meta,
  });
}

/* ============================ 文档外壳 ============================ */

function renderHtmlDocument(body: string, meta: HtmlDocumentMeta, cover: string | null): string {
  const title = meta.title || "未命名笔记";
  const description = meta.description?.trim() || snippetOf(body);
  const language = meta.language || "zh-CN";

  const tags = [
    `<title>${escapeHtml(title)}</title>`,
    description ? `<meta name="description" content="${escapeHtml(description)}" />` : "",
    meta.author ? `<meta name="author" content="${escapeHtml(meta.author)}" />` : "",
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    description ? `<meta property="og:description" content="${escapeHtml(description)}" />` : "",
    `<meta property="og:type" content="article" />`,
    cover ? `<meta property="og:image" content="${escapeHtml(cover)}" />` : "",
  ]
    .filter(Boolean)
    .join("\n    ");

  return `<!doctype html>
<html lang="${escapeHtml(language)}">
<head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    ${tags}
    <style>${DOCUMENT_CSS}</style>
</head>
<body>
<main class="obplugin-html">
${body}
</main>
</body>
</html>`;
}

/** 正文纯文本摘要（去掉标签、折叠空白，截到 140 字） */
function snippetOf(html: string): string {
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

const DOCUMENT_CSS = `
:root {
  color-scheme: light dark;
  --html-bg: #ffffff;
  --html-fg: #1f2328;
  --html-muted: #59636e;
  --html-border: #d8dee4;
  --html-accent: #0969da;
  --html-code-bg: #f6f8fa;
  --html-quote: #d0d7de;
}
@media (prefers-color-scheme: dark) {
  :root {
    --html-bg: #0d1117;
    --html-fg: #e6edf3;
    --html-muted: #9198a1;
    --html-border: #30363d;
    --html-accent: #4493f8;
    --html-code-bg: #161b22;
    --html-quote: #3d444d;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--html-bg); }
body {
  color: var(--html-fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 16px;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
  overflow-wrap: break-word;
}
.obplugin-html {
  max-width: 780px;
  margin: 0 auto;
  padding: 48px 24px 80px;
}
.obplugin-html h1, .obplugin-html h2, .obplugin-html h3,
.obplugin-html h4, .obplugin-html h5, .obplugin-html h6 {
  position: relative;
  margin: 1.6em 0 0.6em;
  line-height: 1.35;
  font-weight: 650;
}
.obplugin-html h1 { font-size: 2em; margin-top: 0; padding-bottom: 0.3em; border-bottom: 1px solid var(--html-border); }
.obplugin-html h2 { font-size: 1.5em; padding-bottom: 0.25em; border-bottom: 1px solid var(--html-border); }
.obplugin-html h3 { font-size: 1.25em; }
.obplugin-html h4 { font-size: 1.1em; }
.obplugin-html h5, .obplugin-html h6 { font-size: 1em; color: var(--html-muted); }
.obplugin-html-anchor {
  margin-left: 0.4em;
  color: var(--html-muted);
  text-decoration: none;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.obplugin-html :is(h1, h2, h3, h4, h5, h6):hover .obplugin-html-anchor { opacity: 1; }
.obplugin-html p { margin: 0.8em 0; }
.obplugin-html a { color: var(--html-accent); text-decoration: none; }
.obplugin-html a:hover { text-decoration: underline; }
.obplugin-html-underline { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; }
.obplugin-html mark { background: #fff8c5; color: inherit; padding: 0 2px; border-radius: 2px; }
@media (prefers-color-scheme: dark) {
  .obplugin-html mark { background: #4d3d00; }
}
.obplugin-html ul, .obplugin-html ol { padding-left: 1.6em; margin: 0.8em 0; }
.obplugin-html li { margin: 0.25em 0; }
.obplugin-html blockquote {
  margin: 1em 0;
  padding: 0.2em 1em;
  color: var(--html-muted);
  border-left: 3px solid var(--html-quote);
}
.obplugin-html code {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.88em;
  background: var(--html-code-bg);
  padding: 0.15em 0.4em;
  border-radius: 4px;
}
.obplugin-html pre {
  background: var(--html-code-bg);
  padding: 14px 16px;
  border-radius: 6px;
  overflow-x: auto;
  line-height: 1.55;
}
.obplugin-html pre code { background: none; padding: 0; font-size: 0.86em; }
.obplugin-html hr { border: none; border-top: 1px solid var(--html-border); margin: 2em 0; }
.obplugin-html img,
.obplugin-html video,
.obplugin-html svg { max-width: 100%; height: auto; border-radius: 4px; }
.obplugin-html-center { text-align: center; }
.obplugin-html iframe { max-width: 100%; border: 0; }
.obplugin-html table {
  border-collapse: collapse;
  width: 100%;
  margin: 1em 0;
  font-size: 0.94em;
  display: block;
  overflow-x: auto;
}
.obplugin-html th, .obplugin-html td {
  border: 1px solid var(--html-border);
  padding: 6px 10px;
  text-align: left;
  vertical-align: top;
}
.obplugin-html thead th { background: var(--html-code-bg); }
.obplugin-html .tp-zebra tbody tr:nth-child(even) { background: var(--html-code-bg); }
.obplugin-html .tp-compact td, .obplugin-html .tp-compact th { padding: 3px 8px; }
.obplugin-html .tp-three-line th, .obplugin-html .tp-three-line td { border: none; border-bottom: 1px solid var(--html-border); }
.obplugin-html .tp-three-line thead th { border-top: 1px solid var(--html-border); border-bottom: 1px solid var(--html-border); }
.obplugin-html-missing {
  color: #cf222e;
  background: rgba(207, 34, 46, 0.08);
  padding: 0 4px;
  border-radius: 3px;
}
.obplugin-html details { margin: 0.8em 0; padding: 0.4em 0.8em; border: 1px solid var(--html-border); border-radius: 6px; }
.obplugin-html summary { cursor: pointer; font-weight: 600; }
.obplugin-html .frontmatter { display: none; }
@media print {
  :root { --html-bg: #fff; --html-fg: #000; }
  body { font-size: 11pt; }
  .obplugin-html { max-width: none; padding: 0; }
  .obplugin-html-anchor { display: none; }
  .obplugin-html a { color: inherit; text-decoration: underline; }
  .obplugin-html pre, .obplugin-html table { break-inside: avoid; }
  .obplugin-html h1, .obplugin-html h2, .obplugin-html h3 { break-after: avoid; }
}
`;
