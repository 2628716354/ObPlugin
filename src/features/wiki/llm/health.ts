/**
 * 连接测试：用当前配置发一次极小的真实请求（约 8 token）。
 * 仅用于设置面板的「保存并测试」，不参与对话流程。
 */
import type { LLMModuleSettings } from "../../../core/settings/config";
import { createProvider } from "./provider";

export interface ConnectionResult {
  ok: boolean;
  message: string;
}

export async function testConnection(
  llm: LLMModuleSettings,
  timeoutMs = 20_000,
): Promise<ConnectionResult> {
  const api = llm.provider === "anthropic" ? llm.anthropic : llm.openai;
  if (!api.apiKey.trim()) return { ok: false, message: "请先粘贴 API Key" };
  if (!api.baseUrl.trim() || !api.model.trim()) {
    return { ok: false, message: "请先在「高级设置」中填写 Base URL 与模型" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const model = api.model.trim();

  try {
    for await (const event of createProvider(llm.provider).stream({
      messages: [{ role: "user", content: "ping" }],
      model,
      apiKey: api.apiKey.trim(),
      baseUrl: api.baseUrl.trim(),
      temperature: 0,
      maxTokens: 8,
      signal: controller.signal,
    })) {
      if (event.type === "text") return { ok: true, message: `连接成功：${model}` };
      if (event.type === "error") return { ok: false, message: event.message };
    }
    // 某些网关只返回结束事件、不返回正文，能正常结束也算连通
    return { ok: true, message: `连接成功：${model}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: controller.signal.aborted ? `连接超时（${timeoutMs}ms）` : message,
    };
  } finally {
    clearTimeout(timer);
  }
}
