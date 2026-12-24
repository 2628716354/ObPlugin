/**
 * GP复盘 Markdown 表格行解析 / 渲染辅助（纯逻辑）。
 * 目标记录表需要支持 `\|` 转义与 `<br>` 换行；数据源表格复用同一套拆分。
 */
const BR_PATTERN = /<br\s*\/?>/gi;

/** 拆分表格行：支持 `\|` 转义（不能按裸 `|` split），`<br>` 还原成换行 */
export function splitTableCells(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "\\" && body[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.replace(BR_PATTERN, "\n").trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.replace(BR_PATTERN, "\n").trim());
  return cells;
}

/** 渲染表格单元格：`|` 转义为 `\|`，换行写成 `<br>` */
export function escapeTableCell(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .trim()
    .replace(/\|/g, "\\|")
    .replace(/\n/g, "<br>");
}

/** 数据源表格分隔行至少两列 */
export function isSeparatorRow(cells: readonly string[]): boolean {
  return (
    cells.length >= 2 &&
    cells.every((cell) => cell === "" || /^:?-{3,}:?$/.test(cell))
  );
}

/** 记录表格的分隔行可以只有一列（只有「日期」列时） */
export function isTableSeparator(cells: readonly string[]): boolean {
  return cells.length >= 1 && cells.every((cell) => cell === "" || /^:?-{3,}:?$/.test(cell));
}
