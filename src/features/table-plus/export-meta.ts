/**
 * 导出链路复用表格注释：从笔记源码建立「表格序号 → 视图模型」。
 *
 * 导出走 remark mdast，表格顺序与 locateAllTables 的扫描顺序一致；
 * 一旦数量对不上就返回空数组（宁可不增强，也不能把颜色套到别的表上）。
 */
import { locateAllTables } from "./core/source";
import { resolveTableView, type TableViewModel } from "./core/style";
import type { TablePlusDefaults } from "./core/types";

export type { TablePlusDefaults } from "./core/types";

export function exportTableViews(
  source: string,
  defaults: TablePlusDefaults,
  tableCount: number,
): TableViewModel[] {
  if (defaults.enabled === false || tableCount <= 0) return [];
  const tables = locateAllTables(source);
  if (tables.length !== tableCount) return [];
  return tables.map((table) => resolveTableView(defaults, table.meta, table.columns));
}

/** 导出用的语义色 → 具体色值（固定浅色调，保证白纸黑字打印可读） */
const EXPORT_COLORS: Record<string, { bg: string; fg: string }> = {
  gray: { bg: "#ececec", fg: "#555555" },
  red: { bg: "#fde2e1", fg: "#a12828" },
  orange: { bg: "#fdecd8", fg: "#9a4d0b" },
  yellow: { bg: "#fbf3cf", fg: "#7a5b00" },
  green: { bg: "#e2f3e4", fg: "#1f6b34" },
  blue: { bg: "#dfeafb", fg: "#1f4f96" },
  purple: { bg: "#eee3f8", fg: "#5f3291" },
};

export function exportBg(color: string | undefined): string | undefined {
  return color ? EXPORT_COLORS[color]?.bg : undefined;
}

export function exportFg(color: string | undefined): string | undefined {
  return color ? EXPORT_COLORS[color]?.fg : undefined;
}
