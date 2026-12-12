/**
 * 一次性取文本：把流式事件收成完整字符串。
 *
 * 供打分 / 改写这类「只要最终结果、不需要逐字上屏」的内部任务使用。
 * 不新造 HTTP 层 —— 协议、超时与错误处理都复用 `providers/` 与 `core/errors`，
 * 服务商与密钥沿用 Wiki 模块的配置（`resolveApiBackend`）。
 */
import type { LLMModuleSettings } from "../../../core/settings/config";
import { errorMessage } from "../../../core/errors";
import { resolveApiBackend } from "./backend";
import { createProvider } from "./provider";
import type { ChatMessage } from "./types";

export interface CompleteOptions {
  /** 单独的 system 提示词（不复用全局设置，避免把对话人设带进内部任务） */
  system?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface CompleteResult {
  ok: boolean;
  text: string;
  /** 失败原因，供 Notice / 日志使用 */
  message?: string;
}

/** 内部任务默认等 120 秒（长文改写比对话慢） */
const DEFAULT_TIMEOUT_MS = 120_000;

/** 当前服务商预设是否配了 API Key（判断 AI 环节能不能走） */
export function hasLlmKey(llm: LLMModuleSettings): boolean {
  return Boolean(resolveApiBackend(llm, llm.preset).key);
}

/**
 * 发一次请求并收全文。
 * 返回 `ok: false` 时不抛错 —— 调用方（打分 / 改写）本来就要降级处理，
 * 统一在结果里带上原因比到处 try/catch 清楚。
 */
export async function completeText(
  llm: LLMModuleSettings,
  prompt: string,
  options: CompleteOptions = {},
): Promise<CompleteResult> {
  const backend = resolveApiBackend(llm, llm.preset);
  if (!backend.key) {
    return { ok: false, text: "", message: "未配置 API Key（设置 → Wiki 维护）" };
  }
  const baseUrl = backend.api.baseUrl.trim();
  const model = backend.api.model.trim();
  if (!baseUrl || !model) {
    return { ok: false, text: "", message: "未配置 Base URL 或模型（设置 → 高级设置）" };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  const messages: ChatMessage[] = [];
  if (options.system) messages.push({ role: "system", content: options.system });
  messages.push({ role: "user", content: prompt });

  let text = "";
  let failure = "";
  try {
    for await (const event of createProvider(backend.provider).stream({
      messages,
      model,
      apiKey: backend.key,
      baseUrl,
      temperature: options.temperature ?? 0.2,
      maxTokens: options.maxTokens ?? 2048,
      signal,
    })) {
      if (event.type === "text") {
        text += event.text;
      } else if (event.type === "error") {
        failure = event.message;
        break;
      }
    }
  } catch (error) {
    // AbortSignal.timeout 到期后 signal.aborted 为 true，错误名是 TimeoutError
    failure = signal.aborted ? `请求超时（${timeoutMs}ms）` : errorMessage(error);
  }

  if (failure) return { ok: false, text, message: failure };
  return { ok: true, text };
}
