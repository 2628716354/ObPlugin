/**
 * 时间格式化：全项目唯一的实现。
 *
 * 之前 `chat-utils` / `log` / `tags` / `todo` / `indexgen` / `archive` / `explore` / `paths`
 * 各自写了一份 `pad` 加字符串拼接，格式还分好几种。统一在这里，注意：
 * **输出必须逐字保持原样**——文件名、日志时间戳都有测试断言，改了会破坏既有笔记的命名。
 */

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `YYYY-MM-DD HH:mm`（消息时间标签、日志、归档正文都用这个） */
export function formatDateTime(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${formatDate(at)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** `YYYY-MM-DD` */
export function formatDate(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** `YYYY-MM`（legacy 按月归档目录） */
export function formatMonth(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

/** `YYYYMMDD`（drafts 文件名前缀） */
export function formatCompactDate(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

/** `YYYYMMDD-HHmmss`（归档文件名：秒级时间戳避免同名冲突） */
export function formatStamp(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${formatCompactDate(at)}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(
    date.getSeconds(),
  )}`;
}
