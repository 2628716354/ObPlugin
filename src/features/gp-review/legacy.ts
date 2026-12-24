/**
 * GP复盘旧格式字段行（`- 字段：值`）读取 / 写入（纯逻辑，不依赖 obsidian / DOM）。
 * 只处理表格之外的旧格式字段与手写备注，跳过代码围栏。
 */
import type { GpEntryBlock, GpField, GpRecordBlock } from "./types";

const FENCE_PATTERN = /^\s*(?:```|~~~)/;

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
export function locateField(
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
export function getEntryFieldValue(entry: Pick<GpEntryBlock, "lines">, label: string): string {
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

/** 按数据源字段从旧格式行里取各字段值（供视图最多兜底展示） */
export function pickFields(lines: readonly string[], fields: readonly GpField[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.label] = locateField(lines, field.label)?.value ?? "";
  }
  return values;
}
