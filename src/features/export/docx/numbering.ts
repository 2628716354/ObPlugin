/**
 * DOCX 编号表的 XML 生成。
 *
 * 页面渲染阶段只向这里申请 numId（同一引用 + 同一 instance 复用同一个），
 * 全部渲染完再一次性输出 numbering.xml —— Word 的列表是「抽象定义 + 实例」两层：
 * `w:abstractNum` 放各级格式，`w:num` 把实例指向抽象定义，段落里只写 numId + ilvl。
 */
import {
  BULLET_REFERENCE,
  DOCX_NUMBERING,
  ORDERED_REFERENCE,
  type NumberingDefinition,
  type NumberingLevel,
  type ParagraphNumbering,
} from "./list";

/** 无序列表符号用符号字体渲染，避免正文衬线字体缺 ◦ / ▪ 字形 */
const BULLET_FONT = "Segoe UI Symbol";

export class NumberingBuilder {
  /** 抽象定义：文档级两套（无序 / 有序）+ 按需追加的自定义 start 定义 */
  private readonly abstracts: Array<{ id: number; definition: NumberingDefinition }> = [];
  /** 实例：numId → abstractId */
  private readonly nums: Array<{ numId: number; abstractId: number }> = [];
  private readonly cache = new Map<string, number>();
  private nextAbstractId = 0;
  private nextNumId = 1;

  constructor() {
    for (const definition of DOCX_NUMBERING.config) this.addAbstract(definition);
  }

  /** 段落引用 → numId；同一引用 + 同一 instance 复用，保证相邻列表不续编号 */
  numIdFor(numbering: ParagraphNumbering): number {
    const inline = typeof numbering.reference === "string" ? undefined : numbering.reference;
    const key = inline
      ? `${inline.reference}|single`
      : `${numbering.reference}|${numbering.instance ?? 0}`;

    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;

    const abstractId = inline
      ? this.addAbstract(inline)
      : this.abstractIdOf(String(numbering.reference));

    const numId = this.nextNumId++;
    this.nums.push({ numId, abstractId });
    this.cache.set(key, numId);
    return numId;
  }

  /** 是否用过编号（没用过就不写 numbering.xml） */
  get isEmpty(): boolean {
    return this.nums.length === 0;
  }

  toXml(): string {
    const parts: string[] = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    ];

    for (const { id, definition } of this.abstracts) {
      parts.push(`<w:abstractNum w:abstractNumId="${id}">`);
      parts.push('<w:multiLevelType w:val="hybridMultilevel"/>');
      for (const level of definition.levels) parts.push(levelXml(level));
      parts.push("</w:abstractNum>");
    }

    for (const { numId, abstractId } of this.nums) {
      parts.push(`<w:num w:numId="${numId}"><w:abstractNumId w:val="${abstractId}"/></w:num>`);
    }

    parts.push("</w:numbering>");
    return parts.join("");
  }

  private addAbstract(definition: NumberingDefinition): number {
    const id = this.nextAbstractId++;
    this.abstracts.push({ id, definition });
    return id;
  }

  private abstractIdOf(reference: string): number {
    const found = this.abstracts.find((item) => item.definition.reference === reference);
    if (found) return found.id;
    // 理论上不会发生：调用方只传 list.ts 里定义的引用名
    throw new Error(`未知的编号定义：${reference}`);
  }
}

function levelXml(level: NumberingLevel): string {
  const start = level.start ?? 1;
  const parts = [
    `<w:lvl w:ilvl="${level.level}">`,
    `<w:start w:val="${start}"/>`,
    `<w:numFmt w:val="${level.format}"/>`,
    `<w:lvlText w:val="${escapeXml(level.text)}"/>`,
    '<w:lvlJc w:val="left"/>',
    `<w:pPr><w:ind w:left="${level.left}" w:hanging="${level.hanging}"/></w:pPr>`,
  ];
  if (level.format === "bullet") {
    parts.push(
      `<w:rPr><w:rFonts w:ascii="${BULLET_FONT}" w:hAnsi="${BULLET_FONT}" w:hint="default"/></w:rPr>`,
    );
  }
  parts.push("</w:lvl>");
  return parts.join("");
}

/** XML 文本转义（编号模板里的 % 与普通文字都走这里） */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 供 builder 之外的地方引用常量（保持导出面稳定） */
export { BULLET_REFERENCE, ORDERED_REFERENCE };
