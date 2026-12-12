/**
 * 异常文案提取：全项目唯一的实现。
 *
 * 曾经在 `wiki/ui/chat-utils.ts`（`errorMessage`）与 `wiki/llm/http.ts`（`describeError`）
 * 各写了一份完全相同的实现，另有二十处直接内联 `error instanceof Error ? ... : String(...)`。
 * 统一到这里，避免以后改一处漏一处。
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
