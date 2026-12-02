/**
 * 上下文预算：按 token 估算裁剪历史消息。
 *
 * 不做精确分词（各模型 tokenizer 不同），用「CJK 按 1 token / 其他字符按 4 字符 1 token」
 * 的保守估算即可满足「别把上下文撑爆」的需求。
 */
import type { ChatMessage } from "./types";

const CJK_PATTERN = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

/** 粗略估算一段文本的 token 数 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = text.match(CJK_PATTERN)?.length ?? 0;
  const other = text.length - cjk;
  return Math.ceil(cjk + other / 4);
}

/**
 * 在 token 预算内裁剪对话：
 * - 系统消息始终保留（放在最前）
 * - 从最新消息往前保留，超预算即停止
 * - 最新一条无论如何保留
 * - 裁剪后若以 assistant 开头，丢弃它，保证协议要求的「首条为 user」
 */
export function buildContext(messages: ChatMessage[], budget: number): ChatMessage[] {
  const systems = messages.filter((message) => message.role === "system");
  const dialog = messages.filter((message) => message.role !== "system");

  const limit = Math.max(1, Math.round(budget));
  const systemTokens = systems.reduce((sum, message) => sum + estimateTokens(message.content), 0);
  const remaining = Math.max(0, limit - systemTokens);

  if (dialog.length === 0) return systems.map((message) => ({ ...message }));

  const kept: ChatMessage[] = [];
  let used = 0;
  for (let index = dialog.length - 1; index >= 0; index -= 1) {
    const message = dialog[index];
    const tokens = estimateTokens(message.content);
    // 最新一条必须保留；其余一旦超出预算就停止
    if (kept.length > 0 && used + tokens > remaining) break;
    kept.unshift({ ...message });
    used += tokens;
  }

  // 对话必须以 user 开头；裁剪掉前面孤立的 assistant
  while (kept.length > 0 && kept[0].role !== "user") kept.shift();

  return [...systems.map((message) => ({ ...message })), ...kept];
}
