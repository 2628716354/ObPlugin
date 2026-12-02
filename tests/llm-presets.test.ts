import { describe, expect, it } from "vitest";
import {
  LLM_PRESETS,
  PRESET_OPTIONS,
  inferPreset,
  isPreset,
  resolvePreset,
} from "../src/features/wiki/llm/presets";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/core/settings/config";

describe("LLM 服务商预设", () => {
  it("DeepSeek 默认使用 deepseek-flash 与官方地址", () => {
    expect(LLM_PRESETS.deepseek).toMatchObject({
      provider: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-flash",
    });
  });

  it("按 baseUrl 推断预设", () => {
    expect(inferPreset("openai", "https://api.deepseek.com/v1")).toBe("deepseek");
    expect(inferPreset("openai", "https://api.openai.com/v1")).toBe("openai");
    expect(inferPreset("anthropic", "https://api.anthropic.com")).toBe("anthropic");
    expect(inferPreset("openai", "https://my-gateway.example.com/v1")).toBe("custom");
  });

  it("自定义没有预设配置", () => {
    expect(resolvePreset("custom")).toBeNull();
    expect(resolvePreset("deepseek")?.model).toBe("deepseek-flash");
  });

  it("合法值判断与下拉选项完整", () => {
    expect(isPreset("deepseek")).toBe(true);
    expect(isPreset("unknown")).toBe(false);
    expect(PRESET_OPTIONS.map((option) => option.id)).toEqual([
      "deepseek",
      "openai",
      "anthropic",
      "custom",
    ]);
  });
});

describe("预设相关的设置迁移", () => {
  it("新安装默认 DeepSeek", () => {
    expect(DEFAULT_SETTINGS.llm.preset).toBe("deepseek");
    expect(DEFAULT_SETTINGS.llm.openai.model).toBe("deepseek-flash");
  });

  it("旧配置没有 preset 时按 baseUrl 推断", () => {
    const settings = normalizeSettings({
      llm: {
        provider: "openai",
        openai: { baseUrl: "https://api.deepseek.com/v1", apiKey: "sk-test" },
      },
    });
    expect(settings.llm.preset).toBe("deepseek");
    expect(settings.llm.openai.apiKey).toBe("sk-test");
  });

  it("非法 preset 回落为推断值", () => {
    const settings = normalizeSettings({
      llm: {
        preset: "nope",
        provider: "anthropic",
        anthropic: { baseUrl: "https://api.anthropic.com" },
      },
    });
    expect(settings.llm.preset).toBe("anthropic");
  });

  it("ACP 默认 agent 为 claude-code，旧命令字段不再自动填充", () => {
    const settings = normalizeSettings({
      llm: { acp: { command: "", args: "" } },
    });
    expect(settings.llm.acp.agentId).toBe("claude-code");
    expect(settings.llm.acp.command).toBe("");
    expect(settings.llm.acp.args).toBe("");
  });

  it("旧密钥迁移到当前预设，并同步给生效协议", () => {
    const settings = normalizeSettings({
      llm: {
        provider: "openai",
        openai: { baseUrl: "https://api.deepseek.com/v1", apiKey: "sk-ds" },
      },
    });
    expect(settings.llm.preset).toBe("deepseek");
    expect(settings.llm.keys.deepseek).toBe("sk-ds");
    expect(settings.llm.keys.openai).toBe("");
    expect(settings.llm.openai.apiKey).toBe("sk-ds");
  });

  it("各服务商密钥独立，切换预设互不影响", () => {
    const settings = normalizeSettings({
      llm: {
        preset: "openai",
        provider: "openai",
        keys: { deepseek: "sk-ds", openai: "sk-oa", anthropic: "sk-an", custom: "" },
        openai: { baseUrl: "https://api.openai.com/v1" },
      },
    });
    expect(settings.llm.openai.apiKey).toBe("sk-oa");
    expect(settings.llm.keys.deepseek).toBe("sk-ds");
    expect(settings.llm.keys.anthropic).toBe("sk-an");
  });

  it("清空当前预设密钥不会被旧 apiKey 回填", () => {
    const settings = normalizeSettings({
      llm: {
        preset: "deepseek",
        provider: "openai",
        keys: { deepseek: "", openai: "sk-oa", anthropic: "", custom: "" },
        openai: { baseUrl: "https://api.deepseek.com/v1", apiKey: "old" },
      },
    });
    expect(settings.llm.openai.apiKey).toBe("");
  });
});
