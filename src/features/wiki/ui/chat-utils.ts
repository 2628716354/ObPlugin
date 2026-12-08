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
 * 消息时间标签：始终 `YYYY-MM-DD HH:mm`。
 * 会话可能跨天、跨机器同步，只显示时分容易误读时间顺序，所以一律带年月日。
 */
export function formatMessageTime(at: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number): string => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 用户中断斜杠指令（lint / ingest / explore）时抛出的哨兵错误 */
export class TaskCancelledError extends Error {
  constructor(message = "已取消执行") {
    super(message);
    this.name = "TaskCancelledError";
  }
}

/** 区分「用户取消」与「执行失败」，避免取消也被当成红色报错 */
export function isTaskCancelled(error: unknown): boolean {
  return error instanceof TaskCancelledError;
}
