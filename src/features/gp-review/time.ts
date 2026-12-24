/**
 * GP复盘时间工具（纯逻辑，不依赖 obsidian / DOM）。
 * 所有格式化都走本地时区，不要用 toISOString（UTC 会跨日）。
 */
import type { GpRecordBlock } from "./types";

const RECORD_TIME_PATTERN = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}):(\d{2}))?$/;
const WEEKDAY_NAMES = "日一二三四五六";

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

/** 本地时区的 YYYY-MM-DD */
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

/** 星期标签「周一」…；非法日期返回空串 */
export function gpWeekdayLabel(date: string): string {
  if (!isGpDate(date)) return "";
  const [year, month, day] = date.split("-").map(Number);
  return `周${WEEKDAY_NAMES[new Date(year, month - 1, day).getDay()]}`;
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
