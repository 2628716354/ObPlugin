/**
 * GP复盘文档读写与视图构建（纯逻辑，不依赖 obsidian / DOM）。
 * 所有写入都是 immutable：先 `cloneDocument` 再改，原文档对象保持不变。
 */
import { cloneDocument, renderReviewDocument } from "./document";
import { pickFields, getEntryFieldValue, locateField } from "./legacy";
import { formatGpDate, isGpDate, parseGpRecordTime } from "./time";
import type {
  GpEntryBlock,
  GpEntryView,
  GpField,
  GpRecordBlock,
  GpRecordSnapshot,
  GpRecordView,
  GpReviewDocument,
  GpStatus,
} from "./types";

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

/** 原记录叠加所有追加修订后的当前字段值 */
export function effectiveRecordFields(record: GpRecordBlock): Record<string, string> {
  const result: Record<string, string> = { ...record.values };
  for (const revision of record.revisions ?? []) {
    for (const [key, value] of Object.entries(revision)) result[key] = value;
  }
  return result;
}

/** 主动作字段：数据源 ID 为 action → 列名含「动作」→ 首个枚举字段（找不到返回 undefined） */
export function resolveActionField(fields: readonly GpField[]): GpField | undefined {
  return (
    fields.find((field) => field.id?.toLowerCase() === "action") ??
    fields.find((field) => field.label.includes("动作")) ??
    fields.find((field) => field.type === "enum")
  );
}

/** 推算建仓时间：优先最早一条含「建仓」的动作，否则退回最早一条流水；无记录返回空串 */
export function entryOpenedTime(
  entry: GpEntryBlock,
  fields: readonly GpField[] = [],
): string {
  const records = [...entry.records].sort((a, b) => a.time.localeCompare(b.time));
  if (records.length === 0) return "";
  const actionLabel = resolveActionField(fields)?.label;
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
  const next = cloneDocument(doc);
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

/** 给界面列出三个状态下的股票及各时间记录 / 字段值 */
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
        records: entry.records.map((record): GpRecordView => {
          const effective = effectiveRecordFields(record);
          const aliasOf = (field: GpField): string | undefined =>
            field.id ? doc.columnAliases?.[field.id] : undefined;
          const pickValue = (source: Record<string, string>, field: GpField): string => {
            const alias = aliasOf(field);
            return source[field.label] ?? (alias ? source[alias] ?? "" : "");
          };
          const hasKey = (source: Record<string, string>, field: GpField): boolean => {
            const alias = aliasOf(field);
            return field.label in source || (alias !== undefined && alias in source);
          };
          const recordFields: Record<string, string> = {};
          const originalFields: Record<string, string> = {};
          for (const field of fields) {
            recordFields[field.label] = pickValue(effective, field);
            originalFields[field.label] = pickValue(record.values, field);
          }
          const revisions = record.revisions ?? [];
          // 过往版本：原始记录 + 每次追加后的中间状态（最后一次追加 = 当前值，不重复列出）
          const history: GpRecordSnapshot[] = [];
          if (revisions.length > 0) {
            const state: Record<string, string> = { ...originalFields };
            for (let index = 0; index < revisions.length; index += 1) {
              history.push({
                label: index === 0 ? "原始记录" : `第 ${index} 次追加`,
                fields: { ...state },
              });
              const revision = revisions[index];
              for (const field of fields) {
                if (hasKey(revision, field)) state[field.label] = pickValue(revision, field);
              }
            }
          }
          return {
            time: record.time,
            fields: recordFields,
            originalFields,
            revisions,
            history,
          };
        }),
        legacyFields: pickFields(entry.lines, fields),
      });
    }
  }
  return views;
}

/**
 * 左栏展示顺序：同状态内按建仓时间倒序（更晚建仓在上，与时间轴最新在上一致；无记录排末尾）。
 * 只影响界面显示，目标文件仍由 `sortReviewEntriesByOpenTime` 按建仓时间升序存储。
 */
export function sortEntryViewsForDisplay<T extends Pick<GpEntryView, "name" | "openedTime">>(
  views: readonly T[],
): T[] {
  return [...views].sort((a, b) => {
    if (!a.openedTime && !b.openedTime) return 0;
    if (!a.openedTime) return 1;
    if (!b.openedTime) return -1;
    return b.openedTime.localeCompare(a.openedTime) || a.name.localeCompare(b.name);
  });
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

  const next = cloneDocument(doc);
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
        if (record.revisions) {
          record.revisions = record.revisions.map((revision) => {
            const renamedValues: Record<string, string> = {};
            for (const [key, value] of Object.entries(revision)) {
              const renamed = renameKey(key);
              if (!(renamed in renamedValues) || (renamedValues[renamed] === "" && value !== "")) {
                renamedValues[renamed] = value;
              }
            }
            return renamedValues;
          });
        }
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
  const next = cloneDocument(syncGpRecordColumns(doc, fields));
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
  const next = cloneDocument(doc);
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
  const next = cloneDocument(doc);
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
  const next = cloneDocument(base);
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
  const next = cloneDocument(base);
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

/** 修改某一条已有流水记录的当前值：没有追加修订时原地改原始行；已有追加修订时只改最后一条修订行，原始记录与更早的过往版本保持不动。空值清空该字段。 */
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
  const next = cloneDocument(base);
  const nextEntry = next.sections[found.sectionIndex].entries[found.entryIndex];
  const nextRecord = nextEntry.records.find((item) => item.time === options.time);
  if (!nextRecord) return doc;
  const labels = new Set([
    ...(options.fields ?? []).map((field) => field.label),
    ...Object.keys(options.values),
  ]);
  const revisions = nextRecord.revisions ?? [];
  const latestRevision = revisions.length > 0 ? revisions[revisions.length - 1] : null;
  for (const key of labels) {
    const value = normalizeValue(options.values[key]);
    if (latestRevision) {
      // 修订行按「整行快照」覆盖，空值也要写空串，否则会透出更早版本的值
      latestRevision[key] = value;
    } else if (value === "") {
      delete nextRecord.values[key];
    } else {
      nextRecord.values[key] = value;
    }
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
  const next = cloneDocument(doc);
  const entry = next.sections[found.sectionIndex].entries[found.entryIndex];
  const before = entry.records.length;
  entry.records = entry.records.filter((record) => record.time !== time);
  return entry.records.length === before ? doc : next;
}

/** 删除股票小节（含全部日期记录） */
export function deleteReviewEntry(doc: GpReviewDocument, name: string): GpReviewDocument {
  const found = findEntry(doc, name);
  if (!found) return doc;
  const next = cloneDocument(doc);
  next.sections[found.sectionIndex].entries.splice(found.entryIndex, 1);
  return next;
}
