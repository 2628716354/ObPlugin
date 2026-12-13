/**
 * 【EPUB 打包层】
 * 纯函数：把章节 XHTML、图片与目录结构组装成标准 EPUB 3 压缩包（Uint8Array）。
 * 不依赖 Obsidian / DOM，便于单元测试直接解包断言。
 *
 * 结构：
 *   mimetype（必须是第一个条目且不压缩）
 *   META-INF/container.xml
 *   OEBPS/content.opf / nav.xhtml / toc.ncx / style.css
 *   OEBPS/text/chapter-N.xhtml
 *   OEBPS/images/img-N-M.ext
 */
import { strToU8, zipSync, type Zippable } from "fflate";
import { escapeHtml } from "../../../core/escape";

export interface EpubHeadingEntry {
  depth: number;
  label: string;
  id: string;
}

export interface EpubChapter {
  /** 相对 OEBPS，如 text/chapter-1.xhtml */
  fileName: string;
  title: string;
  /** 章节 <body> 内部 HTML */
  body: string;
  headings: EpubHeadingEntry[];
}

export interface EpubImage {
  /** 相对 OEBPS，如 images/img-1-1.png */
  fileName: string;
  mediaType: string;
  bytes: Uint8Array;
}

export interface EpubPackageInput {
  title: string;
  language?: string;
  author?: string;
  chapters: EpubChapter[];
  images: EpubImage[];
  modified?: Date;
}

interface TocNode {
  label: string;
  href: string;
  children: TocNode[];
}

/** 组装 EPUB 3 包；返回可直接写入 .epub 的二进制 */
export function buildEpubPackage(input: EpubPackageInput): Uint8Array {
  const language = input.language || "zh-CN";
  const modified = (input.modified ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const identifier = `urn:uuid:${randomUuid()}`;
  const toc = buildToc(input.chapters);

  const files: Zippable = {
    // EPUB 规范：mimetype 必须是压缩包第一个条目，且不压缩（level 0）
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(CONTAINER_XML),
    "OEBPS/content.opf": strToU8(buildOpf(input, toc, identifier, language, modified)),
    "OEBPS/nav.xhtml": strToU8(buildNav(input.title, toc, language)),
    "OEBPS/toc.ncx": strToU8(buildNcx(input.title, toc, identifier)),
    "OEBPS/style.css": strToU8(STYLE_CSS),
  };

  for (const chapter of input.chapters) {
    files[`OEBPS/${chapter.fileName}`] = strToU8(
      buildChapterXhtml(input.title, chapter, language),
    );
  }
  for (const image of input.images) {
    files[`OEBPS/${image.fileName}`] = image.bytes;
  }

  return zipSync(files, { level: 6 });
}

/* ============================ 目录树 ============================ */

function buildToc(chapters: EpubChapter[]): TocNode[] {
  return chapters.map((chapter) => {
    const node: TocNode = { label: chapter.title, href: chapter.fileName, children: [] };
    // 按标题层级用栈建树：深度 <= 栈顶时先出栈，再挂到最近的父节点
    const stack: Array<{ depth: number; node: TocNode }> = [];
    for (const heading of chapter.headings) {
      const headingNode: TocNode = {
        label: heading.label,
        href: `${chapter.fileName}#${heading.id}`,
        children: [],
      };
      while (stack.length > 0 && stack[stack.length - 1].depth >= heading.depth) {
        stack.pop();
      }
      if (stack.length > 0) stack[stack.length - 1].node.children.push(headingNode);
      else node.children.push(headingNode);
      stack.push({ depth: heading.depth, node: headingNode });
    }
    return node;
  });
}

/* ============================ content.opf ============================ */

function buildOpf(
  input: EpubPackageInput,
  toc: TocNode[],
  identifier: string,
  language: string,
  modified: string,
): string {
  const manifest: string[] = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="style" href="style.css" media-type="text/css"/>',
  ];
  const spine: string[] = [];

  input.chapters.forEach((chapter, index) => {
    manifest.push(
      `<item id="ch${index + 1}" href="${escapeHtml(chapter.fileName)}" media-type="application/xhtml+xml"/>`,
    );
    spine.push(`<itemref idref="ch${index + 1}"/>`);
  });

  input.images.forEach((image, index) => {
    manifest.push(
      `<item id="img${index + 1}" href="${escapeHtml(image.fileName)}" media-type="${image.mediaType}"/>`,
    );
  });

  const creator = input.author ? `<dc:creator>${escapeHtml(input.author)}</dc:creator>` : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${identifier}</dc:identifier>
    <dc:title>${escapeHtml(input.title)}</dc:title>
    <dc:language>${escapeHtml(language)}</dc:language>
    ${creator}
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    ${manifest.join("\n    ")}
  </manifest>
  <spine toc="ncx">
    ${spine.join("\n    ")}
  </spine>
</package>`;
}

/* ============================ nav.xhtml（EPUB3 目录） ============================ */

function buildNav(title: string, toc: TocNode[], language: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeHtml(language)}" xml:lang="${escapeHtml(language)}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} - 目录</title>
  <link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    ${renderNavList(toc)}
  </nav>
</body>
</html>`;
}

function renderNavList(nodes: TocNode[]): string {
  if (nodes.length === 0) return "";
  const items = nodes
    .map((node) => {
      const children = renderNavList(node.children);
      return `<li><a href="${escapeHtml(node.href)}">${escapeHtml(node.label)}</a>${children}</li>`;
    })
    .join("\n");
  return `<ol>\n${items}\n</ol>`;
}

/* ============================ toc.ncx（兼容旧阅读器） ============================ */

function buildNcx(title: string, toc: TocNode[], identifier: string): string {
  let playOrder = 0;

  const renderPoints = (nodes: TocNode[], indent: string): string =>
    nodes
      .map((node) => {
        playOrder += 1;
        const order = playOrder;
        const children = renderPoints(node.children, `${indent}  `);
        return `${indent}<navPoint id="np${order}" playOrder="${order}">
${indent}  <navLabel><text>${escapeHtml(node.label)}</text></navLabel>
${indent}  <content src="${escapeHtml(node.href)}" />
${children ? `${children}\n` : ""}${indent}</navPoint>`;
      })
      .join("\n");

  const depth = Math.max(1, ...toc.map((node) => countDepth(node)));

  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${identifier}" />
    <meta name="dtb:depth" content="${depth}" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>${escapeHtml(title)}</text></docTitle>
  <navMap>
${renderPoints(toc, "    ")}
  </navMap>
</ncx>`;
}

function countDepth(node: TocNode): number {
  return 1 + Math.max(0, ...node.children.map((child) => countDepth(child)));
}

/* ============================ 章节 XHTML ============================ */

function buildChapterXhtml(bookTitle: string, chapter: EpubChapter, language: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeHtml(language)}" xml:lang="${escapeHtml(language)}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(chapter.title)} - ${escapeHtml(bookTitle)}</title>
  <link rel="stylesheet" type="text/css" href="../style.css" />
</head>
<body>
${chapter.body}
</body>
</html>`;
}

/* ============================ 常量 ============================ */

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`;

const STYLE_CSS = `
/* EPUB 正文样式：阅读器会覆盖部分设置，这里只保底 */
body {
  margin: 0 5%;
  font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif;
  font-size: 1em;
  line-height: 1.65;
  color: #1a1a1a;
}
h1, h2, h3, h4, h5, h6 { font-weight: 600; color: #1a1a1a; margin: 1.2em 0 0.5em; page-break-after: avoid; }
h1 { font-size: 1.6em; } h2 { font-size: 1.4em; } h3 { font-size: 1.25em; }
h4 { font-size: 1.1em; } h5 { font-size: 1em; } h6 { font-size: 0.95em; }
p { margin: 0.5em 0; }
ul, ol { margin: 0.5em 0; padding-left: 1.6em; }
li { margin: 0.2em 0; }
blockquote { margin: 0.6em 0; padding-left: 1em; border-left: 3px solid #d0d0d0; color: #444; }
pre { background: #f5f5f5; padding: 10px 12px; white-space: pre-wrap; word-break: break-word; font-family: Consolas, "Courier New", monospace; font-size: 0.85em; line-height: 1.5; }
code { font-family: Consolas, "Courier New", monospace; background: #f2f2f2; padding: 0 3px; }
pre code { background: none; padding: 0; }
table { width: 100%; border-collapse: collapse; margin: 0.8em 0; }
th, td { border: 1px solid #999; padding: 5px 8px; text-align: left; vertical-align: top; }
th { background: #efefef; font-weight: 600; }
/* table-plus：EPUB 不支持 sticky/freeze，退化为普通表格；其余样式保留 */
.obplugin-export-table.tp-zebra tbody tr:nth-child(even) td { background-color: #f4f4f4; }
.obplugin-export-table.tp-compact th, .obplugin-export-table.tp-compact td { padding: 2px 6px; }
.obplugin-export-table.tp-three-line { border-top: 1.5px solid #333; border-bottom: 1.5px solid #333; }
.obplugin-export-table.tp-three-line th { border: none; border-bottom: 1px solid #333; background: transparent; }
.obplugin-export-table.tp-three-line td { border: none; }
img { max-width: 100%; height: auto; }
mark { background: #fff3a3; color: inherit; padding: 0 1px; }
hr { border: none; border-top: 1px solid #ccc; margin: 1.2em 0; }
.epub-center { text-align: center; }
.epub-underline { text-decoration: underline; }
.epub-missing { color: #c00000; font-weight: 600; }
`;

function randomUuid(): string {
  const cryptoObject = typeof crypto !== "undefined" ? crypto : undefined;
  if (cryptoObject?.randomUUID) return cryptoObject.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const value = (Math.random() * 16) | 0;
    const nibble = char === "x" ? value : (value & 0x3) | 0x8;
    return nibble.toString(16);
  });
}
