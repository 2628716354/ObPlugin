/**
 * GP复盘：数据源与目标复盘文件的纯逻辑（不依赖 obsidian / DOM）。
 *
 * 数据源是一张 Markdown 表格（表头「左列 | 类型」）：
 * - 左列非空 = 定义一个字段；类型填「枚举」或「文本」；
 * - 枚举字段下面「左列留空」的每一行，类型列之后的非空单元格都是选项
 *   （兼容 2 列 `| | 红 |` 与 3 列 `| | | 红 |` 两种写法）。
 *
 * 目标复盘文件用三个一级标题分块：# 候选 / # 持有中 / # 归档；
 * 每只股票是一个 `## 股票名称` 小节；股票需要每天跟踪，所以每天一条记录：
 * `### YYYY-MM-DD` 小节，字段写成 `- 字段：值`（支持多行缩进续行）。
 * 旧格式（`## 股票` 下直接写字段，没有日期小节）由 `migrateLegacyReviewEntries`
 * 在打开界面时迁到首个日期记录；切换状态 = 把整个 `##` 小节（含全部日期记录）
 * 搬到目标一级标题下，其它手写内容原样保留。
 */
export const GP_STATUSES = ["候选", "持有中", "归档"] as const;
export type GpStatus = (typeof GP_STATUSES)[number];

export interface GpField {
  label: string;
  type: "enum" | "text";
  options: string[];
}

export interface GpDataSource {
  title: string;
  fields: GpField[];
}

export interface GpRecordBlock {
  /** YYYY-MM-DD */
  date: string;
  /** `### 日期` 标题之后的原始行（保留用户手写备注） */
  lines: string[];
}

export interface GpEntryBlock {
  name: string;
  /** 不在任何日期小节下的原始行（手写备注 / 尚未迁移的旧字段） */
  lines: string[];
  /** 每日记录，文件里按日期倒序排列 */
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
}

export interface GpRecordView {
  date: string;
  fields: Record<string, string>;
}

export interface GpEntryView {
  name: string;
  status: GpStatus | null;
  records: GpRecordView[];
  /** 旧格式（无日期小节）遗留在 `##` 下的字段值，用于迁移前兜底展示 */
  legacyFields: Record<string, string>;
}

const H1_PATTERN = /^#\s+(.+?)\s*#*\s*$/;
const H2_PATTERN = /^##\s+(.+?)\s*#*\s*$/;
const H3_DATE_PATTERN = /^###\s+(\d{4}-\d{2}-\d{2})\s*#*\s*$/;
const FENCE_PATTERN = /^\s*(?:```|~~~)/;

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

/** 解析数据源表格；表头 / 分隔行 / 枚举选项缺失时给出明确报错 */
export function parseGpDataSource(content: string): GpDataSource {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const heading = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const title = heading ? heading.replace(/^#{1,6}\s+/, "").trim() : "GP复盘数据源";

  let headerIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const cells = splitRow(lines[i]);
    if (cells.length < 2) continue;
    if (cells[0].replace(/\s/g, "") === "左列" && cells[1].replace(/\s/g, "") === "类型") {
      headerIndex = i;
      break;
    }
  }
  if (headerIndex < 0) {
    throw new Error("数据源里找不到表头为「左列 | 类型」的 Markdown 表格");
  }
  const separatorIndex = headerIndex + 1;
  if (separatorIndex >= lines.length || !isSeparatorRow(splitRow(lines[separatorIndex]))) {
    throw new Error("数据源表格缺少分隔行（表头下一行应为 | --- | --- |）");
  }

  const fields: GpField[] = [];
  for (let i = separatorIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) {
      if (fields.length > 0) break;
      continue;
    }
    const cells = splitRow(line);
    if (isSeparatorRow(cells)) continue;
    const left = cells[0] ?? "";
    const type = cells[1] ?? "";
    if (left) {
      const isEnum = type === "枚举" || type.toLowerCase() === "enum";
      fields.push({ label: left, type: isEnum ? "enum" : "text", options: [] });
    } else {
      const current = fields[fields.length - 1];
      // 选项行：2 列写法在类型列，3 列及以上写法在类型列之后的列
      const options = cells.slice(1).filter((cell) => cell !== "");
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

/** 解析目标复盘文件：按 H1 切区块，H2 切股票小节，H3 日期切每日记录 */
export function parseReviewDocument(content: string): GpReviewDocument {
  const lines = content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const doc: GpReviewDocument = { preamble: [], sections: [] };
  let section: GpSection | null = null;
  let entry: GpEntryBlock | null = null;
  let record: GpRecordBlock | null = null;

  for (const line of lines) {
    const h1 = line.match(H1_PATTERN);
    if (h1) {
      section = {
        heading: h1[1].trim(),
        status: statusOfHeading(h1[1].trim()),
        intro: [],
        entries: [],
      };
      doc.sections.push(section);
      entry = null;
      record = null;
      continue;
    }
    const h2 = line.match(H2_PATTERN);
    if (h2 && section) {
      entry = { name: h2[1].trim(), lines: [], records: [] };
      section.entries.push(entry);
      record = null;
      continue;
    }
    const h3 = line.match(H3_DATE_PATTERN);
    if (h3 && entry && isGpDate(h3[1])) {
      record = { date: h3[1], lines: [] };
      entry.records.push(record);
      continue;
    }
    if (section) {
      if (record) record.lines.push(line);
      else if (entry) entry.lines.push(line);
      else section.intro.push(line);
    } else {
      doc.preamble.push(line);
    }
  }
  return doc;
}

/** 渲染回 Markdown；所有未识别的段落 / 备注都保留 */
export function renderReviewDocument(doc: GpReviewDocument): string {
  const out: string[] = [...doc.preamble];
  const trimTrailingBlank = (): void => {
    while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  };

  for (const section of doc.sections) {
    trimTrailingBlank();
    if (out.length > 0) out.push("");
    out.push(`# ${section.heading}`);
    if (section.intro.length > 0) {
      out.push("", ...section.intro);
    }
    for (const entry of section.entries) {
      trimTrailingBlank();
      out.push("", `## ${entry.name}`, ...entry.lines);
      for (const record of entry.records) {
        trimTrailingBlank();
        out.push("", `### ${record.date}`, ...record.lines);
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

/** 读取股票小节里某个字段的值（支持多行缩进续行） */
export function getEntryFieldValue(
  entry: Pick<GpEntryBlock, "lines">,
  label: string,
): string {
  return locateField(entry.lines, label)?.value ?? "";
}

/** 读取某条每日记录里某个字段的值 */
export function getRecordFieldValue(record: Pick<GpRecordBlock, "lines">, label: string): string {
  return locateField(record.lines, label)?.value ?? "";
}

/** 把一个字段值渲染成 `- 字段：值` 行（多行值用两个空格缩进续行） */
function fieldLines(label: string, value: string): string[] {
  const trimmed = value.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return [];
  return trimmed
    .split("\n")
    .map((line, index) => (index === 0 ? `- ${label}：${line}` : `  ${line}`));
}

/** 写入 / 更新 / 清空某个字段；多行值以两个空格缩进续行，其它手写行不动 */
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
        records: entry.records.map((record) => ({
          date: record.date,
          fields: pickFields(record.lines, fields),
        })),
        legacyFields: pickFields(entry.lines, fields),
      });
    }
  }
  return views;
}

function cloneDoc(doc: GpReviewDocument): GpReviewDocument {
  return {
    preamble: [...doc.preamble],
    sections: doc.sections.map((section) => ({
      ...section,
      intro: [...section.intro],
      entries: section.entries.map((entry) => ({
        name: entry.name,
        lines: [...entry.lines],
        records: entry.records.map((record) => ({ date: record.date, lines: [...record.lines] })),
      })),
    })),
  };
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
 * 兼容旧格式（没有 `### 日期` 小节、字段直接写在 `## 股票` 下）：
 * 把数据源字段迁到一条 fallbackDate 的每日记录里；不认识的手写行留在原处。
 * 没有旧字段的股票不动。
 */
export function migrateLegacyReviewEntries(
  doc: GpReviewDocument,
  fields: readonly GpField[],
  fallbackDate: string,
): GpReviewDocument {
  if (fields.length === 0) return doc;
  const date = isGpDate(fallbackDate) ? fallbackDate : formatGpDate(new Date());
  const next = cloneDoc(doc);
  let changed = false;

  for (const section of next.sections) {
    for (const entry of section.entries) {
      if (entry.records.length > 0) continue;
      const recordLines = fields.flatMap((field) =>
        fieldLines(field.label, getEntryFieldValue(entry, field.label)),
      );
      if (recordLines.length === 0) continue;

      let lines = [...entry.lines];
      for (const field of fields) {
        const found = locateField(lines, field.label);
        if (found) lines.splice(found.start, found.end - found.start);
      }
      entry.lines = lines;
      entry.records.push({ date, lines: recordLines });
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

/** 新增 / 更新某只股票某一天的记录；previousName 用于重命名（保留全部记录与状态） */
export function upsertReviewRecord(
  doc: GpReviewDocument,
  options: {
    status: GpStatus;
    name: string;
    date: string;
    values: Record<string, string>;
    fields?: readonly GpField[];
    previousName?: string;
  },
): GpReviewDocument {
  const name = options.name.trim();
  if (!name) throw new Error("股票名称不能为空");
  if (!isGpDate(options.date)) throw new Error("记录日期格式应为 YYYY-MM-DD");
  const sourceName = options.previousName?.trim() || name;
  const next = cloneDoc(doc);
  let found = findEntry(next, sourceName);
  if (!found) {
    const targetIndex = statusSection(next, options.status);
    next.sections[targetIndex].entries.push({ name, lines: [], records: [] });
    found = { sectionIndex: targetIndex, entryIndex: next.sections[targetIndex].entries.length - 1 };
  }

  const sourceSection = next.sections[found.sectionIndex];
  const entry = sourceSection.entries[found.entryIndex];
  if (entry.name !== name) entry.name = name;

  const orderedLabels = (options.fields ?? []).map((field) => field.label);
  const keys = [
    ...orderedLabels,
    ...Object.keys(options.values).filter((key) => !orderedLabels.includes(key)),
  ];
  const existing = entry.records.find((record) => record.date === options.date);
  if (existing) {
    let lines = existing.lines;
    for (const key of keys) {
      lines = setEntryFieldValue(lines, key, options.values[key] ?? "");
    }
    if (options.fields) lines = orderEntryLines(lines, options.fields);
    existing.lines = lines;
  } else {
    const lines = keys.flatMap((key) => fieldLines(key, options.values[key] ?? ""));
    entry.records.push({ date: options.date, lines });
    entry.records.sort((a, b) => b.date.localeCompare(a.date));
  }

  const targetIndex = statusSection(next, options.status);
  if (found.sectionIndex !== targetIndex) {
    sourceSection.entries.splice(found.entryIndex, 1);
    next.sections[targetIndex].entries.push(entry);
  }
  return next;
}

/** 仅重排由 `- 字段：值` 生成的行，保留其它手写行相对顺序 */
function orderEntryLines(lines: readonly string[], fields: readonly GpField[]): string[] {
  const rank = new Map(fields.map((field, index) => [field.label, index]));
  const groups: string[][] = fields.map(() => []);
  const rest: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let matched = false;
    for (const field of fields) {
      const found = locateField(lines, field.label);
      if (!found || found.start !== i) continue;
      groups[rank.get(field.label) ?? 0] = lines.slice(found.start, found.end);
      i = found.end - 1;
      matched = true;
      break;
    }
    if (!matched) rest.push(lines[i]);
  }
  const firstContent = rest.findIndex((item) => item.trim() !== "");
  const before = firstContent < 0 ? rest : rest.slice(0, firstContent);
  const after = firstContent < 0 ? [] : rest.slice(firstContent);
  return [...before, ...groups.flat(), ...after];
}

/** 删除某只股票的某一天记录；其它日期与手写内容保留 */
export function deleteReviewRecord(
  doc: GpReviewDocument,
  name: string,
  date: string,
): GpReviewDocument {
  const found = findEntry(doc, name);
  if (!found) return doc;
  const next = cloneDoc(doc);
  const entry = next.sections[found.sectionIndex].entries[found.entryIndex];
  const before = entry.records.length;
  entry.records = entry.records.filter((record) => record.date !== date);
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
