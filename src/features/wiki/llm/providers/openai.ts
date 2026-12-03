/**
 * OpenAI 兼容协议的流式实现。
 * 适用于 OpenAI 官方接口以及大多数兼容网关（/v1/chat/completions）。
 */
import { describeError, joinUrl, readErrorMessage } from "../http";
import { iterateSSE, type SSEMessage } from "../sse";
import type { LLMProvider, StreamEvent, StreamRequest } from "../types";

interface OpenAIStreamPayload {
  error?: { message?: string };
  choices?: Array<{ delta?: { content?: string | null } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

/** 把单个 SSE 消息转换成事件；返回 null 表示这条消息无需处理 */
function toEvent(message: SSEMessage): StreamEvent | "done" | null {
  if (message.data === "[DONE]") return "done";

  let payload: OpenAIStreamPayload;
  try {
    payload = JSON.parse(message.data) as OpenAIStreamPayload;
  } catch {
    // 兼容网关偶尔会发心跳 / 非 JSON 数据，直接跳过
    return null;
  }

  const error = payload.error?.message;
  if (typeof error === "string" && error) return { type: "error", message: error };

  const text = payload.choices?.[0]?.delta?.content;
  if (typeof text === "string" && text) return { type: "text", text };

  const usage = payload.usage;
  if (usage) {
    return {
      type: "usage",
      usage: {
        promptTokens: usage.prompt_tokens,
        completionTokens: usage.completion_tokens,
        cacheHitTokens: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens,
        cacheMissTokens: usage.prompt_cache_miss_tokens,
      },
    };
  }
  return null;
}

export class OpenAIProvider implements LLMProvider {
  readonly id = "openai" as const;

  async *stream(request: StreamRequest): AsyncGenerator<StreamEvent, void, void> {
    let response: Response;
    try {
      response = await fetch(joinUrl(request.baseUrl, "/chat/completions"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${request.apiKey}`,
        },
        body: JSON.stringify({
          model: request.model,
          // 只发送协议字段，避免把本地消息元数据（如 kind）带给接口
          messages: request.messages.map((message) => ({
            role: message.role,
            content: message.content,
          })),
          temperature: request.temperature,
          max_tokens: request.maxTokens,
          stream: true,
          // 让兼容接口在流末尾返回 usage，用于缓存命中率与吞吐统计
          stream_options: { include_usage: true },
        }),
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal?.aborted) return;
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
      if (request.signal?.aborted) return;
      yield { type: "error", message: describeError(error) };
      return;
    }

    yield { type: "done" };
  }
}
