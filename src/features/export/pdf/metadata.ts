/**
 * 【PDF 文档属性】
 * 把笔记 front matter 里的 title / author / subject / keywords 写进 PDF 的 Document Properties。
 *
 * Chromium 的 printToPDF 不提供元数据参数，因此这里做一次**最小增量更新**：
 * 在文件末尾追加一个新的 /Info 字典对象 + 一段只含该对象的 xref + trailer（带 /Prev
 * 指回原 xref），原文件字节一个不动 —— 写坏了也只影响属性，正文与页面不受影响。
 *
 * 出于同样的理由，凡是看不懂的结构（压缩交叉引用流、加密文档、缺 /Root）一律**原样返回**
 * 并打一条警告：宁可没有元数据，也不能交付打不开的 PDF。
 */

export interface PdfMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

type Dict = Record<string, unknown>;

function record(value: unknown): Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Dict)
    : {};
}

/** 取第一个非空字符串；数组按 `, ` 拼起来 */
function textField(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

/** 从 front matter 收集要写进 PDF 的文档属性（全部为空表示不必改写文件） */
export function metadataFromFrontmatter(frontmatter: unknown): PdfMetadata {
  const data = record(frontmatter);
  const metadata: PdfMetadata = {};

  const title = textField(data.title);
  if (title) metadata.title = title;

  const author = textField(data.author) || textField(data.authors);
  if (author) metadata.author = author;

  const subject = textField(data.subject) || textField(data.description);
  if (subject) metadata.subject = subject;

  // keywords 优先；没写就用 tags（去掉 Obsidian 的 # 前缀）
  const keywords = textField(data.keywords) || textField(data.tags);
  if (keywords) metadata.keywords = keywords.replace(/#/g, "");

  return metadata;
}

export function hasMetadata(metadata: PdfMetadata): boolean {
  return Boolean(
    metadata.title || metadata.author || metadata.subject || metadata.keywords,
  );
}

/* ============================ PDF 语法小工具 ============================ */

/** PDF 文本串：纯 ASCII 用字面量串，其余用带 BOM 的 UTF-16BE 十六进制串 */
export function pdfTextString(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) {
    return `(${value.replace(/[\\()]/g, (char) => `\\${char}`)})`;
  }
  let hex = "FEFF";
  for (let index = 0; index < value.length; index += 1) {
    hex += value.charCodeAt(index).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

/** PDF 日期串：D:YYYYMMDDHHmmSS+08'00' */
export function pdfDateString(date: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const zone = `${pad(Math.floor(abs / 60))}'${pad(abs % 60)}'`;
  return (
    `D:${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}${sign}${zone}`
  );
}

function buildInfoDict(metadata: PdfMetadata, now: Date): string {
  const entries: string[] = [];
  if (metadata.title) entries.push(`/Title ${pdfTextString(metadata.title)}`);
  if (metadata.author) entries.push(`/Author ${pdfTextString(metadata.author)}`);
  if (metadata.subject) entries.push(`/Subject ${pdfTextString(metadata.subject)}`);
  if (metadata.keywords) entries.push(`/Keywords ${pdfTextString(metadata.keywords)}`);
  const stamp = pdfDateString(now);
  entries.push(`/Creator ${pdfTextString("ObPlugin")}`);
  entries.push(`/Producer ${pdfTextString("ObPlugin")}`);
  entries.push(`/CreationDate ${pdfTextString(stamp)}`);
  entries.push(`/ModDate ${pdfTextString(stamp)}`);
  return `<< ${entries.join(" ")} >>`;
}

/* ============================ 增量更新 ============================ */

/** 字节按 latin1 解成字符串：每个字节恰好对应一个字符，偏移可以直接复用 */
function decodeLatin1(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 8192;
  for (let index = 0; index < bytes.length; index += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + step)));
  }
  return chunks.join("");
}

function encodeAscii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

/** 从 from 处的 `<<` 开始找出配对的 `>>`，返回结束位置（不含）；找不到返回 -1 */
function findDictEnd(text: string, from: number): number {
  let depth = 0;
  for (let index = from; index < text.length - 1; index += 1) {
    const pair = text.slice(index, index + 2);
    if (pair === "<<") {
      depth += 1;
      index += 1;
    } else if (pair === ">>") {
      depth -= 1;
      if (depth === 0) return index;
      index += 1;
    }
  }
  return -1;
}

interface TrailerInfo {
  /** 最后一处 xref 的偏移 */
  xrefOffset: number;
  /** 已用最大对象号 + 1 */
  size: number;
  root: string;
}

/** 解析最后一处 xref / trailer；结构不认识时返回 null（调用方原样返回文件） */
function readTrailer(text: string): TrailerInfo | null {
  const startMarker = "startxref";
  const markerIndex = text.lastIndexOf(startMarker);
  if (markerIndex < 0) return null;

  const offsetMatch = /^startxref\s+(\d+)/.exec(text.slice(markerIndex));
  if (!offsetMatch) return null;
  const xrefOffset = Number(offsetMatch[1]);

  // 只处理经典 xref 表；压缩交叉引用流（xref 流对象）直接放弃
  if (!text.startsWith("xref", xrefOffset)) return null;

  const trailerIndex = text.indexOf("trailer", xrefOffset);
  if (trailerIndex < 0) return null;
  const dictStart = text.indexOf("<<", trailerIndex);
  if (dictStart < 0) return null;
  const dictEnd = findDictEnd(text, dictStart);
  if (dictEnd < 0) return null;
  const trailer = text.slice(dictStart, dictEnd + 2);

  // 加密文档的 /Info 需要同步加密，这里不碰
  if (/\/Encrypt\b/.test(text.slice(xrefOffset))) return null;

  const sizeMatch = /\/Size\s+(\d+)/.exec(trailer);
  const rootMatch = /\/Root\s+(\d+)\s+(\d+)\s+R/.exec(trailer);
  if (!sizeMatch || !rootMatch) return null;

  const size = Number(sizeMatch[1]);
  if (!Number.isFinite(size) || size <= 0) return null;

  return { xrefOffset, size, root: `${rootMatch[1]} ${rootMatch[2]} R` };
}

/** 拼接两段字节 */
function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

/**
 * 把元数据写进 PDF（追加增量更新段）。
 * 没有元数据、结构不认识或不是 PDF 时原样返回，不抛错。
 */
export function injectPdfMetadata(
  pdf: Uint8Array,
  metadata: PdfMetadata,
  now: Date = new Date(),
): Uint8Array {
  if (!hasMetadata(metadata)) return pdf;
  if (pdf.length < 8) return pdf;

  const text = decodeLatin1(pdf);
  if (!text.startsWith("%PDF-")) return pdf;

  const trailer = readTrailer(text);
  if (!trailer) return pdf;

  const objectNumber = trailer.size;
  const objectOffset = pdf.length + 1; // 前面补的那个换行
  const objectText = `\n${objectNumber} 0 obj\n${buildInfoDict(metadata, now)}\nendobj\n`;
  const xrefOffset = pdf.length + objectText.length;
  const xrefText = [
    "xref",
    `${objectNumber} 1`,
    `${String(objectOffset).padStart(10, "0")} 00000 n `,
    "trailer",
    `<< /Size ${objectNumber + 1} /Root ${trailer.root} /Info ${objectNumber} 0 R /Prev ${trailer.xrefOffset} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF",
    "",
  ].join("\n");

  return concat(pdf, encodeAscii(objectText + xrefText));
}
