/**
 * ACP（Agent Client Protocol）共享类型。
 *
 * 只描述协议消息形状，不含任何 Obsidian / DOM / Node 依赖，
 * 传输层、客户端与 UI 都可安全引用，单测也能直接构造假消息。
 */

export const ACP_PROTOCOL_VERSION = 1;

export type JsonRpcId = number;

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

/** JSON-RPC 标准错误码，便于调用方区分「方法不存在」与业务错误 */
export const JSON_RPC_ERRORS = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /** ACP 扩展：请求被用户或策略拒绝 */
  permissionDenied: -32001,
} as const;

export interface AcpInitializeResult {
  protocolVersion: number;
  agentCapabilities?: {
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
    loadSession?: boolean;
  };
  authMethods?: { id: string; name: string; description?: string }[];
}

export interface AcpContentBlock {
  type: "text" | string;
  text?: string;
}

export interface AcpToolCall {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: unknown[];
}

/** session/update 的已知变体，未知变体保留原始字段 */
export type AcpSessionUpdate =
  | { sessionUpdate: "agent_message_chunk"; content?: AcpContentBlock }
  | { sessionUpdate: "agent_thought_chunk"; content?: AcpContentBlock }
  | { sessionUpdate: "tool_call"; toolCallId: string; title?: string; kind?: string; status?: string }
  | { sessionUpdate: "tool_call_update"; toolCallId: string; status?: string; title?: string }
  | { sessionUpdate: "plan"; entries: AcpPlanEntry[] }
  | { sessionUpdate: string; [key: string]: unknown };

export interface AcpPlanEntry {
  content: string;
  status: "pending" | "in_progress" | "completed" | string;
  priority?: string;
}

export interface AcpSessionUpdateParams {
  sessionId: string;
  update: AcpSessionUpdate;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  /** allow_once / allow_always / reject_once / reject_always */
  kind: string;
}

export interface AcpPermissionRequest {
  sessionId: string;
  toolCall?: AcpToolCall;
  options: AcpPermissionOption[];
}

/** 客户端对权限请求的决定 */
export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface AcpPromptParams {
  sessionId: string;
  prompt: AcpContentBlock[];
}

/** 终端命令宿主；具体执行由桌面端实现，客户端只做协议转发 */
export interface AcpTerminalHost {
  create(options: {
    command: string;
    args: string[];
    env?: Record<string, string>;
    cwd?: string;
  }): Promise<string>;
  output(terminalId: string): Promise<{ output: string; truncated: boolean; exitStatus?: unknown }>;
  waitForExit(terminalId: string): Promise<{ exitCode?: number; signal?: string }>;
  kill(terminalId: string): Promise<void>;
  release(terminalId: string): Promise<void>;
}

/** 客户端注入的实现：文件读写、权限决策、终端 */
export interface AcpClientHost {
  readFile(request: { path: string; line?: number; limit?: number }): Promise<string>;
  /**
   * 写入文件。实现方负责策略校验、diff 预览与审计；
   * 拒绝时抛出带 JSON_RPC_ERRORS.permissionDenied 的错误。
   */
  writeFile(request: { path: string; content: string }): Promise<void>;
  requestPermission(request: AcpPermissionRequest): Promise<AcpPermissionOutcome>;
  terminal?: AcpTerminalHost;
}
