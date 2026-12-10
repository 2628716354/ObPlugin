import { describe, expect, it, vi } from "vitest";
import { AcpClient } from "../src/features/wiki/llm/acp/client";
import type { AcpClientHost, AcpSessionUpdate } from "../src/features/wiki/llm/acp/types";
import type { RpcChannel } from "../src/features/wiki/llm/acp/transport";

type Message = Record<string, unknown> & { id?: number; method?: string; params?: unknown };

/** 模拟代理进程：对客户端请求按需应答，并主动推送通知 / 反向请求 */
class AgentChannel implements RpcChannel {
  readonly sent: Message[] = [];
  private lineHandler: ((line: string) => void) | null = null;
  private closeHandler: ((error?: Error) => void) | null = null;

  constructor(
    private readonly handle: (message: Message, reply: (message: unknown) => void) => void,
  ) {}

  send(line: string): void {
    const message = JSON.parse(line) as Message;
    this.sent.push(message);
    this.handle(message, (payload) => this.emit(payload));
  }

  onLine(handler: (line: string) => void): void {
    this.lineHandler = handler;
  }

  onClose(handler: (error?: Error) => void): void {
    this.closeHandler = handler;
  }

  close(): void {
    this.closeHandler?.(new Error("代理已关闭"));
  }

  emit(payload: unknown): void {
    this.lineHandler?.(JSON.stringify(payload));
  }
}

function createAgent(options: {
  chunks?: string[];
  write_request?: boolean;
  permission_request?: boolean;
}): AgentChannel {
  return new AgentChannel((message, reply) => {
    if (message.method === "initialize") {
      reply({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1 } });
      return;
    }
    if (message.method === "session/new") {
      reply({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s1" } });
      return;
    }
    if (message.method === "session/prompt") {
      setTimeout(() => {
        for (const text of options.chunks ?? []) {
          reply({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "s1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text },
              },
            },
          });
        }
        if (options.write_request) {
          reply({
            jsonrpc: "2.0",
            id: 900,
            method: "fs/write_text_file",
            params: { path: "notes/a.md", content: "hello" },
          });
        }
        if (options.permission_request) {
          reply({
            jsonrpc: "2.0",
            id: 901,
            method: "session/request_permission",
            params: {
              sessionId: "s1",
              toolCall: { toolCallId: "t1", title: "写入笔记" },
              options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
            },
          });
        }
        setTimeout(() => {
          reply({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
        }, 30);
      }, 0);
    }
  });
}

function createHost(overrides: Partial<AcpClientHost> = {}): AcpClientHost {
  return {
    readFile: vi.fn(async () => "content"),
    writeFile: vi.fn(async () => undefined),
    requestPermission: vi.fn(async () => ({ outcome: "selected" as const, optionId: "allow" })),
    ...overrides,
  };
}

async function collect(
  client: AcpClient,
  sessionId: string,
  text: string,
): Promise<AcpSessionUpdate[]> {
  const updates: AcpSessionUpdate[] = [];
  for await (const update of client.prompt(sessionId, text)) updates.push(update);
  return updates;
}

describe("ACP 客户端", () => {
  it("初始化、建会话并流式接收消息", async () => {
    const channel = createAgent({ chunks: ["你", "好"] });
    const host = createHost();
    const client = new AcpClient(channel, host, { timeoutMs: 500 });

    await expect(client.initialize()).resolves.toMatchObject({ protocolVersion: 1 });
    const sessionId = await client.newSession("/vault");
    expect(sessionId).toBe("s1");

    const updates = await collect(client, sessionId, "hi");
    const texts = updates
      .filter((update) => update.sessionUpdate === "agent_message_chunk")
      .map((update) => (update as { content?: { text?: string } }).content?.text);
    expect(texts).toEqual(["你", "好"]);
  });

  it("缺少 Promise.withResolvers 时（Node 20 / 老 iOS）仍能流式接收", async () => {
    // CI 仍是 Node 20；这里主动移除该 API，验证 client.ts 的局部降级确实生效
    const original = Promise.withResolvers;
    Reflect.deleteProperty(Promise, "withResolvers");
    try {
      const channel = createAgent({ chunks: ["降", "级"] });
      const client = new AcpClient(channel, createHost(), { timeoutMs: 500 });
      await client.initialize();
      const updates = await collect(client, await client.newSession("/vault"), "hi");
      const texts = updates
        .filter((update) => update.sessionUpdate === "agent_message_chunk")
        .map((update) => (update as { content?: { text?: string } }).content?.text);
      expect(texts).toEqual(["降", "级"]);
    } finally {
      Promise.withResolvers = original;
    }
  });

  it("转发 fs/write_text_file 到宿主", async () => {
    const channel = createAgent({ chunks: ["ok"], write_request: true });
    const host = createHost();
    const client = new AcpClient(channel, host, { timeoutMs: 500 });

    await client.initialize();
    await collect(client, await client.newSession("/vault"), "写文件");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(host.writeFile).toHaveBeenCalledWith({ path: "notes/a.md", content: "hello" });
    const response = channel.sent.find((message) => message.id === 900 && "result" in message);
    expect(response).toBeTruthy();
  });

  it("转发权限请求并采纳结果", async () => {
    const channel = createAgent({ chunks: [], permission_request: true });
    const host = createHost();
    const client = new AcpClient(channel, host, { timeoutMs: 500 });

    await client.initialize();
    await collect(client, await client.newSession("/vault"), "权限");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(host.requestPermission).toHaveBeenCalled();
    const response = channel.sent.find(
      (message) => message.id === 901 && "result" in message,
    ) as { result?: { outcome?: string } } | undefined;
    expect(response?.result?.outcome).toBe("selected");
  });

  it("未知方法返回 methodNotFound", async () => {
    const channel = createAgent({ chunks: [] });
    const host = createHost();
    const client = new AcpClient(channel, host, { timeoutMs: 500 });
    await client.initialize();

    channel.emit({
      jsonrpc: "2.0",
      id: 777,
      method: "unknown/method",
      params: {},
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    const response = channel.sent.find((message) => message.id === 777) as
      | { error?: { code?: number } }
      | undefined;
    expect(response?.error?.code).toBe(-32601);
  });
});
