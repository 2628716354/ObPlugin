/**
 * DOCX 的 OOXML 序列化层（自研，替代 docx 库）。
 *
 * 只生成我们真正用到的那部分部件：document / styles / numbering / 图片 / 属性。
 * 结构按 ECMA-376 的元素顺序书写 —— Word 对 pPr、rPr、tcPr 里子元素的顺序很敏感，
 * 顺序错了会直接提示「无法读取的内容」。
 */
import { strToU8, zipSync } from "fflate";
import { escapeXml } from "../../../core/escape";
import { type NumberingBuilder } from "./numbering";

/* ============================ 文档模型 ============================ */

export interface RunStyle {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  underline?: boolean;
  highlight?: boolean;
  /** 十六进制 RGB，不带 # */
  color?: string;
  font?: string;
  /** 半磅值（21 = 10.5pt） */
  size?: number;
}

/** 已登记进包体的图片 */
export interface ImagePart {
  /** word/media 下的文件名 */
  name: string;
  bytes: Uint8Array;
  /** 如 image/png */
  contentType: string;
  /** word/_rels/document.xml.rels 里的关系 id */
  relId: string;
  /** 包内路径，如 word/media/image1.png */
  path: string;
}

export type DocRun =
  | { kind: "text"; text: string; style: RunStyle }
  | { kind: "break" }
  | { kind: "image"; part: ImagePart; width: number; height: number; alt: string };

export interface ParagraphProps {
  /** 段落样式 id（ListParagraph / Heading1…）；标题用 outlineLevel 即可，这里只给列表用 */
  style?: string;
  numbering?: { numId: number; level: number };
  indentLeft?: number;
  indentHanging?: number;
  spacingBefore?: number;
  spacingAfter?: number;
  align?: "center";
  keepNext?: boolean;
  /** 0~5 对应 1~6 级大纲 */
  outlineLevel?: number;
  /** 段落底纹填充色（代码块） */
  shadingFill?: string;
  /** 段落下边框（分隔线） */
  bottomBorder?: boolean;
}

export interface DocParagraph {
  runs: DocRun[];
  props: ParagraphProps;
}

export interface DocTableRow {
  header: boolean;
  cells: DocRun[][];
}

export type DocBlock =
  | { kind: "paragraph"; paragraph: DocParagraph }
  | { kind: "table"; rows: DocTableRow[] };

export interface DocxPackageInput {
  title: string;
  description: string;
  creator: string;
  blocks: DocBlock[];
  images: ImagePart[];
  numbering: NumberingBuilder;
}

/* ============================ 包结构 ============================ */

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture";

/** A4（twip）：210mm × 297mm；页边距 2cm */
const PAGE_WIDTH = 11906;
const PAGE_HEIGHT = 16838;
const PAGE_MARGIN = 1134;
/** 内容区宽度（twip），表格列宽按它均分 */
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
/** 包内固定的修改时间（2023-11-14）：保证同一份内容产出的 zip 完全一致 */
const FIXED_MTIME = 1700000000000;

/** 生成完整的 .docx 字节流 */
export function buildDocxPackage(input: DocxPackageInput): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const used = input.numbering.isEmpty ? false : true;

  files["[Content_Types].xml"] = strToU8(contentTypesXml(input.images, used));
  files["_rels/.rels"] = strToU8(rootRelsXml());
  files["docProps/core.xml"] = strToU8(coreXml(input));
  files["docProps/app.xml"] = strToU8(appXml());
  files["word/document.xml"] = strToU8(documentXml(input.blocks));
  files["word/styles.xml"] = strToU8(stylesXml());
  files["word/_rels/document.xml.rels"] = strToU8(documentRelsXml(input.images, used));
  if (used) files["word/numbering.xml"] = strToU8(input.numbering.toXml());
  for (const image of input.images) files[image.path] = image.bytes;

  // 固定时间戳：产物可复现（zip 的时间字段只接受 1980~2099）
  return zipSync(files, { level: 6, mtime: FIXED_MTIME });
}

function contentTypesXml(images: ImagePart[], numbering: boolean): string {
  const extensions = [...new Set(images.map((image) => extOf(image.name)))];
  const defaults = extensions
    .map((ext) => `<Default Extension="${ext}" ContentType="${contentTypeOf(ext)}"/>`)
    .join("");

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    defaults,
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    numbering
      ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
      : "",
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    "</Types>",
  ].join("");
}

function rootRelsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    "</Relationships>",
  ].join("");
}

function documentRelsXml(images: ImagePart[], numbering: boolean): string {
  const rels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    numbering
      ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
      : "",
    ...images.map(
      (image) =>
        `<Relationship Id="${image.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${image.name}"/>`,
    ),
  ];

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...rels,
    "</Relationships>",
  ].join("");
}

function coreXml(input: DocxPackageInput): string {
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"',
    ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"',
    ' xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `<dc:title>${escapeXml(input.title)}</dc:title>`,
    `<dc:creator>${escapeXml(input.creator)}</dc:creator>`,
    `<cp:lastModifiedBy>${escapeXml(input.creator)}</cp:lastModifiedBy>`,
    `<dc:description>${escapeXml(input.description)}</dc:description>`,
    `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created>`,
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified>`,
    "</cp:coreProperties>",
  ].join("");
}

function appXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"',
    ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
    "<Application>ObPlugin</Application>",
    "</Properties>",
  ].join("");
}

/* ============================ document.xml ============================ */

function documentXml(blocks: DocBlock[]): string {
  // 图片 docPr 的 id 必须唯一且非 0
  let docPrId = 0;
  const body = blocks
    .map((block) =>
      block.kind === "table" ? tableXml(block.rows, () => ++docPrId) : paragraphXml(block.paragraph, () => ++docPrId),
    )
    .join("");

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}">`,
    "<w:body>",
    body,
    `<w:sectPr><w:pgSz w:w="${PAGE_WIDTH}" w:h="${PAGE_HEIGHT}"/>`,
    `<w:pgMar w:top="${PAGE_MARGIN}" w:right="${PAGE_MARGIN}" w:bottom="${PAGE_MARGIN}" w:left="${PAGE_MARGIN}" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>`,
    "</w:body></w:document>",
  ].join("");
}

function paragraphXml(paragraph: DocParagraph, nextId: () => number): string {
  const props = paragraphPropsXml(paragraph.props);
  const runs = paragraph.runs.map((run) => runXml(run, nextId)).join("");
  return `<w:p>${props}${runs}</w:p>`;
}

function paragraphPropsXml(props: ParagraphProps): string {
  const parts: string[] = [];

  if (props.style) parts.push(`<w:pStyle w:val="${props.style}"/>`);
  if (props.keepNext) parts.push("<w:keepNext/>");
  if (props.numbering) {
    parts.push(
      `<w:numPr><w:ilvl w:val="${props.numbering.level}"/><w:numId w:val="${props.numbering.numId}"/></w:numPr>`,
    );
  }
  if (props.bottomBorder) {
    parts.push(
      '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CCCCCC"/></w:pBdr>',
    );
  }
  if (props.shadingFill) {
    parts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${props.shadingFill}"/>`);
  }
  if (props.spacingBefore !== undefined || props.spacingAfter !== undefined) {
    const before = props.spacingBefore !== undefined ? ` w:before="${props.spacingBefore}"` : "";
    const after = props.spacingAfter !== undefined ? ` w:after="${props.spacingAfter}"` : "";
    parts.push(`<w:spacing${before}${after}/>`);
  }
  if (props.indentLeft !== undefined || props.indentHanging !== undefined) {
    const left = props.indentLeft !== undefined ? ` w:left="${props.indentLeft}"` : "";
    const hanging = props.indentHanging !== undefined ? ` w:hanging="${props.indentHanging}"` : "";
    parts.push(`<w:ind${left}${hanging}/>`);
  }
  if (props.align) parts.push(`<w:jc w:val="${props.align}"/>`);
  if (props.outlineLevel !== undefined) parts.push(`<w:outlineLvl w:val="${props.outlineLevel}"/>`);

  return parts.length ? `<w:pPr>${parts.join("")}</w:pPr>` : "";
}

function runXml(run: DocRun, nextId: () => number): string {
  if (run.kind === "break") return "<w:r><w:br/></w:r>";
  if (run.kind === "image") return imageRunXml(run, nextId());

  const rPr = runPropsXml(run.style);
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`;
}

/** 元素顺序必须符合 OOXML 的 CT_RPr 序列，否则 Word 会报内容错误 */
function runPropsXml(style: RunStyle): string {
  const parts: string[] = [];
  if (style.font) {
    const font = escapeXml(style.font);
    parts.push(`<w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}"/>`);
  }
  if (style.bold) parts.push("<w:b/>");
  if (style.italics) parts.push("<w:i/>");
  if (style.strike) parts.push("<w:strike/>");
  if (style.color) parts.push(`<w:color w:val="${style.color}"/>`);
  if (style.size) parts.push(`<w:sz w:val="${style.size}"/><w:szCs w:val="${style.size}"/>`);
  if (style.highlight) parts.push('<w:highlight w:val="yellow"/>');
  if (style.underline) parts.push('<w:u w:val="single"/>');
  return parts.length ? `<w:rPr>${parts.join("")}</w:rPr>` : "";
}

/** 1 像素 = 9525 EMU（96dpi） */
const EMU_PER_PX = 9525;

function imageRunXml(
  run: Extract<DocRun, { kind: "image" }>,
  docPrId: number,
): string {
  const cx = Math.round(run.width * EMU_PER_PX);
  const cy = Math.round(run.height * EMU_PER_PX);
  const alt = escapeXml(run.alt);

  return [
    "<w:r><w:drawing>",
    `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>`,
    `<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${docPrId}" name="图片 ${docPrId}" descr="${alt}"/>`,
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>`,
    `<a:graphic><a:graphicData uri="${PIC_NS}"><pic:pic>`,
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escapeXml(run.part.name)}" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr>`,
    `<pic:blipFill><a:blip r:embed="${run.part.relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`,
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`,
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>',
    "</pic:pic></a:graphicData></a:graphic></wp:inline>",
    "</w:drawing></w:r>",
  ].join("");
}

/* ============================ 表格 ============================ */

function tableXml(rows: DocTableRow[], nextId: () => number): string {
  const columns = Math.max(1, ...rows.map((row) => row.cells.length));
  const columnWidth = Math.floor(CONTENT_WIDTH / columns);

  const border = (side: string) =>
    `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`;

  const grid = `<w:tblGrid>${Array.from(
    { length: columns },
    () => `<w:gridCol w:w="${columnWidth}"/>`,
  ).join("")}</w:tblGrid>`;

  const trs = rows
    .map((row) => {
      const trPr = row.header ? "<w:trPr><w:tblHeader/></w:trPr>" : "";
      const tcs = row.cells
        .map((runs) => {
          const shade = row.header
            ? '<w:shd w:val="clear" w:color="auto" w:fill="EFEFEF"/>'
            : "";
          const props = `<w:tcPr><w:tcW w:w="${columnWidth}" w:type="dxa"/>${shade}<w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar><w:vAlign w:val="top"/></w:tcPr>`;
          const content = runs.map((run) => runXml(run, nextId)).join("");
          // 单元格至少要有一个段落
          return `<w:tc>${props}<w:p>${content}</w:p></w:tc>`;
        })
        .join("");
      return `<w:tr>${trPr}${tcs}</w:tr>`;
    })
    .join("");

  return [
    "<w:tbl><w:tblPr>",
    '<w:tblW w:w="5000" w:type="pct"/>',
    "<w:tblBorders>",
    border("top"),
    border("left"),
    border("bottom"),
    border("right"),
    border("insideH"),
    border("insideV"),
    "</w:tblBorders>",
    '<w:tblLayout w:type="autofit"/>',
    "</w:tblPr>",
    grid,
    trs,
    "</w:tbl>",
  ].join("");
}

/* ============================ styles.xml ============================ */

const BODY_FONT = "Microsoft YaHei";
const BODY_FONT_SIZE = 21;
/** 标题字号（半磅）：H1~H6 */
const HEADING_FONT_SIZES = [36, 32, 28, 26, 24, 22];

function stylesXml(): string {
  const font = `<w:rFonts w:ascii="${BODY_FONT}" w:eastAsia="${BODY_FONT}" w:hAnsi="${BODY_FONT}"/>`;

  const headings = HEADING_FONT_SIZES.map((size, level) => {
    const before = level === 0 ? 240 : 160;
    return [
      `<w:style w:type="paragraph" w:styleId="Heading${level + 1}">`,
      // 内置样式名必须是小写的 "heading N"（OOXML 规范），WPS 靠名字识别内置标题
      `<w:name w:val="heading ${level + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>`,
      `<w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="100"/><w:outlineLvl w:val="${level}"/></w:pPr>`,
      `<w:rPr>${font}<w:b/><w:color w:val="1A1A1A"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>`,
      "</w:style>",
    ].join("");
  }).join("");

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<w:styles xmlns:w="${W_NS}">`,
    "<w:docDefaults>",
    `<w:rPrDefault><w:rPr>${font}<w:sz w:val="${BODY_FONT_SIZE}"/><w:szCs w:val="${BODY_FONT_SIZE}"/></w:rPr></w:rPrDefault>`,
    '<w:pPrDefault><w:pPr><w:spacing w:line="300" w:lineRule="auto" w:after="100"/></w:pPr></w:pPrDefault>',
    "</w:docDefaults>",
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>',
    headings,
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>',
    '<w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>',
    "</w:styles>",
  ].join("");
}

/* ============================ 小工具 ============================ */

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "png";
}

function contentTypeOf(ext: string): string {
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    default:
      return "image/png";
  }
}
