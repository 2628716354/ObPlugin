/**
 * ACP 传输层：JSON-RPC 2.0 over NDJSON。
 *
 * - `JsonRpcPeer` 只依赖抽象的 `RpcChannel`，单测可用内存通道模拟代理；
 * - `createSpawnChannel` 是桌面端实现，通过 Node 的 child_process 启动代理进程；
 * - 拿不到 Node 环境时抛明确错误，由 UI 提示「仅桌面端支持」。
 */
import { getNodeRequire } from "../../../../core/node";
import {
  JSON_RPC_ERRORS,
  type JsonRpcErrorShape,
  type JsonRpcId,
} from "./types";
import { errorMessage } from "../../../../core/errors";

/** 面向行的双向通道：实现方负责编码/解码与进程生命周期 */
export interface RpcChannel {
  /** 发送一行（不含换行符） */
  send(line: string): void;
  onLine(handler: (line: string) => void): void;
  onClose(handler: (error?: Error) => void): void;
  onStderr?(handler: (chunk: string) => void): void;
  close(): void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface JsonRpcPeerOptions {
  /** 默认请求超时；0 表示不超时（流式长任务） */
  defaultTimeoutMs?: number;
  /** 代理发来的错误日志，默认 console.warn */
  onStderr?: (chunk: string) => void;
}

export type NotificationHandler = (method: string, params: unknown) => void;
export type IncomingRequestHandler = (method: string, params: unknown) => Promise<unknown>;

/** 把 JSON-RPC 错误转成带 code 的 Error，调用方可按 code 分支 */
export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(error: JsonRpcErrorShape) {
    super(error.message);
    this.name = "JsonRpcError";
    this.code = error.code;
    this.data = error.data;
  }
}

/**
 * JSON-RPC 对等端：管理请求 id、超时、通知订阅与代理 → 客户端请求的应答。
 */
export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private readonly notificationHandlers = new Set<NotificationHandler>();
  private requestHandler: IncomingRequestHandler | null = null;
  private closed = false;
  private readonly defaultTimeoutMs: number;

  constructor(
    private readonly channel: RpcChannel,
    options: JsonRpcPeerOptions = {},
  ) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;
    this.channel.onLine((line) => this.handleLine(line));
    this.channel.onClose((error) => this.handleClose(error));
    this.channel.onStderr?.((chunk) => (options.onStderr ?? console.warn)(chunk));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** 发起请求；timeoutMs 传 0 表示等待代理主动完成 */
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.closed) return Promise.reject(new Error("ACP 连接已关闭"));
    const id = this.nextId;
    this.nextId += 1;

    const timeout = timeoutMs ?? this.defaultTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (timeout > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP 请求超时（${method}，${timeout}ms）`));
        }, timeout);
      }
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** 订阅代理通知（如 session/update）；返回取消订阅函数 */
  onNotification(handler: NotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  /** 设置代理 → 客户端请求的处理器（fs/*、terminal/*、权限等） */
  setRequestHandler(handler: IncomingRequestHandler | null): void {
    this.requestHandler = handler;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectAll(new Error("ACP 连接已关闭"));
    this.channel.close();
  }

  private send(message: Record<string, unknown>): void {
    try {
      this.channel.send(JSON.stringify(message));
    } catch (error) {
      console.warn("[obplugin] ACP 发送失败", error);
    }
  }

  private handleLine(line: string): void {
    const text = line.trim();
    if (!text) return;

    let message: Record<string, unknown>;
    try {
      message = JSON.parse(text) as Record<string, unknown>;
    } catch {
      console.warn("[obplugin] ACP 收到非法 JSON 行", text.slice(0, 200));
      return;
    }

    const method = typeof message.method === "string" ? message.method : null;
    const hasId = typeof message.id === "number";

    if (method && hasId) {
      void this.handleIncomingRequest(message.id as number, method, message.params);
      return;
    }
    if (method) {
      for (const handler of this.notificationHandlers) {
        try {
          handler(method, message.params);
        } catch (error) {
          console.warn("[obplugin] ACP 通知处理失败", method, error);
        }
      }
      return;
    }
    if (hasId) this.handleResponse(message);
  }

  private async handleIncomingRequest(
    id: number,
    method: string,
    params: unknown,
  ): Promise<void> {
    if (!this.requestHandler) {
      this.sendError(id, {
        code: JSON_RPC_ERRORS.methodNotFound,
        message: `未实现的方法：${method}`,
      });
      return;
    }
    try {
      const result = await this.requestHandler(method, params);
      this.send({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (error) {
      const message = errorMessage(error);
      const code =
        error instanceof JsonRpcError ? error.code : JSON_RPC_ERRORS.internalError;
      this.sendError(id, { code, message });
    }
  }

  private handleResponse(message: Record<string, unknown>): void {
    const id = message.id as number;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (pending.timer) clearTimeout(pending.timer);

    const error = message.error as JsonRpcErrorShape | undefined;
    if (error && typeof error.code === "number") {
      pending.reject(new JsonRpcError(error));
      return;
    }
    pending.resolve(message.result);
  }

  private sendError(id: number, error: JsonRpcErrorShape): void {
    this.send({ jsonrpc: "2.0", id, error });
  }

  private handleClose(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectAll(error ?? new Error("ACP 代理进程已退出"));
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

export interface SpawnChannelOptions {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** 交给 Windows cmd.exe 原样解析参数（.cmd 启动器需要） */
  verbatimArgs?: boolean;
}

/**
 * 桌面端通道：启动代理进程并桥接 stdio。
 * 非桌面端（拿不到 require）直接抛错，由调用方提示用户。
 */
export function createSpawnChannel(options: SpawnChannelOptions): RpcChannel {
  const nodeRequire = getNodeRequire();
  if (!nodeRequire) {
    throw new Error("ACP 仅桌面端支持：当前环境无法启动子进程");
  }
  if (!options.command) {
    throw new Error("请先在设置面板填写 ACP 启动命令");
  }

  const childProcess = nodeRequire("child_process") as {
    spawn: (
      command: string,
      args: string[],
      options: Record<string, unknown>,
    ) => {
      stdout: { on: (event: string, handler: (chunk: Buffer) => void) => void };
      stderr: { on: (event: string, handler: (chunk: Buffer) => void) => void };
      stdin: { write: (line: string) => void; end: () => void; writable: boolean };
      on: (event: string, handler: (...args: unknown[]) => void) => void;
      kill: () => void;
    };
  };

  const child = childProcess.spawn(options.command, options.args, {
    cwd: options.cwd,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
    windowsVerbatimArguments: options.verbatimArgs === true,
  });

  const lineHandlers: ((line: string) => void)[] = [];
  const closeHandlers: ((error?: Error) => void)[] = [];
  const stderrHandlers: ((chunk: string) => void)[] = [];
  let buffer = "";
  let closed = false;

  const emitLines = (chunk: string): void => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      for (const handler of lineHandlers) handler(line);
      index = buffer.indexOf("\n");
    }
  };

  child.stdout.on("data", (chunk: Buffer) => emitLines(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    for (const handler of stderrHandlers) handler(text);
  });
  const fail = (error: Error): void => {
    if (closed) return;
    closed = true;
    for (const handler of closeHandlers) handler(error);
  };

  child.on("close", (code: unknown) => {
    if (closed) return;
    closed = true;
    // flush 最后一行（某些代理结束时不一定带换行）
    if (buffer.trim()) {
      const rest = buffer;
      buffer = "";
      for (const handler of lineHandlers) handler(rest);
    }
    for (const handler of closeHandlers) {
      handler(code === 0 || code === null ? undefined : new Error(`ACP 代理进程退出（code ${code}）`));
    }
  });
  // spawn 的 ENOENT 等错误走 error 事件而非 close；没有监听会变成未捕获异常，请求只能挂到超时
  child.on("error", (error: unknown) => {
    fail(error instanceof Error ? error : new Error(`ACP 代理启动失败：${String(error)}`));
  });

  return {
    send(line: string): void {
      if (closed || !child.stdin.writable) return;
      child.stdin.write(`${line}\n`);
    },
    onLine(handler): void {
      lineHandlers.push(handler);
    },
    onClose(handler): void {
      closeHandlers.push(handler);
    },
    onStderr(handler): void {
      stderrHandlers.push(handler);
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        child.stdin.end();
      } catch {
        /* 进程可能已退出 */
      }
      try {
        child.kill();
      } catch {
        /* 忽略重复 kill */
      }
    },
  };
}
