/**
 * GP复盘：数据源与目标复盘文件的纯逻辑（不依赖 obsidian / DOM）。
 *
 * 数据源是一张 Markdown 表格（表头含「左列 | 类型」，可加「ID」与「宽度」列）：
 * - ID 列可选，作为字段唯一标识；改了「左列」展示别名时，目标文件里该列按 ID 原地改名，
 *   不会新旧别名各留一列；没有 ID 列时以展示名作为标识（向后兼容）；
 * - 左列非空 = 定义一个字段；类型填「枚举」或「文本」；宽度填百分比（如 100% / 50%），
 *   留空则文本默认 100、枚举默认 50（完全不写「宽度」列时沿用旧的自适应布局）；
 * - 枚举字段下面「左列留空」的每一行，除 ID 列与「宽度」百分比外的非空单元格都是选项
 *   （兼容 `| | 红 |`、`| | | 红 |`、`| | 红 | |` 与带 ID 列的 `| | | 红 | |` 写法）。
 *
 * 目标复盘文件用三个一级标题分块：# 候选 / # 持有中 / # 归档；
 * 每只股票是一个 `## 股票名称` 小节，记录按时间流水追加成一张 Markdown 表格：
 *
 *   | 时间 | 机构热度 | 龙虎榜情况 | 说明 |
 *   | --- | --- | --- | --- |
 *   | 2026-12-23 09:05 | 红 | 振幅 | 早盘冲高卖一半 |
 *   | 2026-12-23 18:10 |  |  | 尾盘接回做T |
 *
 * 表头列由数据源字段固定（首列为「时间」，值为 `YYYY-MM-DD HH:mm`；兼容只有
 * `YYYY-MM-DD` 的旧日期行），一行一条、按时间正序（最新在最下面，追加式）；
 * 同一只股票同一天可以有多条。
 * 单元格内的 `|` 保存为 `\|`、换行保存为 `<br>`（数据源字段固定，所以不用小节）。
 * 兼容上一版 `### YYYY-MM-DD` + `- 字段：值` 小节与「日期」表头：解析后照常读成记录，
 * 下次写回统一输出「时间」表头；更早的 `## 股票` 下直接写字段的格式由
 * `migrateLegacyReviewEntries` 迁到首个记录。切换状态 = 把整个 `##` 小节
 * （含全部记录）搬到目标一级标题下，其它手写内容原样保留。
 */
export const GP_STATUSES = ["候选", "持有中", "归档"] as const;
export type GpStatus = (typeof GP_STATUSES)[number];

export interface GpField {
  /** 数据源「ID」列：字段唯一标识，改展示别名时用它对齐目标文件里的既有列 */
  id?: string;
  label: string;
  type: "enum" | "text";
  options: string[];
  /** 录入区宽度（百分比 1–100，来自数据源「宽度」列；未填则没有该属性） */
  width?: number;
}

export interface GpDataSource {
  title: string;
  fields: GpField[];
}

export interface GpRecordBlock {
  /** `YYYY-MM-DD HH:mm`；旧数据只有 `YYYY-MM-DD`（无时刻） */
  time: string;
  /** 字段名 → 单元格值（空单元格不存键；表格之外的旧列也原样保留） */
  values: Record<string, string>;
  /** 追加修订：每条是该记录下方「不带时间」的行，保留原记录、只叠加修改值 */
  revisions?: Record<string, string>[];
}

export interface GpEntryBlock {
  name: string;
  /** 不在记录表格里的手写行（备注 / 尚未迁移的旧字段行） */
  lines: string[];
  /** 时间流水记录，表格输入顺序（渲染时按时间正序，最新在最下面） */
  records: GpRecordBlock[];
}

export interface GpSection {
  heading: string;
  status: GpStatus | null;
  intro: string[];
  entries: GpEntryBlock[];
}

export interface GpReviewDocument {
  preamble: string[];
  sections: GpSection[];
  /** 记录表格的字段列顺序（不含「日期」列；数据源字段在前，旧列保留在后） */
  recordColumns: string[];
  /** 字段 ID → 当前展示列名；改「左列」别名时据此原地改名，不产生重复列 */
  columnAliases: Record<string, string>;
}

export interface GpRecordView {
  time: string;
  /** 当前有效值（原记录叠加全部追加修订） */
  fields: Record<string, string>;
  /** 原始记录值（用于把过时项画删除线） */
  originalFields: Record<string, string>;
  revisions: Record<string, string>[];
}

export interface GpEntryView {
  name: string;
  status: GpStatus | null;
  records: GpRecordView[];
  /** 推算的建仓时间（最早一条「建仓」动作；找不到则最早一条流水） */
  openedTime: string;
  /** 旧格式（无日期记录）遗留在 `##` 下的字段值，用于迁移前兜底展示 */
  legacyFields: Record<string, string>;
}

const H1_PATTERN = /^#\s+(.+?)\s*#*\s*$/;
const H2_PATTERN = /^##\s+(.+?)\s*#*\s*$/;
const H3_DATE_PATTERN = /^###\s+(\d{4}-\d{2}-\d{2})\s*#*\s*$/;
const RECORD_TIME_PATTERN = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}):(\d{2}))?$/;
const FENCE_PATTERN = /^\s*(?:```|~~~)/;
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

/** 校验 YYYY-MM-DD 是否为真实存在的日期 */
export function isGpDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** 本地时区的 YYYY-MM-DD（不要用 toISOString，UTC 会跨日） */
export function formatGpDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 本地时区的 `YYYY-MM-DD HH:mm`（流水记录时间） */
export function formatGpDateTime(date: Date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${formatGpDate(date)} ${hours}:${minutes}`;
}

/**
 * 规范化记录时间：`YYYY-MM-DD HH:mm` 或旧的纯日期 `YYYY-MM-DD`；
 * 日期非法或时刻越界返回 null。
 */
export function parseGpRecordTime(value: string): string | null {
  const trimmed = value.trim().replace(/\s+/g, " ");
  const match = RECORD_TIME_PATTERN.exec(trimmed);
  if (!match || !isGpDate(match[1])) return null;
  if (match[2] === undefined) return match[1];
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 23 || minutes > 59) return null;
  return `${match[1]} ${match[2]}:${match[3]}`;
}

/** 流水记录日期（YYYY-MM-DD） */
export function recordDatePart(time: string): string {
  return parseGpRecordTime(time)?.slice(0, 10) ?? time;
}

/** 流水记录时刻（HH:mm）；旧纯日期记录返回空串 */
export function recordClockPart(time: string): string {
  const normalized = parseGpRecordTime(time);
  return normalized && normalized.length > 10 ? normalized.slice(11) : "";
}

/** 追加记录时避免同一分钟撞键：已存在同一时间则顺延 1 分钟（最多试探一天） */
export function resolveRecordTime(
  existing: readonly Pick<GpRecordBlock, "time">[],
  base: string = formatGpDateTime(),
): string {
  let current = parseGpRecordTime(base) ?? parseGpRecordTime(formatGpDate()) ?? formatGpDateTime();
  for (let attempt = 0; attempt < 1440; attempt += 1) {
    if (!existing.some((record) => record.time === current)) return current;
    const [datePart, clock = "00:00"] = current.split(" ");
    const [year, month, day] = datePart.split("-").map(Number);
    const [hours, minutes] = clock.split(":").map(Number);
    current = formatGpDateTime(new Date(year, month - 1, day, hours, minutes + 1));
  }
  return current;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells: readonly string[]): boolean {
  return (
    cells.length >= 2 &&
    cells.every((cell) => cell === "" || /^:?-{3,}:?$/.test(cell))
  );
}

/** 记录表格的分隔行可以只有一列（只有「日期」列时） */
function isTableSeparator(cells: readonly string[]): boolean {
  return cells.length >= 1 && cells.every((cell) => cell === "" || /^:?-{3,}:?$/.test(cell));
}

/** 解析「宽度」列：空白 → undefined；非空必须是 1–100 的百分比数字 */
function parseGpFieldWidth(raw: string, label: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*(%?)$/.exec(trimmed);
  if (!match) {
    throw new Error(`数据源字段「${label}」的宽度应填百分比（如 100% / 50%）`);
  }
  const width = Number(match[1]);
  if (!Number.isFinite(width) || width <= 0 || width > 100) {
    throw new Error(`数据源字段「${label}」的宽度需在 1%–100% 之间`);
  }
  return Math.round(width * 100) / 100;
}

/**
 * 字段在录入区占的百分比宽度（1–100，供 100 列网格 `gridColumn: span N` 使用）：
 * 显式「宽度」优先，否则文本默认整行、枚举默认半行。
 */
export function resolveGpFieldSpan(field: Pick<GpField, "type" | "width">): number {
  const raw = field.width ?? (field.type === "text" ? 100 : 50);
  return Math.min(100, Math.max(1, Math.round(raw)));
}

/** 解析数据源表格；表头 / 分隔行 / 枚举选项缺失或 ID 重复时给出明确报错 */
export function parseGpDataSource(content: string): GpDataSource {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const heading = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const title = heading ? heading.replace(/^#{1,6}\s+/, "").trim() : "GP复盘数据源";

  let headerIndex = -1;
  let leftIndex = -1;
  let typeIndex = -1;
  /** 「ID」列下标（可选；-1 表示没有该列） */
  let idIndex = -1;
  /** 「宽度」列下标（可选；-1 表示没有该列） */
  let widthColumnIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const cells = splitRow(lines[i]);
    if (cells.length < 2) continue;
    const names = cells.map((cell) => cell.replace(/\s/g, "").toLowerCase());
    const left = names.indexOf("左列");
    const type = names.indexOf("类型");
    if (left < 0 || type < 0 || left === type) continue;
    headerIndex = i;
    leftIndex = left;
    typeIndex = type;
    idIndex = names.findIndex((name, index) => name === "id" && index !== left && index !== type);
    widthColumnIndex = names.findIndex(
      (name, index) =>
        index > Math.max(left, type) && (name === "宽度" || name === "width"),
    );
    break;
  }
  if (headerIndex < 0) {
    throw new Error("数据源里找不到表头含「左列 | 类型」的 Markdown 表格");
  }
  const separatorIndex = headerIndex + 1;
  if (separatorIndex >= lines.length || !isSeparatorRow(splitRow(lines[separatorIndex]))) {
    throw new Error("数据源表格缺少分隔行（表头下一行应为 | --- | --- |）");
  }

  const fields: GpField[] = [];
  const seenIds = new Set<string>();
  for (let i = separatorIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) {
      if (fields.length > 0) break;
      continue;
    }
    const cells = splitRow(line);
    if (isSeparatorRow(cells)) continue;
    const left = cells[leftIndex] ?? "";
    const type = cells[typeIndex] ?? "";
    if (left) {
      const id = idIndex >= 0 ? (cells[idIndex] ?? "").trim() : "";
      if (id) {
        if (seenIds.has(id)) throw new Error(`数据源字段 ID「${id}」重复，ID 必须唯一`);
        seenIds.add(id);
      }
      const isEnum = type === "枚举" || type.toLowerCase() === "enum";
      const width = parseGpFieldWidth(
        widthColumnIndex >= 0 ? (cells[widthColumnIndex] ?? "") : "",
        left,
      );
      fields.push({
        ...(id ? { id } : {}),
        label: left,
        type: isEnum ? "enum" : "text",
        options: [],
        ...(width !== undefined ? { width } : {}),
      });
    } else {
      const current = fields[fields.length - 1];
      // 选项行：跳过 ID / 左列 / 宽度百分比单元格，其余非空单元格都是选项
      const options = cells.filter((cell, columnIndex) => {
        if (cell === "") return false;
        if (columnIndex === idIndex || columnIndex === leftIndex) return false;
        if (
          columnIndex === widthColumnIndex &&
          /^\d+(?:\.\d+)?\s*%?$/.test(cell.trim())
        ) {
          return false;
        }
        return true;
      });
      if (current && current.type === "enum") {
        for (const option of options) {
          if (!current.options.includes(option)) current.options.push(option);
        }
      }
    }
  }
  if (fields.length === 0) throw new Error("数据源表格没有解析出任何字段");
  for (const field of fields) {
    if (field.type === "enum" && field.options.length === 0) {
      throw new Error(
        `数据源字段「${field.label}」标为枚举，但下面没有列出选项（左列留空、后续列填选项）`,
      );
    }
  }
  return { title, fields };
}

export function statusOfHeading(heading: string): GpStatus | null {
  return (GP_STATUSES as readonly string[]).includes(heading) ? (heading as GpStatus) : null;
}

const BR_PATTERN = /<br\s*\/?>/gi;

/** 拆分记录表格行：支持 `\|` 转义（不能按裸 `|` split） */
function splitTableCells(line: string): string[] {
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
function escapeCell(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .trim()
    .replace(/\|/g, "\\|")
    .replace(/\n/g, "<br>");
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
 * 股票小节下的 Markdown 记录表格（表头含「日期」）解析为每日记录；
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
          out.push(`| ${cells.map((cell) => escapeCell(cell)).join(" | ")} |`);
          for (const revision of record.revisions ?? []) {
            const revCells = ["", ...columns.map((column) => revision[column] ?? "")];
            out.push(`| ${revCells.map((cell) => escapeCell(cell)).join(" | ")} |`);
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fieldPattern(label: string): RegExp {
  return new RegExp(`^[-*]\\s+${escapeRegExp(label)}\\s*[:：]\\s*(.*)$`);
}

function fenceState(lines: readonly string[]): boolean[] {
  let inside = false;
  return lines.map((line) => {
    if (FENCE_PATTERN.test(line)) inside = !inside;
    return inside;
  });
}

/** 找到字段行及其缩进续行的范围（跳过代码围栏） */
function locateField(
  lines: readonly string[],
  label: string,
): { start: number; end: number; value: string } | null {
  const pattern = fieldPattern(label);
  const fences = fenceState(lines);
  for (let i = 0; i < lines.length; i += 1) {
    if (fences[i]) continue;
    const match = lines[i].match(pattern);
    if (!match) continue;
    const parts = [match[1].trim()];
    let end = i + 1;
    while (end < lines.length && !fences[end] && /^\s{2,}\S/.test(lines[end])) {
      parts.push(lines[end].trim());
      end += 1;
    }
    return { start: i, end, value: parts.join("\n") };
  }
  return null;
}

/** 读取股票小节里某个旧字段的值（支持多行缩进续行） */
export function getEntryFieldValue(
  entry: Pick<GpEntryBlock, "lines">,
  label: string,
): string {
  return locateField(entry.lines, label)?.value ?? "";
}

/** 读取某条每日记录里某个字段的值 */
export function getRecordFieldValue(record: Pick<GpRecordBlock, "values">, label: string): string {
  return record.values[label] ?? "";
}

/** 把一个字段值渲染成 `- 字段：值` 行（多行值用两个空格缩进续行） */
function fieldLines(label: string, value: string): string[] {
  const trimmed = value.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return [];
  return trimmed
    .split("\n")
    .map((line, index) => (index === 0 ? `- ${label}：${line}` : `  ${line}`));
}

/** 写入 / 更新 / 清空某个旧字段行；多行值以两个空格缩进续行，其它手写行不动 */
export function setEntryFieldValue(lines: readonly string[], label: string, value: string): string[] {
  const result = [...lines];
  const found = locateField(result, label);
  const rendered = fieldLines(label, value);
  if (found) {
    result.splice(found.start, found.end - found.start, ...rendered);
    return result;
  }
  if (rendered.length === 0) return result;
  let insertAt = 0;
  while (insertAt < result.length && result[insertAt].trim() === "") insertAt += 1;
  result.splice(insertAt, 0, ...rendered);
  return result;
}

function pickFields(lines: readonly string[], fields: readonly GpField[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.label] = locateField(lines, field.label)?.value ?? "";
  }
  return values;
}

/** 给界面列出三个状态下的股票及各日期记录 / 字段值 */
/** 推算建仓时间：优先最早一条含「建仓」的动作，否则退回最早一条流水；无记录返回空串 */
export function entryOpenedTime(
  entry: GpEntryBlock,
  fields: readonly GpField[] = [],
): string {
  const records = [...entry.records].sort((a, b) => a.time.localeCompare(b.time));
  if (records.length === 0) return "";
  const actionLabel =
    fields.find((field) => field.id?.toLowerCase() === "action")?.label ??
    fields.find((field) => field.label.includes("动作"))?.label ??
    fields.find((field) => field.type === "enum")?.label;
  const opened = records.find((record) =>
    actionLabel
      ? (record.values[actionLabel] ?? "").includes("建仓")
      : Object.values(record.values).some((value) => value.includes("建仓")),
  );
  return (opened ?? records[0]).time;
}

/** 按建仓时间升序排好每个状态下的股票小节（早建仓在上、晚建仓在下，无记录排末尾） */
export function sortReviewEntriesByOpenTime(
  doc: GpReviewDocument,
  fields: readonly GpField[] = [],
): GpReviewDocument {
  const next = cloneDoc(doc);
  for (const section of next.sections) {
    if (!section.status) continue;
    section.entries.sort((a, b) => {
      const ta = entryOpenedTime(a, fields);
      const tb = entryOpenedTime(b, fields);
      if (!ta && !tb) return 0;
      if (!ta) return 1;
      if (!tb) return -1;
      return ta.localeCompare(tb) || a.name.localeCompare(b.name);
    });
  }
  return next;
}

export function listReviewEntries(
  doc: GpReviewDocument,
  fields: readonly GpField[] = [],
): GpEntryView[] {
  const views: GpEntryView[] = [];
  for (const section of doc.sections) {
    for (const entry of section.entries) {
      views.push({
        name: entry.name,
        status: section.status,
        openedTime: entryOpenedTime(entry, fields),
        records: entry.records.map((record) => {
          const effective = effectiveRecordFields(record);
          const recordFields: Record<string, string> = {};
          const originalFields: Record<string, string> = {};
          for (const field of fields) {
            const alias = field.id ? doc.columnAliases?.[field.id] : undefined;
            const pick = (source: Record<string, string>): string =>
              source[field.label] ?? (alias ? source[alias] ?? "" : "");
            recordFields[field.label] = pick(effective);
            originalFields[field.label] = pick(record.values);
          }
          return {
            time: record.time,
            fields: recordFields,
            originalFields,
            revisions: record.revisions ?? [],
          };
        }),
        legacyFields: pickFields(entry.lines, fields),
      });
    }
  }
  return views;
}

function cloneDoc(doc: GpReviewDocument): GpReviewDocument {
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

const IMAGE_EMBED_PATTERN = /!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\)/;

/** 该股票小节是否已有复盘图片（维基或 Markdown 图片嵌入） */
export function hasReviewEntryScreenshot(doc: GpReviewDocument, name: string): boolean {
  for (const section of doc.sections) {
    const entry = section.entries.find((item) => item.name === name);
    if (entry) return entry.lines.some((line) => IMAGE_EMBED_PATTERN.test(line));
  }
  return false;
}

/** 给 Obsidian 图片嵌入补 `|500` 宽度限制；已有尺寸 / 别名则保留不动 */
export function withGpImageWidth(link: string, width = 500): string {
  const trimmed = link.trim();
  if (trimmed.startsWith("![[") && trimmed.endsWith("]]")) {
    const inner = trimmed.slice(3, -2);
    return inner.includes("|") ? trimmed : `![[${inner}|${width}]]`;
  }
  const md = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(trimmed);
  if (md && !md[1].includes("|")) return `![${md[1]}|${width}](${md[2]})`;
  return trimmed;
}

const GP_SCREENSHOT_EMBED = /!\[\[GP截图-[^\]]+\]\]|!\[[^\]]*\]\([^)]*GP截图-[^)]+\)/g;

/** 打开时把旧版已插入、尚未带 |500 的复盘截图补齐宽度限制 */
export function normalizeGpScreenshotWidths(doc: GpReviewDocument): GpReviewDocument {
  let changed = false;
  const next = cloneDoc(doc);
  for (const section of next.sections) {
    for (const entry of section.entries) {
      entry.lines = entry.lines.map((line) =>
        line.replace(GP_SCREENSHOT_EMBED, (embed) => {
          const sized = withGpImageWidth(embed);
          if (sized !== embed) changed = true;
          return sized;
        }),
      );
    }
  }
  return changed ? next : doc;
}

/** 在指定股票小节追加若干行（如操作截图链接），保留原有流水表与手写内容 */
export function appendReviewEntryLines(
  doc: GpReviewDocument,
  name: string,
  lines: readonly string[],
): GpReviewDocument {
  const cleaned = lines.map((line) => line.trim()).filter(Boolean);
  if (cleaned.length === 0) return doc;
  const next = cloneDoc(doc);
  for (const section of next.sections) {
    const entry = section.entries.find((item) => item.name === name);
    if (!entry) continue;
    while (entry.lines.length > 0 && entry.lines[entry.lines.length - 1].trim() === "") {
      entry.lines.pop();
    }
    if (entry.lines.length > 0) entry.lines.push("");
    entry.lines.push(...cleaned);
    return next;
  }
  return doc;
}

/**
 * 按数据源 ID 对齐记录表格列名：同一 ID 的列按新「左列」原地改名并迁移值，
 * 不再出现新旧别名各一列；没有 ID 的旧字段按展示名对齐。映射写入文档顶部注释，
 * 下次打开或再次改别名仍能识别。数据源已删掉的列保留在末尾，不丢值。
 */
export function syncGpRecordColumns(
  doc: GpReviewDocument,
  fields: readonly GpField[],
): GpReviewDocument {
  if (fields.length === 0) return doc;
  const aliases = doc.columnAliases ?? {};
  const renames = new Map<string, string>();
  const claimed = new Set<string>();
  const nextAliases: Record<string, string> = {};

  for (const field of fields) {
    const mapped = field.id ? aliases[field.id] : undefined;
    const candidates = [mapped, field.label].filter(
      (label): label is string =>
        !!label && doc.recordColumns.includes(label) && !claimed.has(label),
    );
    const matched = candidates[0];
    if (matched) {
      claimed.add(matched);
      if (matched !== field.label) renames.set(matched, field.label);
    }
    if (field.id) nextAliases[field.id] = field.label;
  }

  const renameKey = (column: string): string => {
    let current = column;
    const visited = new Set<string>();
    while (renames.has(current) && !visited.has(current)) {
      visited.add(current);
      current = renames.get(current) ?? current;
    }
    return current;
  };

  const next = cloneDoc(doc);
  next.recordColumns = doc.recordColumns.map(renameKey);
  for (const section of next.sections) {
    for (const entry of section.entries) {
      for (const record of entry.records) {
        const values: Record<string, string> = {};
        for (const [key, value] of Object.entries(record.values)) {
          const renamed = renameKey(key);
          if (!values[renamed]) values[renamed] = value;
        }
        record.values = values;
      }
    }
  }

  const seen = new Set<string>();
  const deduped = next.recordColumns.filter((column) => {
    if (seen.has(column)) return false;
    seen.add(column);
    return true;
  });
  const orderedLabels = Array.from(new Set(fields.map((field) => field.label)));
  next.recordColumns = [
    ...orderedLabels,
    ...deduped.filter((column) => !orderedLabels.includes(column)),
  ];
  next.columnAliases = nextAliases;
  return renderReviewDocument(next) === renderReviewDocument(doc) ? doc : next;
}

function findEntry(
  doc: GpReviewDocument,
  name: string,
): { sectionIndex: number; entryIndex: number } | null {
  const target = name.trim();
  for (let sectionIndex = 0; sectionIndex < doc.sections.length; sectionIndex += 1) {
    const entries = doc.sections[sectionIndex].entries;
    const entryIndex = entries.findIndex((entry) => entry.name.trim() === target);
    if (entryIndex >= 0) return { sectionIndex, entryIndex };
  }
  return null;
}

function statusSection(doc: GpReviewDocument, status: GpStatus): number {
  const existing = doc.sections.findIndex((section) => section.status === status);
  if (existing >= 0) return existing;
  doc.sections.push({ heading: status, status, intro: [], entries: [] });
  return doc.sections.length - 1;
}

/**
 * 兼容旧格式（没有每日记录、字段直接写在 `## 股票` 下）：
 * 把数据源字段迁到一条 fallbackDate 的每日记录里；不认识的手写行留在原处。
 * 没有旧字段的股票不动。（上一版 `### 日期` 格式在 parseReviewDocument 里已读成每日记录）
 */
export function migrateLegacyReviewEntries(
  doc: GpReviewDocument,
  fields: readonly GpField[],
  fallbackDate: string,
): GpReviewDocument {
  if (fields.length === 0) return doc;
  const date = isGpDate(fallbackDate) ? fallbackDate : formatGpDate(new Date());
  // 改过展示别名的字段，旧 `- 字段：值` 行仍用旧标签，迁移时一并认出来
  const legacyLabels = new Map(
    fields.map((field) => [
      field.label,
      field.id ? (doc.columnAliases?.[field.id] ?? field.label) : field.label,
    ]),
  );
  const next = cloneDoc(syncGpRecordColumns(doc, fields));
  let changed = false;

  for (const section of next.sections) {
    for (const entry of section.entries) {
      if (entry.records.length > 0) continue;
      const values: Record<string, string> = {};
      for (const field of fields) {
        const value = getEntryFieldValue(entry, legacyLabels.get(field.label) ?? field.label).trim();
        if (value) values[field.label] = value;
      }
      if (Object.keys(values).length === 0) continue;

      const lines = [...entry.lines];
      for (const field of fields) {
        const found = locateField(lines, legacyLabels.get(field.label) ?? field.label);
        if (found) lines.splice(found.start, found.end - found.start);
      }
      entry.lines = lines;
      entry.records.push({ time: date, values });
      const labels = fields.map((field) => field.label);
      if (next.recordColumns.length === 0) {
        next.recordColumns = [...labels];
      } else {
        for (const label of labels) {
          if (!next.recordColumns.includes(label)) next.recordColumns.push(label);
        }
      }
      changed = true;
    }
  }
  return changed ? next : doc;
}

/** 切换股票状态：把整个 H2 小节（含全部日期记录）搬到目标一级标题下 */
export function moveReviewEntry(
  doc: GpReviewDocument,
  name: string,
  status: GpStatus,
): GpReviewDocument {
  const found = findEntry(doc, name);
  if (!found) return doc;
  const next = cloneDoc(doc);
  const [block] = next.sections[found.sectionIndex].entries.splice(found.entryIndex, 1);
  const targetIndex = statusSection(next, status);
  next.sections[targetIndex].entries.push(block);
  return next;
}

function normalizeValue(value: string | undefined): string {
  return (value ?? "").replace(/\r\n/g, "\n").trim();
}

function ensureColumns(
  doc: GpReviewDocument,
  fields: readonly GpField[] | undefined,
  values: Record<string, string>,
): void {
  const orderedLabels = (fields ?? []).map((field) => field.label);
  const keys = [
    ...orderedLabels,
    ...Object.keys(values).filter((key) => !orderedLabels.includes(key)),
  ];
  const existingColumns = [...doc.recordColumns];
  for (const key of keys) {
    if (key && !existingColumns.includes(key)) existingColumns.push(key);
  }
  doc.recordColumns = [
    ...orderedLabels,
    ...existingColumns.filter((column) => !orderedLabels.includes(column)),
  ];
}

/** 只建一只空股票条目（独立于记录，用于「新增股票」；同名已存在则原样返回） */
export function addReviewEntry(
  doc: GpReviewDocument,
  name: string,
  status: GpStatus,
): GpReviewDocument {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("股票名称不能为空");
  if (findEntry(doc, trimmed)) return doc;
  const next = cloneDoc(doc);
  const targetIndex = statusSection(next, status);
  next.sections[targetIndex].entries.push({ name: trimmed, lines: [], records: [] });
  return next;
}

/**
 * 追加一条时间流水记录（不覆盖已有记录）；previousName 用于重命名（保留全部记录与状态）。
 * 同一分钟撞时间时调用方先用 `resolveRecordTime()` 顺延。
 */
export function addReviewRecord(
  doc: GpReviewDocument,
  options: {
    status: GpStatus;
    name: string;
    time: string;
    values: Record<string, string>;
    fields?: readonly GpField[];
    previousName?: string;
  },
): GpReviewDocument {
  const name = options.name.trim();
  if (!name) throw new Error("股票名称不能为空");
  const time = parseGpRecordTime(options.time);
  if (!time) throw new Error("记录时间格式应为 YYYY-MM-DD HH:mm");
  if (time.length <= 10) throw new Error("记录时间需要精确到分钟（YYYY-MM-DD HH:mm）");
  const sourceName = options.previousName?.trim() || name;
  const base = options.fields ? syncGpRecordColumns(doc, options.fields) : doc;
  const next = cloneDoc(base);
  let found = findEntry(next, sourceName);
  if (!found) {
    const targetIndex = statusSection(next, options.status);
    next.sections[targetIndex].entries.push({ name, lines: [], records: [] });
    found = { sectionIndex: targetIndex, entryIndex: next.sections[targetIndex].entries.length - 1 };
  }

  const sourceSection = next.sections[found.sectionIndex];
  const entry = sourceSection.entries[found.entryIndex];
  if (entry.name !== name) entry.name = name;

  ensureColumns(next, options.fields, options.values);
  const values: Record<string, string> = {};
  for (const [key, raw] of Object.entries(options.values)) {
    const value = normalizeValue(raw);
    if (value !== "") values[key] = value;
  }
  entry.records.push({ time, values });
  entry.records.sort((a, b) => a.time.localeCompare(b.time));

  const targetIndex = statusSection(next, options.status);
  if (found.sectionIndex !== targetIndex) {
    sourceSection.entries.splice(found.entryIndex, 1);
    next.sections[targetIndex].entries.push(entry);
  }
  return next;
}

/** 修改某一条已有流水记录的字段值（记录时间不变；空值删除该字段；旧列其它值保留） */
/** 原记录叠加所有追加修订后的当前字段值 */
export function effectiveRecordFields(record: GpRecordBlock): Record<string, string> {
  const result: Record<string, string> = { ...record.values };
  for (const revision of record.revisions ?? []) {
    for (const [key, value] of Object.entries(revision)) result[key] = value;
  }
  return result;
}

/** 给指定记录追加一条不带时间的修订行，原记录行原样保留 */
export function appendReviewRecordRevision(
  doc: GpReviewDocument,
  options: {
    name: string;
    time: string;
    values: Record<string, string>;
    fields?: readonly GpField[];
  },
): GpReviewDocument {
  const found = findEntry(doc, options.name);
  if (!found) return doc;
  const entry = doc.sections[found.sectionIndex].entries[found.entryIndex];
  if (!entry.records.some((item) => item.time === options.time)) return doc;
  const base = options.fields ? syncGpRecordColumns(doc, options.fields) : doc;
  const next = cloneDoc(base);
  const nextEntry = next.sections[found.sectionIndex].entries[found.entryIndex];
  const nextRecord = nextEntry.records.find((item) => item.time === options.time);
  if (!nextRecord) return doc;
  const labels = [
    ...(options.fields ?? []).map((field) => field.label),
    ...Object.keys(options.values).filter((key) => !(options.fields ?? []).some((field) => field.label === key)),
  ];
  const revision: Record<string, string> = {};
  for (const label of labels) revision[label] = normalizeValue(options.values[label]);
  if (!Object.values(revision).some((value) => value !== "")) return doc;
  nextRecord.revisions = [...(nextRecord.revisions ?? []), revision];
  ensureColumns(next, options.fields, options.values);
  return next;
}

export function updateReviewRecord(
  doc: GpReviewDocument,
  options: {
    name: string;
    time: string;
    values: Record<string, string>;
    fields?: readonly GpField[];
  },
): GpReviewDocument {
  const found = findEntry(doc, options.name);
  if (!found) return doc;
  const entry = doc.sections[found.sectionIndex].entries[found.entryIndex];
  const record = entry.records.find((item) => item.time === options.time);
  if (!record) return doc;
  const base = options.fields ? syncGpRecordColumns(doc, options.fields) : doc;
  const next = cloneDoc(base);
  const nextEntry = next.sections[found.sectionIndex].entries[found.entryIndex];
  const nextRecord = nextEntry.records.find((item) => item.time === options.time);
  if (!nextRecord) return doc;
  const labels = new Set([
    ...(options.fields ?? []).map((field) => field.label),
    ...Object.keys(options.values),
  ]);
  for (const key of labels) {
    const value = normalizeValue(options.values[key]);
    if (value === "") delete nextRecord.values[key];
    else nextRecord.values[key] = value;
  }
  ensureColumns(next, options.fields, options.values);
  return next;
}

/** 删除某只股票的某一条流水记录；其它记录与手写内容保留 */
export function deleteReviewRecord(
  doc: GpReviewDocument,
  name: string,
  time: string,
): GpReviewDocument {
  const found = findEntry(doc, name);
  if (!found) return doc;
  const next = cloneDoc(doc);
  const entry = next.sections[found.sectionIndex].entries[found.entryIndex];
  const before = entry.records.length;
  entry.records = entry.records.filter((record) => record.time !== time);
  return entry.records.length === before ? doc : next;
}

/** 删除股票小节（含全部日期记录） */
export function deleteReviewEntry(doc: GpReviewDocument, name: string): GpReviewDocument {
  const found = findEntry(doc, name);
  if (!found) return doc;
  const next = cloneDoc(doc);
  next.sections[found.sectionIndex].entries.splice(found.entryIndex, 1);
  return next;
}
