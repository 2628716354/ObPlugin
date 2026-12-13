/**
 * 表格增强的 DOM 套用与还原。
 *
 * 阅读视图（`view.ts`）与实时预览（`live-preview.ts`）拿到的都是 Obsidian 已经渲染好的
 * 原生 <table>：一个在阅读视图里，一个在 `.cm-table-widget > .table-wrapper` 里。
 * 两边需要的视觉处理完全一样，所以集中在这里；差别只在阅读视图额外挂工具条与拖宽手柄。
 */
import type { TablePlusModuleSettings } from "../../core/settings/config";
import { columnLetter } from "./core/meta";
import { columnAlign, columnVAlign, type TableViewModel } from "./core/style";
import type { TableColor, TableMeta } from "./core/types";

/** 增强过的表格统一带这个类，CSS 全部限定在它里面 */
export const ENHANCED_CLASS = "obplugin-table-plus";
/** 配置签名，用于跳过重复套用 */
export const SIGNATURE_ATTRIBUTE = "data-tp-signature";

export interface CellStyleSnapshot {
  textAlign: string;
  verticalAlign: string;
  cellBg: string;
}

/** 单元格被插件改写前的内联样式；还原时用，不能误删 Obsidian 自己的 GFM 对齐 */
export type CellSnapshots = WeakMap<HTMLTableCellElement, CellStyleSnapshot>;

/** 全局默认的签名：任一项变化都要重画 */
export function globalSignature(settings: TablePlusModuleSettings): string {
  return [
    settings.enabled,
    settings.zebra,
    settings.compact,
    settings.threeLine,
    settings.stickyHeader,
    settings.freezeFirstColumn,
  ].join("/");
}

/** 单表配置签名；与 `globalSignature` 拼在一起判断「这次需要重画吗」 */
export function tableViewSignature(meta: TableMeta, columns: number, global: string): string {
  return `${global}|${columns}|${JSON.stringify(meta)}`;
}

/** 语义色 → CSS 类（具体色值在 styles.css 用主题变量定义） */
function colorClass(kind: "bg" | "fg", color: TableColor): string {
  return `tp-${kind}-${color}`;
}

export function applyTableDom(
  table: HTMLTableElement,
  view: TableViewModel,
  columns: number,
  snapshots: CellSnapshots,
): void {
  table.classList.add(ENHANCED_CLASS);
  table.classList.toggle("tp-zebra", view.zebra);
  table.classList.toggle("tp-compact", view.compact);
  table.classList.toggle("tp-three-line", view.threeLine);
  table.classList.toggle("tp-sticky", view.sticky);
  table.classList.toggle("tp-freeze", view.freeze);

  // 列宽：<colgroup> 比给每个 td 设 width 更稳定；只复用自己创建的 colgroup，
  // 绝不接管主题 / 其他插件已有的 colgroup。
  let colgroup = table.querySelector<HTMLTableColElement>("colgroup[data-tp-colgroup]");
  if (!colgroup) {
    colgroup = document.createElement("colgroup");
    colgroup.dataset.tpColgroup = "1";
    table.prepend(colgroup);
  }
  colgroup.replaceChildren();
  for (let column = 0; column < columns; column += 1) {
    const col = document.createElement("col");
    const width = view.widths[column];
    if (width) col.style.width = `${width}px`;
    col.dataset.tpColumn = columnLetter(column);
    colgroup.append(col);
  }

  Array.from(table.rows).forEach((row, rowIndex) => {
    Array.from(row.cells).forEach((cell, columnIndex) => {
      if (!snapshots.has(cell)) {
        snapshots.set(cell, {
          textAlign: cell.style.textAlign,
          verticalAlign: cell.style.verticalAlign,
          cellBg: cell.style.getPropertyValue("--tp-cell-bg"),
        });
      }
      // 清掉上一轮的颜色类，避免主题/配置更新后残留
      for (const className of Array.from(cell.classList)) {
        if (className.startsWith("tp-bg-") || className.startsWith("tp-fg-")) {
          cell.classList.remove(className);
        }
      }
      const address = `${columnLetter(columnIndex)}${rowIndex + 1}`;
      const bg = view.bg[address];
      const fg = view.fg[address];
      if (bg) {
        cell.classList.add(colorClass("bg", bg));
        // sticky 表头 / 首列需要不透明背景；颜色类同时提供 --tp-cell-bg
        cell.style.setProperty("--tp-cell-bg", `var(--tp-bg-${bg})`);
      } else {
        cell.style.removeProperty("--tp-cell-bg");
      }
      if (fg) cell.classList.add(colorClass("fg", fg));

      const align = columnAlign(view, columnIndex);
      const original = snapshots.get(cell);
      if (align) cell.style.textAlign = align;
      else cell.style.textAlign = original?.textAlign ?? "";
      const va = columnVAlign(view, columnIndex);
      if (va) cell.style.verticalAlign = va;
      else cell.style.verticalAlign = original?.verticalAlign ?? "";
    });
  });
}

/** 去掉插件加到某张表上的一切，恢复 Obsidian 原生外观 */
export function clearTableDom(table: HTMLTableElement, snapshots: CellSnapshots): void {
  table.classList.remove(
    ENHANCED_CLASS,
    "tp-zebra",
    "tp-compact",
    "tp-three-line",
    "tp-sticky",
    "tp-freeze",
  );
  table.removeAttribute(SIGNATURE_ATTRIBUTE);
  table.querySelectorAll("colgroup[data-tp-colgroup]").forEach((node) => node.remove());
  Array.from(table.rows).forEach((row) => {
    Array.from(row.cells).forEach((cell) => {
      for (const className of Array.from(cell.classList)) {
        if (className.startsWith("tp-bg-") || className.startsWith("tp-fg-")) {
          cell.classList.remove(className);
        }
      }
      const original = snapshots.get(cell);
      if (!original) return;
      cell.style.textAlign = original.textAlign;
      cell.style.verticalAlign = original.verticalAlign;
      if (original.cellBg) cell.style.setProperty("--tp-cell-bg", original.cellBg);
      else cell.style.removeProperty("--tp-cell-bg");
    });
  });
}
