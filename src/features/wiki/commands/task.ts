/**
 * Wiki 斜杠命令的任务骨架：并发守卫、执行锁、进度消息、取消/失败文案、
 * 前后快照与收尾重绘都在这里，命令模块只写自己的业务流程。
 *
 * 红线：取消 ≠ 回滚。被取消时已写入的内容保留，整体撤销走「回滚最近一次 Wiki 指令」。
 */

import type { ChatMessage } from "../llm/types";
import { errorMessage, isTaskCancelled } from "../ui/chat-utils";
import type { ChatSession } from "../llm/sessions";
import type { LlmChatView, PendingWikiSnapshot } from "../ui/llm-chat-view";

import { Notice } from "../../../core/ui/notice";
/** 命令可用的宿主能力；message 是本次任务的进度消息（可能为空，如 /ingest 自己建） */
export interface WikiTaskContext {
  readonly session: ChatSession;
  readonly message: ChatMessage | null;
  /** Vault 是 Git 仓库时建操作前快照；否则返回 null */
  beginSnapshot(
    label: string,
    before?: Record<string, string>,
  ): Promise<PendingWikiSnapshot | null>;
  /** 追加一条本地消息并立即重绘（用于命令内的提前返回） */
  finishLocal(content: string, kind?: "ingest"): void;
}

export interface WikiTaskSpec {
  session: ChatSession;
  /** 已有任务在执行时的提示文案 */
  busyNotice: string;
  /** 流式问答中也算忙（/explore 用） */
  blockOnStreaming?: boolean;
  /** 任务开始时追加的进度消息；不提供则由命令自己创建（/ingest） */
  header?: { content: string; kind?: ChatMessage["kind"] };
  /** 任务主体；返回的进度消息用于快照记录与收尾重绘 */
  run: (ctx: WikiTaskContext) => Promise<ChatMessage | null | void>;
  /** 取消时写回进度消息的文案；返回 null 表示命令自己处理（如追加本地消息） */
  cancelled?: (ctx: WikiTaskContext) => string | null;
  /** 失败时写回进度消息的文案与额外提示 */
  failed?: (ctx: WikiTaskContext, error: unknown) => { content: string | null; notice?: string };
}

export async function runWikiTask(host: LlmChatView, spec: WikiTaskSpec): Promise<void> {
  if (host.ingesting || (spec.blockOnStreaming && host.streaming)) {
    new Notice(spec.busyNotice, 2500);
    return;
  }
  host.beginTask();
  const header = spec.header
    ? host.store.append(spec.session.id, {
        role: "assistant",
        content: spec.header.content,
        ...(spec.header.kind ? { kind: spec.header.kind } : {}),
      })
    : null;
  if (spec.header && !header) {
    host.endTask();
    return;
  }
  if (header) host.renderMessages();

  let snapshot: PendingWikiSnapshot | null = null;
  let message: ChatMessage | null = header;
  const ctx: WikiTaskContext = {
    session: spec.session,
    get message() {
      return message;
    },
    beginSnapshot: async (label, before) => {
      snapshot = await host.beginWikiSnapshot(label, before);
      return snapshot;
    },
    finishLocal: (content, kind) => host.finishLocal(spec.session, content, kind),
  };

  try {
    message = (await spec.run(ctx)) ?? message;
  } catch (error) {
    const target = ctx.message;
    if (isTaskCancelled(error)) {
      const text = spec.cancelled?.(ctx) ?? null;
      if (text && target) target.content = text;
    } else {
      const result = spec.failed?.(ctx, error) ?? {
        content: `执行失败：${errorMessage(error)}`,
      };
      if (result.content && target) target.content = result.content;
      if (result.notice) new Notice(result.notice, 8000);
    }
  } finally {
    // 等快照记录落盘后再重绘，保证「查看改动」按钮立即出现
    await host.finishWikiSnapshot(snapshot, message?.content ?? "");
    host.clearPending();
    host.endTask();
    host.renderMessages();
    host.scrollToBottom();
    void host.saveSessions();
  }
}
