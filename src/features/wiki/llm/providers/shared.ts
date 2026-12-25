/**
 * 直连 LLM 协议的公共流式骨架：POST JSON → 检查 HTTP 错误 → 逐条解析 SSE。
 *
 * OpenAI 兼容与 Anthropic 两家只有「地址 / 请求头 / 请求体 / 事件映射」不同，
 * 取消失败判定、错误事件终止、流尾补 done 这套状态机完全一致；
 * 之前两个 provider 各抄了一份，这里收敛为一份，协议实现只填差异。
 */
import { describeError, readErrorMessage } from "../http";
import { iterateSSE, type SSEMessage } from "../sse";
import type { StreamEvent } from "../types";

export interface StreamHttpOptions {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal;
  /** 把单条 SSE 消息转成统一事件；返回 "done" 结束、null 跳过 */
  toEvent: (message: SSEMessage) => StreamEvent | "done" | null;
}

export async function* streamSse(
  options: StreamHttpOptions,
): AsyncGenerator<StreamEvent, void, void> {
  const { url, headers, body, signal, toEvent } = options;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) return;
    yield { type: "error", message: describeError(error) };
    return;
  }

  if (!response.ok) {
    yield { type: "error", message: await readErrorMessage(response) };
    return;
  }

  try {
    for await (const message of iterateSSE(response)) {
      const event = toEvent(message);
      if (event === "done") {
        yield { type: "done" };
        return;
      }
      if (event) {
        yield event;
        if (event.type === "error") return;
      }
    }
  } catch (error) {
    if (signal?.aborted) return;
    yield { type: "error", message: describeError(error) };
    return;
  }

  yield { type: "done" };
}
