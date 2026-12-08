/**
 * Wiki 操作日志：追加到 `<wikiRoot>/log.md`，最新记录在末尾。
 */

export const LOG_HEADER = "# LLM Wiki 操作日志\n\n> 按时间顺序追加，自动生成。\n\n";

export type WikiLogKind =
  | "init"
  | "ingest"
  | "query"
  | "lint"
  | "explore"
  | "archive"
  | "error";

export function formatLogEntry(kind: WikiLogKind, message: string, at: number): string {
  return `- ${formatTime(at)} **${kind}** ${message}`;
}

/** 在已有日志后追加一条；已有内容为空时补表头 */
export function appendLogContent(existing: string | null, entry: string): string {
  const base = existing && existing.trim() ? existing.replace(/\s+$/, "") : LOG_HEADER.trimEnd();
  return `${base}\n${entry}\n`;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number): string => value.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
