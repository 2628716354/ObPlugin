import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicProvider } from "../src/features/wiki/llm/providers/anthropic";
import { OpenAIProvider } from "../src/features/wiki/llm/providers/openai";
import type { StreamEvent, StreamRequest } from "../src/features/wiki/llm/types";

/** 构造一个假的流式 Response，body 按 chunks 顺序到达 */
function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return { ok: true, status: 200, body: stream, text: async () => "" } as unknown as Response;
}

function errorResponse(status: number, message: string): Response {
  return {
    ok: false,
    status,
    body: null,
    text: async () => JSON.stringify({ error: { message } }),
  } as unknown as Response;
}

async function collect(iterator: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of iterator) events.push(event);
  return events;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const baseRequest: StreamRequest = {
  messages: [
    { role: "system", content: "你是助手" },
    { role: "user", content: "你好" },
  ],
  model: "test-model",
  apiKey: "secret",
  baseUrl: "https://api.example.com/v1",
  temperature: 0.5,
  maxTokens: 256,
};

describe("OpenAIProvider", () => {
  it("拼接地址、携带鉴权并把增量内容转成 text 事件", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      streamResponse([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events = await collect(new OpenAIProvider().stream(baseRequest));

    expect(events).toEqual([
      { type: "text", text: "你" },
      { type: "text", text: "好" },
      { type: "done" },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret");

    const body = JSON.parse(init.body as string) as {
      model: string;
      stream: boolean;
      messages: unknown[];
    };
    expect(body.model).toBe("test-model");
    expect(body.stream).toBe(true);
    expect(body.messages).toHaveLength(2);
  });

  it("解析末尾 usage 与缓存命中 token", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      streamResponse([
        'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_cache_hit_tokens":60,"prompt_cache_miss_tokens":40}}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events = await collect(new OpenAIProvider().stream(baseRequest));

    expect(events).toEqual([
      { type: "text", text: "好" },
      {
        type: "usage",
        usage: {
          promptTokens: 100,
          completionTokens: 20,
          cacheHitTokens: 60,
          cacheMissTokens: 40,
        },
      },
      { type: "done" },
    ]);

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body as string) as {
      stream_options?: { include_usage?: boolean };
    };
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it("非 2xx 响应转成 error 事件", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => errorResponse(401, "bad key")));

    const events = await collect(new OpenAIProvider().stream(baseRequest));
    expect(events).toEqual([{ type: "error", message: "bad key" }]);
  });
});

describe("AnthropicProvider", () => {
  it("系统消息放入 system 字段，并解析 content_block_delta", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      streamResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const events = await collect(new AnthropicProvider().stream(baseRequest));
    expect(events).toEqual([{ type: "text", text: "Hi" }, { type: "done" }]);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.com/v1/messages");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("secret");

    const body = JSON.parse(init.body as string) as {
      system: string;
      messages: unknown[];
    };
    expect(body.system).toBe("你是助手");
    expect(body.messages).toEqual([{ role: "user", content: "你好" }]);
  });

  it("从 message_start / message_delta 解析用量与缓存", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, _init: RequestInit) =>
        streamResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_creation_input_tokens":5,"cache_read_input_tokens":85}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":30}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]),
      ),
    );

    const events = await collect(new AnthropicProvider().stream(baseRequest));
    expect(events.filter((event) => event.type === "usage")).toEqual([
      {
        type: "usage",
        usage: { promptTokens: 100, completionTokens: undefined, cacheHitTokens: 85 },
      },
      {
        type: "usage",
        usage: { promptTokens: undefined, completionTokens: 30, cacheHitTokens: undefined },
      },
    ]);
  });
});
