/**
 * 「编辑器里的表格部件」→「源码里的表格」匹配。
 *
 * 实时预览的表格是 Obsidian 渲染出来的部件，DOM 上拿不到行号，只能靠
 * 位置（posAtDOM / posAtCoords）与表头文本两路证据对齐；对不上就放弃，
 * 绝不凭猜测把某张表的配置套到另一张表上。
 */
import { parseTableRow, type SourceTable } from "./source";

/** 表头单元格文本（渲染后 DOM 里唯一稳定的特征） */
export function headerCellsOf(table: HTMLTableElement): string[] {
  const row = table.tHead?.rows[0] ?? table.rows[0];
  if (!row) return [];
  return Array.from(row.cells).map((cell) => cell.textContent ?? "");
}

/** 去掉 Markdown 行内标记，便于和渲染后的 DOM 文本比较 */
export function normalizeCellText(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, "");
}

/** 表头文本是否一致（列数也必须相同） */
export function headerMatches(table: SourceTable, headerCells: readonly string[]): boolean {
  const row = parseTableRow(table.lines[0] ?? "");
  if (!row || row.cells.length !== headerCells.length) return false;
  return row.cells.every(
    (cell, index) => normalizeCellText(cell) === normalizeCellText(headerCells[index] ?? ""),
  );
}

/**
 * 在源码表格里挑出当前 DOM 表。
 *
 * `lines` 是部件给出的候选行号（可能为空）：优先在表头相同的表里找包含该行的；
 * 都不包含时只接受「上下 1 行内唯一最近」的那张（部件边界偶尔会落在表格外一行），
 * 并列最近或表头有歧义都放弃 —— 套错表比不套更糟。
 */
export function pickSourceTable(
  tables: readonly SourceTable[],
  headerCells: readonly string[],
  lines: readonly number[],
): SourceTable | null {
  if (tables.length === 0 || headerCells.length === 0) return null;
  const byHeader = tables.filter((table) => headerMatches(table, headerCells));
  if (byHeader.length === 0) return null;

  for (const line of lines) {
    if (line < 0) continue;
    const inside = byHeader.find((table) => line >= table.startLine && line <= table.endLine);
    if (inside) return inside;

    let best: SourceTable | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    let tied = false;
    for (const table of byHeader) {
      const distance = line < table.startLine ? table.startLine - line : line - table.endLine;
      if (distance > 1) continue;
      if (distance < bestDistance) {
        best = table;
        bestDistance = distance;
        tied = false;
      } else if (distance === bestDistance) {
        tied = true;
      }
    }
    if (best && !tied) return best;
  }
  return byHeader.length === 1 ? byHeader[0] : null;
}
