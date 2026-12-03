/**
 * Anthropic Messages 协议的流式实现（/v1/messages）。
 * 系统提示词需要单独放进 system 字段，消息列表只保留 user / assistant。
 */
import { describeError, joinUrl, readErrorMessage } from "../http";
import { iterateSSE, type SSEMessage } from "../sse";
import type { LLMProvider, StreamEvent, StreamRequest } from "../types";

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

interface AnthropicStreamPayload {
  type?: string;
  delta?: { type?: string; text?: string };
  error?: { message?: string };
  message?: { usage?: AnthropicUsage };
  usage?: AnthropicUsage;
}

function toEvent(message: SSEMessage): StreamEvent | "done" | null {
  let payload: AnthropicStreamPayload;
  try {
    payload = JSON.parse(message.data) as AnthropicStreamPayload;
  } catch {
    return null;
  }

  const type = payload.type ?? message.event;
  if (type === "error") {
    return { type: "error", message: payload.error?.message ?? "接口返回错误" };
  }
  if (type === "message_stop") return "done";
  if (type === "content_block_delta") {
    const text = payload.delta?.text;
    if (typeof text === "string" && text) return { type: "text", text };
  }

  // message_start 带输入与缓存用量，message_delta 带累计输出 token
  const usage = payload.usage ?? payload.message?.usage;
  if (usage) {
    const hasPrompt =
      usage.input_tokens !== undefined ||
      usage.cache_creation_input_tokens !== undefined ||
      usage.cache_read_input_tokens !== undefined;
    return {
      type: "usage",
      usage: {
        promptTokens: hasPrompt
          ? (usage.input_tokens ?? 0) +
            (usage.cache_creation_input_tokens ?? 0) +
            (usage.cache_read_input_tokens ?? 0)
          : undefined,
        completionTokens: usage.output_tokens,
        cacheHitTokens: usage.cache_read_input_tokens,
      },
    };
  }
  return null;
}

export class AnthropicProvider implements LLMProvider {
  readonly id = "anthropic" as const;

  async *stream(request: StreamRequest): AsyncGenerator<StreamEvent, void, void> {
    const system = request.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n");
    const messages = request.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({ role: message.role, content: message.content }));

    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxTokens,
      temperature: request.temperature,
      messages,
      stream: true,
    };
    if (system) body.system = system;

    let response: Response;
    try {
      response = await fetch(joinUrl(request.baseUrl, "/v1/messages"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": request.apiKey,
          "anthropic-version": "2023-06-01",
          // 浏览器环境（Obsidian 渲染进程）直接请求需要显式声明
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify(body),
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
