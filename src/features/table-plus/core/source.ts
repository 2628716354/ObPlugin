/**
 * 源码里的 GFM 表格定位与注释写回。
 *
 * 只认最常见的标准表格形态（可选的 > 引用前缀 / 列表缩进 + 可选外层竖线），
 * 不追求覆盖 Markdown 的全部变体；认不出来就跳过，绝不猜着改文件。
 *
 * 行号全部 0-based（与 Obsidian `MarkdownSectionInformation.lineStart` 一致）。
 */
import { parseTableComment, serializeTableComment } from "./meta";
import { emptyTableMeta, type TableMeta } from "./types";

export interface SourceTable {
  /** 表头行号 */
  startLine: number;
  /** 最后一个数据行号 */
  endLine: number;
  /** 对齐分隔行号（startLine + 1） */
  delimiterLine: number;
  /** 列数（按分隔行的单元格数） */
  columns: number;
  /** 表格行使用的引用 / 缩进前缀，如 "> " 或 "  "；写注释时沿用 */
  prefix: string;
  /** 已有注释所在行（紧跟表格），没有则 -1 */
  commentLine: number;
  meta: TableMeta;
  /** 表头与各行的原始文本，写回时用于校验源码没被改动 */
  lines: string[];
}

interface ParsedRow {
  cells: string[];
  prefix: string;
}

/** 去掉 block id / 行尾空白后再判断 */
function cleanLine(line: string): string {
  return line.replace(/\s+\^[A-Za-z0-9-]+\s*$/, "").trim();
}

/** 解析一行表格：要求含竖线；去掉引用前缀后按未转义的 | 切分 */
export function parseTableRow(line: string): ParsedRow | null {
  const match = /^((?:\s{0,3}(?:>\s?)*|\s*[-*+]\s+|\s*\d+[.)]\s+)*)/.exec(line);
  const prefix = match ? match[1] : "";
  let body = line.slice(prefix.length);
  if (!body.includes("|")) return null;

  // 外层竖线可有可无；去掉首尾空白后再去外层 |
  body = body.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char === "\\" && body[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (char === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return { cells, prefix };
}

/** 是否是 `--- | :---:` 这样的对齐分隔行 */
export function isDelimiterRow(line: string): boolean {
  const row = parseTableRow(line);
  if (!row || row.cells.length === 0) return false;
  return row.cells.every((cell) => /^:?-{1,}:?$/.test(cell.replace(/\s/g, "")));
}

/** 从指定表头行开始向下找完整表格；找不到返回 null */
export function locateTable(lines: readonly string[], headerLine: number): SourceTable | null {
  if (headerLine < 0 || headerLine + 1 >= lines.length) return null;
  const header = parseTableRow(lines[headerLine]);
  if (!header || header.cells.length === 0) return null;
  if (!isDelimiterRow(lines[headerLine + 1])) return null;

  const delimiter = parseTableRow(lines[headerLine + 1]);
  const columns = delimiter?.cells.length ?? header.cells.length;

  let endLine = headerLine + 1;
  const tableLines = [lines[headerLine], lines[headerLine + 1]];
  while (endLine + 1 < lines.length) {
    const next = lines[endLine + 1];
    const row = parseTableRow(next);
    // 数据行必须有竖线；空行 / 新段落 / 标题都视为表格结束
    if (!row || row.cells.length === 0 || !next.includes("|")) break;
    endLine += 1;
    tableLines.push(next);
  }

  // 注释必须紧跟表格（允许中间没有空行）；若有空行，Obsidian 会把注释视为独立块，
  // 但仍可接受——最多向下看 2 行（兼容表格后的 block id 行）。
  let commentLine = -1;
  let meta = emptyTableMeta();
  for (let candidate = endLine + 1; candidate <= Math.min(endLine + 2, lines.length - 1); candidate += 1) {
    const parsed = parseTableComment(lines[candidate]);
    if (parsed) {
      commentLine = candidate;
      meta = parsed;
      break;
    }
    if (cleanLine(lines[candidate]).length > 0) break;
  }

  return {
    startLine: headerLine,
    endLine,
    delimiterLine: headerLine + 1,
    columns,
    prefix: header.prefix,
    commentLine,
    meta,
    lines: tableLines,
  };
}

/** 扫描全文里的所有表格（按出现顺序，与 mdast 表格顺序一致） */
export function locateAllTables(source: string): SourceTable[] {
  const lines = source.split(/\r?\n/);
  const tables: SourceTable[] = [];
  let fence = "";
  for (let i = 0; i < lines.length - 1; i += 1) {
    const trimmed = lines[i].trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (marker === fence) fence = "";
      continue;
    }
    if (fence) continue;
    // 4 空格缩进是代码块（列表内的缩进表格暂不支持，宁缺毋滥）
    if (/^ {4}\S/.test(lines[i])) continue;
    if (!isDelimiterRow(lines[i + 1])) continue;
    const table = locateTable(lines, i);
    if (!table) continue;
    tables.push(table);
    i = table.endLine;
  }
  return tables;
}

export interface UpdateResult {
  source: string;
  /** 注释所在行（插入时为新行号） */
  commentLine: number;
}

/**
 * 把 meta 写回源码：已有注释行就替换，否则插在表格最后一行之后。
 * `expectedLines` 是定位时的表格原文；若当前内容已变化则抛错（调用方提示重试）。
 */
export function updateTableMeta(
  source: string,
  table: SourceTable,
  meta: TableMeta,
): UpdateResult {
  // 统一去掉行尾 \r：无论源码是 LF 还是 CRLF，数组里都是干净行，
  // 最后按原文件的 eol 拼回，避免 CRLF 被写成 \r\r\n。
  const lines = source.split(/\r?\n/);
  const current = lines.slice(table.startLine, table.endLine + 1);
  const unchanged =
    current.length === table.lines.length &&
    current.every((line, index) => line === table.lines[index]);
  if (!unchanged) {
    throw new Error("表格内容已被修改，请重新右键后再试");
  }

  const comment = serializeTableComment(meta);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const prefix = table.prefix;
  let commentLine = -1;

  if (table.commentLine >= 0 && table.commentLine < lines.length) {
    if (comment) {
      lines[table.commentLine] = `${prefix}${comment}`;
      commentLine = table.commentLine;
    } else {
      lines.splice(table.commentLine, 1);
    }
  } else if (comment) {
    lines.splice(table.endLine + 1, 0, `${prefix}${comment}`);
    commentLine = table.endLine + 1;
  }

  return { source: lines.join(eol), commentLine };
}
