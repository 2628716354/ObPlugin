/**
 * DOCX 列表编号（Word 真列表）。
 *
 * 共享层只给出语义标记（ListItemMarker），本模块负责把它映射成 OOXML 的 numbering 配置：
 * 有序列表用 DECIMAL、无序列表用 BULLET，编号与缩进由 Word 自己维护，
 * 因此在 Word/WPS 里可以正常续编号、调级别、转成多级列表。
 * 任务列表没有对应的编号格式，仍由 builder 用 ☑/☐ 文本前缀呈现。
 */
import { AlignmentType, LevelFormat, type INumberingOptions, type ILevelsOptions, type NumberingDefinition } from "docx";
import type { ListItemMarker } from "../render/walk";

/** 无序列表的 numbering 引用名 */
export const BULLET_REFERENCE = "obplugin-bullet";
/** 有序列表的 numbering 引用名 */
export const ORDERED_REFERENCE = "obplugin-ordered";

/** docx / OOXML 支持的层级上限 */
const MAX_LEVEL = 8;
/** 每级缩进（twip）：与原先文本前缀模拟的间距保持一致 */
export const LIST_LEVEL_INDENT = 420;
/** 编号悬挂缩进，让折行的文字与首行文字对齐 */
export const LIST_HANGING = 260;
/** 无序列表的三级符号循环，与 Markdown 习惯一致 */
const BULLET_GLYPHS = ["•", "◦", "▪"];

const LEVELS = Array.from({ length: MAX_LEVEL + 1 }, (_, level) => level);

function levelIndent(level: number): ILevelsOptions["style"] {
  return {
    paragraph: { indent: { left: LIST_LEVEL_INDENT * (level + 1), hanging: LIST_HANGING } },
  };
}

function bulletLevels(): ILevelsOptions[] {
  return LEVELS.map((level) => ({
    level,
    format: LevelFormat.BULLET,
    text: BULLET_GLYPHS[level % BULLET_GLYPHS.length],
    alignment: AlignmentType.LEFT,
    style: levelIndent(level),
  }));
}

function orderedLevels(): ILevelsOptions[] {
  return LEVELS.map((level) => ({
    level,
    // %N 引用第 N 级自身的序号，这样每一级都从头计数
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
    style: levelIndent(level),
  }));
}

/** 文档级 numbering 配置：一个无序 + 一个有序，各覆盖 0~8 级 */
export const DOCX_NUMBERING: INumberingOptions = {
  config: [
    { reference: BULLET_REFERENCE, levels: bulletLevels() },
    { reference: ORDERED_REFERENCE, levels: orderedLevels() },
  ],
};

/** 段落上的 numbering 属性（与 docx 的 IParagraphOptions["numbering"] 同构） */
export type ParagraphNumbering = {
  reference: string | NumberingDefinition;
  level: number;
  instance?: number;
};

function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return 0;
  return Math.min(Math.max(Math.trunc(level), 0), MAX_LEVEL);
}

/** 起始序号不是 1 时的引用名；把 start 与 listId 都编进去，避免与其它列表共用定义 */
function customOrderedReference(start: number, listId: number): string {
  return `${ORDERED_REFERENCE}-start${start}-list${listId}`;
}

/**
 * 把列表标记映射成段落 numbering；返回 null 表示该情况不用真编号（任务列表）。
 *
 * - 无序列表：共用 BULLET_REFERENCE，instance 用 listId 区分相邻列表
 * - 有序列表从 1 开始：共用 ORDERED_REFERENCE，instance 同上
 * - 有序列表从 N≠1 开始：OOXML 的 start 只能落在定义上，故为它单独内联一份定义
 */
export function listNumbering(marker: ListItemMarker): ParagraphNumbering | null {
  if (marker.kind === "task") return null;

  const level = clampLevel(marker.level);

  if (marker.kind === "bullet") {
    return { reference: BULLET_REFERENCE, level, instance: marker.listId };
  }

  if (marker.start === 1) {
    return { reference: ORDERED_REFERENCE, level, instance: marker.listId };
  }

  const definition: NumberingDefinition = {
    reference: customOrderedReference(marker.start, marker.listId),
    levels: orderedLevels().map((item) =>
      item.level === level ? { ...item, start: marker.start } : item,
    ),
  };
  return { reference: definition, level };
}
