/**
 * DOCX 列表编号（Word 真列表）的纯逻辑定义。
 *
 * 共享层只给出语义标记（ListItemMarker），本模块把它映射成 OOXML numbering 结构：
 * 有序用 decimal、无序用 bullet，编号与缩进由 Word 自己维护，
 * 因此在 Word/WPS 里可以正常续编号、调级别、转成多级列表。
 * 任务列表没有对应的编号格式，仍由 builder 用 ☑/☐ 文本前缀呈现。
 *
 * 这里不产生 XML（见 numbering.ts），保持纯数据、可单测。
 */
import type { ListItemMarker } from "../render/walk";

/** 无序列表的编号定义名 */
export const BULLET_REFERENCE = "obplugin-bullet";
/** 有序列表的编号定义名 */
export const ORDERED_REFERENCE = "obplugin-ordered";

/** OOXML 支持的层级上限 */
const MAX_LEVEL = 8;
/** 每级缩进（twip）：与原先文本前缀模拟的间距保持一致 */
export const LIST_LEVEL_INDENT = 420;
/** 编号悬挂缩进，让折行的文字与首行文字对齐 */
export const LIST_HANGING = 260;
/** 无序列表的三级符号循环，与 Markdown 习惯一致 */
const BULLET_GLYPHS = ["•", "◦", "▪"];

export type NumberingFormat = "decimal" | "bullet";

/** 单级编号定义（对应 OOXML 的 w:lvl） */
export interface NumberingLevel {
  level: number;
  format: NumberingFormat;
  /** 序号模板：有序是 %1.，无序是符号本身 */
  text: string;
  /** 左缩进（twip） */
  left: number;
  /** 悬挂缩进（twip） */
  hanging: number;
  /** 起始序号，缺省 1 */
  start?: number;
}

/** 一整套编号定义（对应 OOXML 的 w:abstractNum） */
export interface NumberingDefinition {
  reference: string;
  levels: NumberingLevel[];
}

const LEVELS = Array.from({ length: MAX_LEVEL + 1 }, (_, level) => level);

function makeLevel(level: number, format: NumberingFormat, text: string): NumberingLevel {
  return { level, format, text, left: LIST_LEVEL_INDENT * (level + 1), hanging: LIST_HANGING };
}

function bulletLevels(): NumberingLevel[] {
  return LEVELS.map((level) => makeLevel(level, "bullet", BULLET_GLYPHS[level % BULLET_GLYPHS.length]));
}

function orderedLevels(): NumberingLevel[] {
  // %N 引用第 N 级自身的序号，这样每一级都从头计数
  return LEVELS.map((level) => makeLevel(level, "decimal", `%${level + 1}.`));
}

/** 文档级编号配置：一个无序 + 一个有序，各覆盖 0~8 级 */
export const DOCX_NUMBERING: { config: NumberingDefinition[] } = {
  config: [
    { reference: BULLET_REFERENCE, levels: bulletLevels() },
    { reference: ORDERED_REFERENCE, levels: orderedLevels() },
  ],
};

/** 段落上的编号引用：字符串表示复用文档级定义，对象表示内联的独立定义 */
export interface ParagraphNumbering {
  reference: string | NumberingDefinition;
  level: number;
  /** 同一篇文档里区分相邻列表，避免跨列表续编号 */
  instance?: number;
}

function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return 0;
  return Math.min(Math.max(Math.trunc(level), 0), MAX_LEVEL);
}

/** 起始序号不是 1 时的引用名；把 start 与 listId 都编进去，避免与其它列表共用定义 */
function customOrderedReference(start: number, listId: number): string {
  return `${ORDERED_REFERENCE}-start${start}-list${listId}`;
}

/**
 * 把列表标记映射成段落编号；返回 null 表示该情况不用真编号（任务列表）。
 *
 * - 无序列表：共用 BULLET_REFERENCE，instance 用 listId 区分相邻列表
 * - 有序列表从 1 开始：共用 ORDERED_REFERENCE，instance 同上
 * - 有序列表从 N≠1 开始：start 只能落在定义上，故为它单独内联一份定义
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
