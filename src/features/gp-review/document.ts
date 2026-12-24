/**
 * GP复盘目标文档模型：解析 / 渲染 / 克隆 / 模板（纯逻辑，不依赖 obsidian / DOM）。
 *
 * 目标文档按 H1 切区块（候选 / 持有中 / 归档）、H2 切股票小节；
 * 股票小节下的 Markdown 记录表格（表头含「时间」或旧「日期」）解析为时间流水记录；
 * 兼容上一版 `### YYYY-MM-DD` 小节格式与更早的 `## 股票` 下直接写字段的旧字段行。
 * 所有未识别的手写段落 / 备注原样保留，记录按时间正序输出（最新在最下面）。
 */
import { escapeTableCell, isTableSeparator, splitTableCells } from "./markdown-table";
import { isGpDate, parseGpRecordTime } from "./time";
import {
  GP_STATUSES,
  type GpEntryBlock,
  type GpRecordBlock,
  type GpReviewDocument,
  type GpSection,
  type GpStatus,
} from "./types";

const H1_PATTERN = /^#\s+(.+?)\s*#*\s*$/;
const H2_PATTERN = /^##\s+(.+?)\s*#*\s*$/;
const H3_DATE_PATTERN = /^###\s+(\d{4}-\d{2}-\d{2})\s*#*\s*$/;
const COLUMN_ALIAS_PATTERN = /^<!--\s*obplugin-gp-columns:\s*(\{[^]*\})\s*-->$/;

/** 读取目标文件顶部的「字段 ID → 列名」映射注释（坏内容当作没有映射） */
function parseColumnAliasComment(line: string): Record<string, string> | null {
  const match = COLUMN_ALIAS_PATTERN.exec(line.trim());
  if (!match) return null;
  try {
    const raw: unknown = JSON.parse(match[1]);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) result[key.trim()] = value.trim();
    }
    return result;
  } catch {
    return null;
  }
}

export function statusOfHeading(heading: string): GpStatus | null {
  return (GP_STATUSES as readonly string[]).includes(heading) ? (heading as GpStatus) : null;
}

/** 记录表首列表头：新版是「时间」，旧版是「日期」 */
function recordTimeColumnIndex(header: readonly string[]): number {
  const timeIndex = header.findIndex((cell) => cell === "时间");
  return timeIndex >= 0 ? timeIndex : header.indexOf("日期");
}

function isRecordTableStart(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index]?.trim() ?? "";
  if (!headerLine.startsWith("|")) return false;
  const separatorLine = lines[index + 1]?.trim() ?? "";
  if (!separatorLine.startsWith("|")) return false;
  const header = splitTableCells(headerLine);
  if (recordTimeColumnIndex(header) < 0) return false;
  return isTableSeparator(splitTableCells(separatorLine));
}

/** 旧 `### 日期` 小节里的 `- 字段：值` 行解析（缩进续行并入上一个字段） */
function parseLegacyRecordLines(lines: readonly string[]): {
  values: Record<string, string>;
  notes: string[];
} {
  const values: Record<string, string> = {};
  const notes: string[] = [];
  let label: string | null = null;
  for (const line of lines) {
    const match = line.match(/^\s*[-*]\s+(.+?)\s*[:：]\s*(.*)$/);
    if (match) {
      label = match[1].trim();
      values[label] = match[2].trim();
      continue;
    }
    if (label && /^\s{2,}\S/.test(line)) {
      values[label] = `${values[label]}\n${line.trim()}`;
      continue;
    }
    if (!line.trim()) continue;
    label = null;
    notes.push(line);
  }
  return { values, notes };
}

/**
 * 解析目标复盘文件：按 H1 切区块、H2 切股票小节；
 * 股票小节下的 Markdown 记录表格（表头含「时间」或旧「日期」）解析为每日记录；
 * 兼容上一版 `### YYYY-MM-DD` 小节格式（同样读成每日记录，写回统一输出表格）。
 */
export function parseReviewDocument(content: string): GpReviewDocument {
  const lines = content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const doc: GpReviewDocument = {
    preamble: [],
    sections: [],
    recordColumns: [],
    columnAliases: {},
  };
  let section: GpSection | null = null;
  let entry: GpEntryBlock | null = null;
  let legacyBlock: { date: string; lines: string[] } | null = null;

  const addColumns = (columns: readonly string[]): void => {
    for (const column of columns) {
      const label = column.trim();
      if (!label || label === "日期" || label === "时间" || doc.recordColumns.includes(label)) continue;
      doc.recordColumns.push(label);
    }
  };

  const flushLegacy = (): void => {
    if (!legacyBlock) return;
    const block = legacyBlock;
    legacyBlock = null;
    if (!entry) return;
    const parsed = parseLegacyRecordLines(block.lines);
    while (parsed.notes.length > 0 && parsed.notes[0].trim() === "") parsed.notes.shift();
    while (parsed.notes.length > 0 && parsed.notes[parsed.notes.length - 1].trim() === "") {
      parsed.notes.pop();
    }
    if (parsed.notes.length > 0) entry.lines.push(...parsed.notes);
    addColumns(Object.keys(parsed.values));
    entry.records.push({ time: block.date, values: parsed.values });
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];

    if (!section) {
      const aliases = parseColumnAliasComment(line);
      if (aliases) {
        doc.columnAliases = aliases;
        index += 1;
        continue;
      }
    }

    const h1 = line.match(H1_PATTERN);
    if (h1) {
      flushLegacy();
      section = { heading: h1[1].trim(), status: statusOfHeading(h1[1].trim()), intro: [], entries: [] };
      doc.sections.push(section);
      entry = null;
      index += 1;
      continue;
    }

    const h2 = line.match(H2_PATTERN);
    if (h2 && section) {
      flushLegacy();
      entry = { name: h2[1].trim(), lines: [], records: [] };
      section.entries.push(entry);
      index += 1;
      continue;
    }

    if (entry && !legacyBlock && isRecordTableStart(lines, index)) {
      const header = splitTableCells(lines[index]);
      const timeIndex = recordTimeColumnIndex(header);
      const columns = header.filter((_, cellIndex) => cellIndex !== timeIndex);
      addColumns(columns);
      let rowIndex = index + 2;
      while (rowIndex < lines.length && lines[rowIndex].trim().startsWith("|")) {
        const rowLine = lines[rowIndex];
        const cells = splitTableCells(rowLine);
        if (isTableSeparator(cells)) {
          rowIndex += 1;
          continue;
        }
        const time = parseGpRecordTime(cells[timeIndex] ?? "");
        if (!time) {
          // 时间为空且紧跟在某条记录下：识别为该记录的「追加修订行」（不带时间）
          if (!(cells[timeIndex] ?? "").trim() && entry.records.length > 0) {
            const revision: Record<string, string> = {};
            columns.forEach((column, columnIndex) => {
              const label = column.trim();
              if (!label) return;
              const cellIndex = columnIndex < timeIndex ? columnIndex : columnIndex + 1;
              revision[label] = cells[cellIndex] ?? "";
            });
            const parent = entry.records[entry.records.length - 1];
            parent.revisions = [...(parent.revisions ?? []), revision];
          } else {
            // 时间非法的行不猜、不丢，留作手写行原样保留
            entry.lines.push(rowLine);
          }
          rowIndex += 1;
          continue;
        }
        const values: Record<string, string> = {};
        columns.forEach((column, columnIndex) => {
          const label = column.trim();
          if (!label) return;
          const cellIndex = columnIndex < timeIndex ? columnIndex : columnIndex + 1;
          const value = cells[cellIndex] ?? "";
          if (value !== "") values[label] = value;
        });
        entry.records.push({ time, values });
        rowIndex += 1;
      }
      index = rowIndex;
      continue;
    }

    const h3 = line.match(H3_DATE_PATTERN);
    if (h3 && entry && isGpDate(h3[1])) {
      flushLegacy();
      legacyBlock = { date: h3[1], lines: [] };
      index += 1;
      continue;
    }

    if (legacyBlock) {
      legacyBlock.lines.push(line);
      index += 1;
      continue;
    }

    if (section) {
      if (entry) entry.lines.push(line);
      else section.intro.push(line);
    } else {
      doc.preamble.push(line);
    }
    index += 1;
  }
  flushLegacy();
  return doc;
}

/** 汇总记录表格的列顺序：文档记录的列顺序在前，其余出现过的键补在后面 */
function collectRecordColumns(doc: GpReviewDocument): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();
  const add = (column: string): void => {
    const label = column.trim();
    if (!label || label === "日期" || label === "时间" || seen.has(label)) return;
    seen.add(label);
    columns.push(label);
  };
  for (const column of doc.recordColumns) add(column);
  for (const section of doc.sections) {
    for (const entry of section.entries) {
      for (const record of entry.records) {
        for (const key of Object.keys(record.values)) add(key);
      }
    }
  }
  return columns;
}

/** 渲染回 Markdown；所有未识别的手写段落 / 备注都保留，记录按时间正序输出（最新在最下面） */
export function renderReviewDocument(doc: GpReviewDocument): string {
  const aliases = Object.entries(doc.columnAliases ?? {}).filter(([id, label]) => id && label);
  const out: string[] =
    aliases.length > 0
      ? [`<!-- obplugin-gp-columns: ${JSON.stringify(Object.fromEntries(aliases))} -->`, ...doc.preamble]
      : [...doc.preamble];
  const trimTrailingBlank = (): void => {
    while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  };
  const columns = collectRecordColumns(doc);
  const headerRow = `| ${["时间", ...columns].join(" | ")} |`;
  const separatorRow = `| ${["时间", ...columns].map(() => "---").join(" | ")} |`;

  for (const section of doc.sections) {
    trimTrailingBlank();
    if (out.length > 0) out.push("");
    out.push(`# ${section.heading}`);
    if (section.intro.length > 0) {
      out.push("", ...section.intro);
    }
    for (const entry of section.entries) {
      trimTrailingBlank();
      out.push("", `## ${entry.name}`);
      if (entry.lines.length > 0) {
        // 标题与正文之间统一留一个空行（旧文件可能紧贴标题写）
        if (entry.lines[0].trim() !== "") out.push("");
        out.push(...entry.lines);
        trimTrailingBlank();
      }
      if (entry.records.length > 0) {
        trimTrailingBlank();
        out.push("", headerRow, separatorRow);
        const records = [...entry.records].sort((a, b) => a.time.localeCompare(b.time));
        for (const record of records) {
          const cells = [record.time, ...columns.map((column) => record.values[column] ?? "")];
          out.push(`| ${cells.map((cell) => escapeTableCell(cell)).join(" | ")} |`);
          for (const revision of record.revisions ?? []) {
            const revCells = ["", ...columns.map((column) => revision[column] ?? "")];
            out.push(`| ${revCells.map((cell) => escapeTableCell(cell)).join(" | ")} |`);
          }
        }
      }
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
}

/** 保证目标文件有「候选 / 持有中 / 归档」三个一级标题（已存在的不动） */
export function ensureReviewTemplate(content: string): GpReviewDocument {
  const doc = parseReviewDocument(content);
  const seen = new Set(doc.sections.map((section) => section.status).filter(Boolean));
  for (const status of GP_STATUSES) {
    if (!seen.has(status)) {
      doc.sections.push({ heading: status, status, intro: [], entries: [] });
    }
  }
  return doc;
}

/** 深拷贝文档（所有写入函数先 clone 再改，保持调用方旧对象不可变） */
export function cloneDocument(doc: GpReviewDocument): GpReviewDocument {
  return {
    preamble: [...doc.preamble],
    recordColumns: [...doc.recordColumns],
    columnAliases: { ...(doc.columnAliases ?? {}) },
    sections: doc.sections.map((section) => ({
      ...section,
      intro: [...section.intro],
      entries: section.entries.map((entry) => ({
        name: entry.name,
        lines: [...entry.lines],
        records: entry.records.map((record) => ({
          time: record.time,
          values: { ...record.values },
          ...(record.revisions
            ? { revisions: record.revisions.map((revision) => ({ ...revision })) }
            : {}),
        })),
      })),
    })),
  };
}
