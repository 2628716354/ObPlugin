/**
 * 异常相关工具：全项目唯一的实现。
 *
 * 曾经在 `wiki/ui/chat-utils.ts`（`errorMessage`）与 `wiki/llm/http.ts`（`describeError`）
 * 各写了一份完全相同的实现，另有二十处直接内联 `error instanceof Error ? ... : String(...)`。
 * 统一到这里，避免以后改一处漏一处。
 */

/** 提取异常文案（非 Error 也转成字符串） */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 把任意抛出物规整成 Error 实例。
 * 用于 `Promise` 拒绝、后台任务失败记录这类需要保留错误对象的场景，
 * 不要再各处手写 `error instanceof Error ? error : new Error(String(error))`。
 */
export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
