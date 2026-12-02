/**
 * 协议工厂：按设置里的 provider 选 OpenAI 兼容或 Anthropic。
 */
import { AnthropicProvider } from "./providers/anthropic";
import { OpenAIProvider } from "./providers/openai";
import type { LLMProvider, ProviderId } from "./types";

export function createProvider(id: ProviderId): LLMProvider {
  return id === "anthropic" ? new AnthropicProvider() : new OpenAIProvider();
}
