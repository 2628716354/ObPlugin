/**
 * 对话后端选择：一个会话可以固定使用「API 直连」或某个「ACP 运行时」。
 *
 * 后端 id 形如 `api:deepseek` / `acp:deepseek-harness`：
 * - 选择只影响当前会话，下一条消息才生效；
 * - API 选项是否可用取决于是否配置了对应密钥；
 * - ACP 选项由运行时列表决定（未安装也可选中，发送时再提示）。
 *
 * 这里是纯逻辑，不依赖 obsidian / DOM，便于单测。
 */
import type { LLMApiSettings, LLMModuleSettings } from "../../../core/settings/config";
import { PRESET_OPTIONS, type LLMPreset } from "./presets";
import type { ProviderId } from "./types";
import { RUNTIMES } from "../runtime/agent";

export type BackendKind = "api" | "acp";

export interface BackendRef {
  kind: BackendKind;
  /** api 时为服务商预设 id，acp 时为运行时 id */
  id: string;
}

export function makeBackendId(kind: BackendKind, id: string): string {
  return `${kind}:${id}`;
}

export function parseBackendId(value: unknown): BackendRef | null {
  if (typeof value !== "string") return null;
  const index = value.indexOf(":");
  if (index <= 0) return null;
  const kind = value.slice(0, index);
  const id = value.slice(index + 1);
  if ((kind !== "api" && kind !== "acp") || !id) return null;
  return { kind, id };
}

/** 未显式选择过的会话跟随全局设置 */
export function defaultBackendId(llm: LLMModuleSettings): string {
  return llm.mode === "acp"
    ? makeBackendId("acp", llm.runtimeId || "claude-code")
    : makeBackendId("api", llm.preset);
}

/** 当前会话实际使用的后端：会话自己的优先，没有则用全局默认 */
export function sessionBackendId(sessionBackend: string | undefined, llm: LLMModuleSettings): string {
  return parseBackendId(sessionBackend) ? (sessionBackend as string) : defaultBackendId(llm);
}

export function backendLabel(id: string): string {
  const ref = parseBackendId(id);
  if (!ref) return "未知后端";
  if (ref.kind === "api") {
    const preset = PRESET_OPTIONS.find((item) => item.id === ref.id);
    return `直连 · ${preset?.label ?? ref.id}`;
  }
  const runtime = RUNTIMES.find((item) => item.id === ref.id);
  return `ACP · ${runtime?.name ?? ref.id}`;
}

/** 该服务商预设当前是否配置了密钥 */
export function hasApiKey(llm: LLMModuleSettings, preset: LLMPreset): boolean {
  return Boolean(llm.keys?.[preset]?.trim());
}

export interface ApiBackendConfig {
  provider: ProviderId;
  api: LLMApiSettings;
  key: string;
}

/** 把服务商预设解析成实际请求参数；不会修改全局设置 */
export function resolveApiBackend(
  llm: LLMModuleSettings,
  preset: LLMPreset,
): ApiBackendConfig {
  const key = llm.keys?.[preset]?.trim() ?? "";
  if (preset === "anthropic") {
    return { provider: "anthropic", api: llm.anthropic, key };
  }
  if (preset === "custom") {
    return {
      provider: llm.provider,
      api: llm.provider === "anthropic" ? llm.anthropic : llm.openai,
      key,
    };
  }
  return { provider: "openai", api: llm.openai, key };
}
