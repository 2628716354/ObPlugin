import { describe, expect, it } from "vitest";
import { JsonRpcError, JsonRpcPeer, type RpcChannel } from "../src/features/wiki/llm/acp/transport";

class MemoryChannel implements RpcChannel {
  private lineHandlers: ((line: string) => void)[] = [];
  private closeHandlers: ((error?: Error) => void)[] = [];
  peer: MemoryChannel | null = null;
  closed = false;

  send(line: string): void {
    if (this.closed) return;
    this.peer?.deliver(line);
  }

  onLine(handler: (line: string) => void): void {
    this.lineHandlers.push(handler);
  }

  onClose(handler: (error?: Error) => void): void {
    this.closeHandlers.push(handler);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const handler of this.closeHandlers) handler(new Error("通道已关闭"));
  }

  deliver(line: string): void {
    if (this.closed) return;
    for (const handler of this.lineHandlers) handler(line);
  }
}

function createPair(): [MemoryChannel, MemoryChannel] {
  const a = new MemoryChannel();
  const b = new MemoryChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

describe("JsonRpcPeer", () => {
  it("请求与应答", async () => {
    const [channelA, channelB] = createPair();
    const peerA = new JsonRpcPeer(channelA, { defaultTimeoutMs: 200 });
    const peerB = new JsonRpcPeer(channelB, { defaultTimeoutMs: 200 });
    peerB.setRequestHandler(async (method, params) => {
      if (method === "echo") return params;
      throw new Error("不支持");
    });

    await expect(peerA.request("echo", { value: 1 })).resolves.toEqual({ value: 1 });
  });

  it("未实现的方法返回 methodNotFound", async () => {
    const [channelA, channelB] = createPair();
    const peerA = new JsonRpcPeer(channelA, { defaultTimeoutMs: 200 });
    // 不设置处理器，peerB 默认返回 -32601
    new JsonRpcPeer(channelB, { defaultTimeoutMs: 200 });

    await expect(peerA.request("unknown")).rejects.toMatchObject({
      code: -32601,
    });
  });

  it("通知派发", () => {
    const [channelA, channelB] = createPair();
    const peerA = new JsonRpcPeer(channelA, { defaultTimeoutMs: 200 });
    const peerB = new JsonRpcPeer(channelB, { defaultTimeoutMs: 200 });
    const received: unknown[] = [];
    peerB.onNotification((method, params) => received.push({ method, params }));

    peerA.notify("session/update", { sessionId: "s" });
    expect(received).toEqual([{ method: "session/update", params: { sessionId: "s" } }]);
  });

  it("超时会拒绝", async () => {
    const [channelA, channelB] = createPair();
    const peerA = new JsonRpcPeer(channelA, { defaultTimeoutMs: 200 });
    const peerB = new JsonRpcPeer(channelB, { defaultTimeoutMs: 200 });
    peerB.setRequestHandler(() => new Promise(() => undefined));

    await expect(peerA.request("slow", undefined, 10)).rejects.toThrow(/超时/);
  });

  it("关闭后拒绝未完成请求", async () => {
    const [channelA, channelB] = createPair();
    const peerA = new JsonRpcPeer(channelA, { defaultTimeoutMs: 0 });
    const peerB = new JsonRpcPeer(channelB, { defaultTimeoutMs: 0 });
    peerB.setRequestHandler(() => new Promise(() => undefined));

    const pending = peerA.request("hang", undefined, 0);
    peerA.close();
    await expect(pending).rejects.toBeInstanceOf(Error);
  });

  it("代理错误携带 code", async () => {
    const [channelA, channelB] = createPair();
    const peerA = new JsonRpcPeer(channelA, { defaultTimeoutMs: 200 });
    const peerB = new JsonRpcPeer(channelB, { defaultTimeoutMs: 200 });
    peerB.setRequestHandler(async () => {
      throw new JsonRpcError({ code: 403, message: "拒绝" });
    });

    await expect(peerA.request("deny")).rejects.toMatchObject({ code: 403, message: "拒绝" });
  });
});
