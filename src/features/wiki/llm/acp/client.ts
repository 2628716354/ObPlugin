/**
 * ACP 客户端：初始化握手、会话、流式提示与代理 → 客户端请求的分发。
 *
 * 与 UI 解耦：文件读写、权限决策、终端都通过 `AcpClientHost` 注入，
 * 因此可以用内存通道做单元测试，也可以在移动端安全地不启动（由 UI 拦截）。
 */
import type { RpcChannel } from "./transport";
import { JsonRpcError, JsonRpcPeer, createSpawnChannel } from "./transport";
import {
  ACP_PROTOCOL_VERSION,
  JSON_RPC_ERRORS,
  type AcpClientHost,
  type AcpInitializeResult,
  type AcpPermissionRequest,
  type AcpSessionUpdate,
  type AcpSessionUpdateParams,
} from "./types";
import type { AcpLaunchConfig } from "./launch";

/**
 * Promise.withResolvers 的局部降级：CI 仍跑 Node 20，老版 iOS 也没有这个 API。
 * 只在缺失时手写一次，不改全局原型、不整体降低构建目标。
 */
function newGate<T>(): PromiseWithResolvers<T> {
  if (typeof Promise.withResolvers === "function") return Promise.withResolvers<T>();
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface AcpStartOptions {
  launch: AcpLaunchConfig;
  /** 工作目录：通常是 Vault 根目录 */
  cwd: string;
  host: AcpClientHost;
  onStderr?: (chunk: string) => void;
}

export class AcpClient {
  private readonly peer: JsonRpcPeer;
  private readonly timeoutMs: number;
  private started = false;

  constructor(
    private readonly channel: RpcChannel,
    private readonly host: AcpClientHost,
    options: { timeoutMs?: number; onStderr?: (chunk: string) => void } = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.peer = new JsonRpcPeer(channel, {
      defaultTimeoutMs: this.timeoutMs,
      onStderr: options.onStderr,
    });
    this.peer.setRequestHandler((method, params) => this.handleAgentRequest(method, params));
  }

  /** 启动代理进程并完成 initialize；非桌面端会抛错 */
  static async start(options: AcpStartOptions): Promise<AcpClient> {
    const channel = createSpawnChannel({
      command: options.launch.command,
      args: options.launch.args,
      env: options.launch.env,
      cwd: options.cwd,
      verbatimArgs: options.launch.verbatimArgs,
    });
    const client = new AcpClient(channel, options.host, {
      timeoutMs: options.launch.timeoutMs,
      onStderr: options.onStderr,
    });
    await client.initialize();
    return client;
  }

  async initialize(): Promise<AcpInitializeResult> {
    const result = await this.peer.request<AcpInitializeResult>(
      "initialize",
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
        },
      },
      // 代理启动可能较慢，初始化使用配置的超时
      this.timeoutMs,
    );
    this.started = true;
    return result;
  }

  get isStarted(): boolean {
    return this.started;
  }

  async newSession(cwd: string): Promise<string> {
    const result = await this.peer.request<{ sessionId: string }>("session/new", {
      cwd,
      mcpServers: [],
    });
    if (!result || typeof result.sessionId !== "string") {
      throw new Error("ACP 代理未返回 sessionId");
    }
    return result.sessionId;
  }

  /**
   * 发送提示并流式产出 session/update。
   * 请求本身在代理完成时才 resolve，期间由通知持续推送增量。
   * 调用方通过 `for await` 消费，提前 break 会取消订阅（不会自动 session/cancel）。
   */
  async *prompt(sessionId: string, text: string): AsyncGenerator<AcpSessionUpdate, void, void> {
    const queue: AcpSessionUpdate[] = [];
    let done = false;
    let failure: Error | null = null;
    let gate = newGate<void>();

    const notify = (): void => {
      gate.resolve();
      gate = newGate<void>();
    };

    const unsubscribe = this.peer.onNotification((method, params) => {
      if (method !== "session/update") return;
      const data = params as AcpSessionUpdateParams | undefined;
      if (!data || data.sessionId !== sessionId || !data.update) return;
      queue.push(data.update);
      notify();
    });

    const finished = this.peer
      .request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      }, 0)
      .then(() => {
        done = true;
        notify();
      })
      .catch((error: unknown) => {
        failure = error instanceof Error ? error : new Error(String(error));
        done = true;
        notify();
      });

    try {
      while (!done || queue.length > 0) {
        if (queue.length > 0) {
          yield queue.shift() as AcpSessionUpdate;
          continue;
        }
        if (done) break;
        await gate.promise;
      }
      await finished;
      if (failure) throw failure;
    } finally {
      unsubscribe();
    }
  }

  /** 请求代理停止当前会话（不等待应答） */
  cancel(sessionId: string): void {
    this.peer.notify("session/cancel", { sessionId });
  }

  close(): void {
    this.peer.close();
  }

  // ---------- 代理 → 客户端 ----------

  private async handleAgentRequest(method: string, params: unknown): Promise<unknown> {
    const data = (params ?? {}) as Record<string, unknown>;

    if (method === "fs/read_text_file") {
      const path = typeof data.path === "string" ? data.path : "";
      if (!path) throw new Error("fs/read_text_file 缺少 path");
      const content = await this.host.readFile({
        path,
        line: typeof data.line === "number" ? data.line : undefined,
        limit: typeof data.limit === "number" ? data.limit : undefined,
      });
      return { content };
    }

    if (method === "fs/write_text_file") {
      const path = typeof data.path === "string" ? data.path : "";
      const content = typeof data.content === "string" ? data.content : "";
      if (!path) throw new Error("fs/write_text_file 缺少 path");
      await this.host.writeFile({ path, content });
      return null;
    }

    if (method === "session/request_permission") {
      const request = data as unknown as AcpPermissionRequest;
      return this.host.requestPermission(request);
    }

    if (method.startsWith("terminal/")) {
      const terminal = this.host.terminal;
      if (!terminal) {
        throw new JsonRpcError({
          code: JSON_RPC_ERRORS.methodNotFound,
          message: "当前未启用终端能力",
        });
      }
      switch (method) {
        case "terminal/create": {
          const command = typeof data.command === "string" ? data.command : "";
          if (!command) throw new Error("terminal/create 缺少 command");
          const terminalId = await terminal.create({
            command,
            args: Array.isArray(data.args) ? data.args.map(String) : [],
            env: isStringRecord(data.env) ? data.env : undefined,
            cwd: typeof data.cwd === "string" ? data.cwd : undefined,
          });
          return { terminalId };
        }
        case "terminal/output": {
          const terminalId = typeof data.terminalId === "string" ? data.terminalId : "";
          return terminal.output(terminalId);
        }
        case "terminal/wait_for_exit": {
          const terminalId = typeof data.terminalId === "string" ? data.terminalId : "";
          return terminal.waitForExit(terminalId);
        }
        case "terminal/kill": {
          const terminalId = typeof data.terminalId === "string" ? data.terminalId : "";
          await terminal.kill(terminalId);
          return null;
        }
        case "terminal/release": {
          const terminalId = typeof data.terminalId === "string" ? data.terminalId : "";
          await terminal.release(terminalId);
          return null;
        }
        default:
          throw new JsonRpcError({
            code: JSON_RPC_ERRORS.methodNotFound,
            message: `未实现的终端方法：${method}`,
          });
      }
    }

    throw new JsonRpcError({
      code: JSON_RPC_ERRORS.methodNotFound,
      message: `未实现的方法：${method}`,
    });
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).every((item) => typeof item === "string");
}
