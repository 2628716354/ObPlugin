/**
 * /query 命令实现（从 ui/llm-chat-view.ts 拆出）。
 * 宿主能力通过 LlmChatView 显式传入，命令自己负责提示词、执行与结果渲染。
 */
import {
  errorMessage,
} from "../ui/chat-utils";
import type { ChatSession } from "../llm/sessions";
import { selectQueryContext } from "../logic/query";

import type { LlmChatView } from "../ui/llm-chat-view";

export async function runQuery(host: LlmChatView, session: ChatSession, question: string): Promise<void> {
    if (!question) {
      host.finishLocal(session, "用法：`/query 你的问题`");
      return;
    }

    try {
      const pages = await host.wiki.listPages();
      if (pages.length === 0) {
        host.finishLocal(session, "Wiki 还没有页面。先运行 `/init` 与 `/ingest [[笔记]]`。");
        return;
      }

      // 粗略按 1 token ≈ 2 字符换算，给回答留出余量
      const budget = Math.max(4000, host.plugin.settings.llm.contextTokenBudget * 2);
      const selection = selectQueryContext(
        pages.map((page) => ({
          path: page.path,
          title: page.title,
          content: page.body,
          tags: page.tags,
        })),
        question,
        budget,
      );
      const prompt = [
        "请只依据下面提供的 Wiki 内容回答问题；资料不足时明确说明缺少哪些信息。",
        "",
        selection.text,
        "",
        `问题：${question}`,
      ].join("\n");
      await host.runScoped(session, prompt);
      await host.wiki.appendLog("query", question);
    } catch (error) {
      host.finishLocal(session, `检索失败：${errorMessage(error)}`);
    }
  }

