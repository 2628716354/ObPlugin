/**
 * GP复盘：数据源与目标复盘文件的纯逻辑（不依赖 obsidian / DOM）。
 *
 * 数据源是一张 Markdown 表格（表头「左列 | 类型」）：
 * - 左列非空 = 定义一个字段；类型填「枚举」或「文本」；
 * - 枚举字段下面「左列留空」的每一行，类型列之后的非空单元格都是选项
 *   （兼容 2 列 `| | 红 |` 与 3 列 `| | | 红 |` 两种写法）。
 *
 * 目标复盘文件用三个一级标题分块：# 候选 / # 持有中 / # 归档；
 * 每只股票是一个 `## 股票名称` 小节，字段写成 `- 字段：值`（支持多行缩进续行）。
 * 切换状态 = 把整个小节从当前一级标题搬到目标一级标题下，其它手写内容原样保留。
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

export interface GpEntryBlock {
  name: string;
  /** H2 标题之后、下一个 H2 或 H1 之前的原始行（保留用户手写备注） */
  lines: string[];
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

export interface GpEntryView {
  name: string;
  status: GpStatus | null;
  fields: Record<string, string>;
}

const H1_PATTERN = /^#\s+(.+?)\s*#*\s*$/;
const H2_PATTERN = /^##\s+(.+?)\s*#*\s*$/;
const FENCE_PATTERN = /^\s*(?:```|~~~)/;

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

/** 解析目标复盘文件：按 H1 切区块，按 H2 切股票小节 */
export function parseReviewDocument(content: string): GpReviewDocument {
  const lines = content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const doc: GpReviewDocument = { preamble: [], sections: [] };
  let section: GpSection | null = null;
  let entry: GpEntryBlock | null = null;

  for (const line of lines) {
    const h1 = line.match(H1_PATTERN);
    if (h1) {
      const heading = h1[1].trim();
      entry = null;
      section = { heading, status: statusOfHeading(heading), intro: [], entries: [] };
      doc.sections.push(section);
      continue;
    }
    const h2 = line.match(H2_PATTERN);
    if (h2 && section) {
      entry = { name: h2[1].trim(), lines: [] };
      section.entries.push(entry);
      continue;
    }
    if (section) {
      if (entry) entry.lines.push(line);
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
export function getEntryFieldValue(entry: GpEntryBlock, label: string): string {
  return locateField(entry.lines, label)?.value ?? "";
}

/** 写入 / 更新 / 清空某个字段；多行值以两个空格缩进续行，其它手写行不动 */
export function setEntryFieldValue(lines: readonly string[], label: string, value: string): string[] {
  const result = [...lines];
  const found = locateField(result, label);
  const trimmed = value.replace(/\r\n/g, "\n").trim();
  const rendered = trimmed
    ? trimmed.split("\n").map((line, index) => (index === 0 ? `- ${label}：${line}` : `  ${line}`))
    : [];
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

/** 给界面列出三个状态下的股票及各字段值 */
export function listReviewEntries(
  doc: GpReviewDocument,
  fields: readonly GpField[] = [],
): GpEntryView[] {
  const views: GpEntryView[] = [];
  for (const section of doc.sections) {
    for (const entry of section.entries) {
      const values: Record<string, string> = {};
      for (const field of fields) {
        values[field.label] = getEntryFieldValue(entry, field.label);
      }
      views.push({ name: entry.name, status: section.status, fields: values });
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
      entries: section.entries.map((entry) => ({ name: entry.name, lines: [...entry.lines] })),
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

/** 切换股票状态：把整个 H2 小节搬到目标一级标题下（保留小节内所有内容） */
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

/** 新增 / 更新股票条目；previousName 用于重命名已有条目（保留小节内容与状态） */
export function upsertReviewEntry(
  doc: GpReviewDocument,
  options: {
    status: GpStatus;
    name: string;
    values: Record<string, string>;
    fields?: readonly GpField[];
    previousName?: string;
  },
): GpReviewDocument {
  const name = options.name.trim();
  if (!name) throw new Error("股票名称不能为空");
  const sourceName = options.previousName?.trim() || name;
  const next = cloneDoc(doc);
  let found = findEntry(next, sourceName);
  let created = false;
  if (!found) {
    const targetIndex = statusSection(next, options.status);
    next.sections[targetIndex].entries.push({ name, lines: [""] });
    found = { sectionIndex: targetIndex, entryIndex: next.sections[targetIndex].entries.length - 1 };
    created = true;
  }

  const keys = new Set<string>([
    ...(options.fields ?? []).map((field) => field.label),
    ...Object.keys(options.values),
  ]);
  let lines = next.sections[found.sectionIndex].entries[found.entryIndex].lines;
  for (const key of keys) {
    lines = setEntryFieldValue(lines, key, options.values[key] ?? "");
  }
  next.sections[found.sectionIndex].entries[found.entryIndex] = { name, lines };

  const targetIndex = statusSection(next, options.status);
  if (found.sectionIndex !== targetIndex) {
    const [block] = next.sections[found.sectionIndex].entries.splice(found.entryIndex, 1);
    next.sections[targetIndex].entries.push(block);
  }
  // 新建条目且调用方传了字段顺序时，按数据源顺序重排字段行，方便阅读
  if (created && options.fields && options.fields.length > 0) {
    const target = next.sections[targetIndex].entries.find((entry) => entry.name === name);
    if (target) target.lines = orderEntryLines(target.lines, options.fields);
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

/** 删除股票小节 */
export function deleteReviewEntry(doc: GpReviewDocument, name: string): GpReviewDocument {
  const found = findEntry(doc, name);
  if (!found) return doc;
  const next = cloneDoc(doc);
  next.sections[found.sectionIndex].entries.splice(found.entryIndex, 1);
  return next;
}
