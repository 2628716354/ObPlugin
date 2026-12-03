/**
 * 会话归档：把一段对话的精华总结写成 Wiki 原始素材。
 *
 * 纯逻辑，不依赖 obsidian / DOM；文件写入与建 TFile 由 UI 层负责。
 */
import { slugifyTitle } from "./paths";
import type { ChatMessage } from "../llm/types";

/** 让模型总结对话时使用的提示词，正文接对话记录 */
export const ARCHIVE_PROMPT = [
  "请把下面这段对话总结成一份可复用的原始素材，供以后整理进知识库。",
  "",
  "要求：",
  "1. 只保留有长期价值的信息：主题、已确认的事实与结论、关键决策及理由、未决问题、可执行待办。",
  "2. 不要复述寒暄、重复内容或调试过程，不要编造对话中没有的信息。",
  "3. 用简体中文 Markdown 输出，直接给出总结正文，不要用代码围栏包裹全文。",
  "",
  "对话记录：",
].join("\n");

export interface ArchiveNoteInput {
  title: string;
  summary: string;
  at: number;
  messageCount: number;
}

/** `会话总结-<标题 slug>-YYYYMMDD-HHmmss.md`，秒级时间戳避免同名冲突 */
export function archiveFileName(title: string, at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => value.toString().padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `会话总结-${slugifyTitle(title, "对话")}-${stamp}.md`;
}

/** 归档笔记正文：标题 + 元信息 + 精华总结 */
export function renderArchiveNote(input: ArchiveNoteInput): string {
  const date = new Date(input.at);
  const pad = (value: number): string => value.toString().padStart(2, "0");
  const time = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
  return [
    `# 会话总结：${input.title}`,
    "",
    `> 归档时间：${time} · 消息数：${input.messageCount} · 来源：LLM 对话`,
    "",
    input.summary.trim(),
    "",
  ].join("\n");
}

/** 把对话整理成总结用的文本记录，跳过系统消息与空内容 */
export function buildArchiveTranscript(messages: ChatMessage[]): string {
  return messages
    .filter((message) => message.role !== "system" && message.content.trim())
    .map((message) => `### ${message.role === "user" ? "用户" : "助手"}\n${message.content.trim()}`)
    .join("\n\n");
}
