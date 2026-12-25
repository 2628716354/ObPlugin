/**
 * LLM 服务商预设：主界面只需要选服务商 + 粘贴密钥。
 *
 * 模型名以 DeepSeek 官方文档为准：当前 API 的 Flash 模型名为 `deepseek-flash`
 * （对应 DeepSeek-V4.1-Flash-1017），`deepseek-v4-pro` 为更强版本。
 */
import type { ProviderId } from "./types";

export type LLMPreset = "deepseek" | "openai" | "anthropic" | "custom";

export interface PresetConfig {
  id: Exclude<LLMPreset, "custom">;
  label: string;
  provider: ProviderId;
  baseUrl: string;
  model: string;
  /** 主卡片上的简要说明 */
  hint: string;
}

export const LLM_PRESETS: Record<Exclude<LLMPreset, "custom">, PresetConfig> = {
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    provider: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-flash",
    hint: "推荐：粘贴 DeepSeek API Key 即可使用",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    hint: "使用 OpenAI 官方接口",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-5",
    hint: "使用 Anthropic Messages 接口",
  },
};

export const PRESET_OPTIONS: { id: LLMPreset; label: string }[] = [
  { id: "deepseek", label: LLM_PRESETS.deepseek.label },
  { id: "openai", label: LLM_PRESETS.openai.label },
  { id: "anthropic", label: LLM_PRESETS.anthropic.label },
  { id: "custom", label: "自定义" },
];

export function isPreset(value: unknown): value is LLMPreset {
  return value === "deepseek" || value === "openai" || value === "anthropic" || value === "custom";
}

export function resolvePreset(preset: LLMPreset): PresetConfig | null {
  return preset === "custom" ? null : LLM_PRESETS[preset];
}

/** 根据现有配置推断预设，保证旧 data.json 迁移后仍能展示正确选项 */
export function inferPreset(_provider: ProviderId, baseUrl: string): LLMPreset {
  const url = baseUrl.toLowerCase();
  if (url.includes("deepseek")) return "deepseek";
  if (url.includes("openai.com")) return "openai";
  if (url.includes("anthropic.com")) return "anthropic";
  return "custom";
}
