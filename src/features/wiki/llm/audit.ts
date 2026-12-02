/**
 * ACP 审计日志：把提示、权限决定、文件写入、终端命令记成 JSONL。
 *
 * 纯层只负责序列化，落盘由 UI 注入的 writer 完成
 * （实际写到 `<configDir>/plugins/obplugin/llm-audit.jsonl`）。
 */

export type AuditEventType = "session" | "prompt" | "permission" | "write" | "terminal" | "error";

export interface AuditEvent {
  type: AuditEventType;
  sessionId?: string;
  /** 面向人的简短说明，例如「写入 notes/a.md」 */
  detail: string;
  /** 结构化补充信息：路径、命令、决定等 */
  data?: Record<string, unknown>;
}

export interface AuditRecord extends AuditEvent {
  at: number;
}

export type AuditWriter = (line: string) => Promise<void>;

/** 把事件序列化为一行 JSON；时间由注入的时钟提供，便于测试 */
export function formatAuditRecord(event: AuditEvent, at: number): string {
  const record: AuditRecord = { at, ...event };
  return JSON.stringify(record);
}

export class AuditLog {
  constructor(
    private readonly write: AuditWriter,
    private readonly now: () => number = Date.now,
  ) {}

  /** 记录一条事件；写入失败只告警，不影响主流程 */
  async record(event: AuditEvent): Promise<void> {
    try {
      await this.write(formatAuditRecord(event, this.now()));
    } catch (error) {
      console.warn("[obplugin] 写入审计日志失败", error);
    }
  }
}
