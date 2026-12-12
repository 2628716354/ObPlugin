/**
 * 把「全局默认 + 单表 meta」合并成视图模型。
 * 阅读视图（class / data 属性）与导出（内联样式）共用，避免两边规则漂移。
 */
import { columnLetter } from "./meta";
import type { HAlign, TableColor, TableMeta, VAlign } from "./types";

export interface TableViewModel {
  zebra: boolean;
  compact: boolean;
  threeLine: boolean;
  sticky: boolean;
  freeze: boolean;
  /** 每列宽度（px），null = 自动；下标超出时按 null */
  widths: (number | null)[];
  /** 单元格地址 → 颜色 */
  bg: Record<string, TableColor>;
  fg: Record<string, TableColor>;
  align: Record<string, HAlign>;
  va: Record<string, VAlign>;
}

export interface GlobalDefaults {
  zebra: boolean;
  compact: boolean;
  threeLine: boolean;
  stickyHeader: boolean;
  freezeFirstColumn: boolean;
}

function flag(value: 0 | 1 | undefined, fallback: boolean): boolean {
  return value === undefined ? fallback : value === 1;
}

export function resolveTableView(
  global_: GlobalDefaults,
  meta: TableMeta,
  columns: number,
): TableViewModel {
  const widths: (number | null)[] = [];
  for (let i = 0; i < columns; i += 1) widths.push(meta.w[i] ?? null);
  return {
    zebra: flag(meta.zebra, global_.zebra),
    compact: flag(meta.compact, global_.compact),
    threeLine: meta.style ? meta.style === "three-line" : global_.threeLine,
    sticky: flag(meta.sticky, global_.stickyHeader),
    freeze: flag(meta.freeze, global_.freezeFirstColumn),
    widths,
    bg: meta.bg,
    fg: meta.fg,
    align: meta.align,
    va: meta.va,
  };
}

/** 第 column 列的水平对齐；未设置返回 undefined（沿用 Obsidian 默认） */
export function columnAlign(view: TableViewModel, column: number): HAlign | undefined {
  return view.align[columnLetter(column)];
}

export function columnVAlign(view: TableViewModel, column: number): VAlign | undefined {
  return view.va[columnLetter(column)];
}

/** 单元格地址（行号 1 = 表头，与 gogoga-table 一致） */
export function cellAddress(row: number, column: number): string {
  return `${columnLetter(column)}${row + 1}`;
}

/** 生成 <colgroup> 的列样式；没有任何列宽时返回空串 */
export function colWidthStyle(width: number | null): string {
  return width ? `width:${width}px;min-width:${width}px;` : "";
}

export interface CellPresentation {
  /** 可直接写进 style 属性的文本（对齐 / 垂直对齐） */
  style: string;
  /** 语义色由调用方映射成主题色或导出用的具体色值 */
  bg?: TableColor;
  fg?: TableColor;
}

/** 导出用：单元格的对齐内联样式 + 语义色（EPUB / 打印不加载插件 CSS） */
export function cellPresentation(
  view: TableViewModel,
  row: number,
  column: number,
): CellPresentation {
  const parts: string[] = [];
  const address = cellAddress(row, column);
  const align = columnAlign(view, column);
  const va = columnVAlign(view, column);
  if (align) parts.push(`text-align:${align}`);
  if (va) parts.push(`vertical-align:${va}`);
  return { style: parts.join(";"), bg: view.bg[address], fg: view.fg[address] };
}
