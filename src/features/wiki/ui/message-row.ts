/**
 * 对话消息行的渲染状态（纯逻辑）。
 *
 * `renderMessages()` 靠比较「这一行渲染时的状态」与「当前状态」决定要不要重建 DOM，
 * 长会话才不会每次重绘都重跑所有 Markdown。这里只放可单测的比较规则，
 * 不依赖 obsidian / DOM。
 */
import type { ChatMessage } from "../llm/types";

/** 一行消息在渲染时的状态快照 */
export interface MessageRowState {
  content: string;
  kind: string;
  at: number;
  /** 探索短篇徽标：问答轮次 / 已写回 */
  explore: string;
  /** 用户消息的复制 / 插入 / 重新生成取决于它后面那条消息 */
  reply: string;
  /** 外部因素（是否在生成、ingest 快照历史是否变化） */
  env: string;
}

/**
 * 计算一行消息的渲染状态。
 * `next` 是它后面的那条消息（用户消息的操作按钮要用），`env` 由调用方按需给出。
 */
export function messageRowState(
  message: ChatMessage,
  next: ChatMessage | undefined,
  env: string,
): MessageRowState {
  return {
    content: message.content,
    kind: message.kind ?? "",
    at: message.at ?? 0,
    explore: message.explore
      ? `${message.explore.rounds.length}/${message.explore.written}`
      : "",
    reply:
      message.role === "user" && next
        ? `${next.role}/${next.kind ?? ""}/${next.content.length}`
        : "",
    env,
  };
}

/** 两行状态一致 = 不必重建这一行的 DOM */
export function sameRowState(a: MessageRowState, b: MessageRowState): boolean {
  return (
    a.content === b.content &&
    a.kind === b.kind &&
    a.at === b.at &&
    a.explore === b.explore &&
    a.reply === b.reply &&
    a.env === b.env
  );
}
