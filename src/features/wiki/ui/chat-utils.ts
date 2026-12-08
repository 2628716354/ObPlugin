/**
 * 对话视图使用的纯函数：不依赖 obsidian / DOM，可单测。
 * 状态与渲染仍留在 llm-chat-view.ts。
 */
import { diffLines, diffStat } from "../llm/diff";
import type { IngestPage } from "../logic/ingest";

export interface IngestChange {
  path: string;
  before: string;
  after: string;
  added: number;
  removed: number;
}

export function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
}

/**
 * 过滤 agent 附带的上游计费/兼容性提示（例如 Claude Code 经 DeepSeek 网关时的
 * auto mode classifier 告警）。这些提示不影响功能，但会混在回复里。
 */
export function stripAgentNoise(text: string): string {
  if (!text.includes("Warning") && !text.includes("classifier")) return text;
  const paragraphs = text.split(/\n{2,}/);
  const kept = paragraphs.filter((paragraph) => {
    if (/Warning:/.test(paragraph) && /Claude Code/i.test(paragraph)) return false;
    if (/classifier requests/i.test(paragraph)) return false;
    if (/ask your gateway to implement/i.test(paragraph)) return false;
    if (/auto-mode-classifier-billing/i.test(paragraph)) return false;
    return true;
  });
  return kept.join("\n\n").trim();
}

export function changeOf(path: string, before: string, after: string): IngestChange {
  const stat = diffStat(diffLines(before, after));
  return { path, before, after, added: stat.added, removed: stat.removed };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 页面列表转路径 → 内容快照 */
export function snapshotOf(pages: { path: string; content: string }[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const page of pages) map[page.path] = page.content;
  return map;
}

/** 界面上的改动标记：create 为新建，其余（update / append）都算更新 */
export function pageChangeLabel(page: IngestPage): string {
  return page.action === "create" ? "新建" : "更新";
}

/** 回复卡片里展示每个页面的增删行数，用行内代码保持紧凑 */
export function formatChangeStat(change?: { added: number; removed: number }): string {
  return change ? ` \`+${change.added} / -${change.removed}\`` : "";
}

export function makeIngestId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 消息时间标签：当天只显示 `HH:mm`，本年内更早显示 `MM-DD HH:mm`，跨年带年份。
 * 这样长会话里能看出每条消息是什么时候产生的，又不会占太多横向空间。
 */
export function formatMessageTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number): string => String(value).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const today = new Date(now);
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  if (sameDay) return time;
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return date.getFullYear() === today.getFullYear()
    ? `${day} ${time}`
    : `${date.getFullYear()}-${day} ${time}`;
}
