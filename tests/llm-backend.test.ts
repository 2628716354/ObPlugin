import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type LLMModuleSettings } from "../src/core/settings/config";
import {
  backendLabel,
  defaultBackendId,
  hasApiKey,
  makeBackendId,
  parseBackendId,
  resolveApiBackend,
  sessionBackendId,
} from "../src/features/wiki/llm/backend";

function llm(overrides: Partial<LLMModuleSettings> = {}): LLMModuleSettings {
  return {
    ...structuredClone(DEFAULT_SETTINGS.llm),
    ...overrides,
  };
}

describe("对话后端选择", () => {
  it("解析与生成后端 id", () => {
    expect(makeBackendId("api", "deepseek")).toBe("api:deepseek");
    expect(parseBackendId("acp:deepseek-harness")).toEqual({
      kind: "acp",
      id: "deepseek-harness",
    });
    expect(parseBackendId("bad")).toBeNull();
    expect(parseBackendId("api:")).toBeNull();
    expect(parseBackendId("other:x")).toBeNull();
  });

  it("默认后端跟随全局设置", () => {
    expect(defaultBackendId(llm({ mode: "api", preset: "deepseek" }))).toBe("api:deepseek");
    expect(
      defaultBackendId(llm({ mode: "acp", preset: "deepseek", runtimeId: "claude-code" })),
    ).toBe("acp:claude-code");
  });

  it("会话自己的后端优先于全局默认", () => {
    const settings = llm({ mode: "api", preset: "deepseek" });
    expect(sessionBackendId("acp:deepseek-harness", settings)).toBe("acp:deepseek-harness");
    expect(sessionBackendId("broken", settings)).toBe("api:deepseek");
    expect(sessionBackendId(undefined, settings)).toBe("api:deepseek");
  });

  it("下拉标签包含直连 / ACP 前缀", () => {
    expect(backendLabel("api:deepseek")).toBe("直连 · DeepSeek");
    expect(backendLabel("api:custom")).toBe("直连 · 自定义");
    expect(backendLabel("acp:deepseek-harness")).toBe("ACP · DeepSeek Harness");
    expect(backendLabel("acp:unknown")).toBe("ACP · unknown");
  });

  it("只有配置了密钥的直连才可用", () => {
    const settings = llm({ keys: { deepseek: "sk-a", openai: "", anthropic: "", custom: "" } });
    expect(hasApiKey(settings, "deepseek")).toBe(true);
    expect(hasApiKey(settings, "openai")).toBe(false);
  });

  it("解析服务商的实际请求参数", () => {
    const settings = llm({
      provider: "openai",
      keys: { deepseek: "sk-ds", openai: "sk-oa", anthropic: "sk-an", custom: "sk-c" },
    });

    const deepseek = resolveApiBackend(settings, "deepseek");
    expect(deepseek.provider).toBe("openai");
    expect(deepseek.key).toBe("sk-ds");
    expect(deepseek.api.baseUrl).toContain("deepseek.com");

    const anthropic = resolveApiBackend(settings, "anthropic");
    expect(anthropic.provider).toBe("anthropic");
    expect(anthropic.key).toBe("sk-an");

    const custom = resolveApiBackend(settings, "custom");
    expect(custom.provider).toBe("openai");
    expect(custom.key).toBe("sk-c");
  });
});
