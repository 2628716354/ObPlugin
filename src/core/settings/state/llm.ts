/**
 * Wiki 维护卡片：服务商预设 / 密钥 / 采样参数、高级设置弹窗、全局策略（Wiki 根目录、标签）。
 */

import type { ProviderId } from "../../../features/wiki/llm/types";
import {
  isPreset,
  resolvePreset,
  type LLMPreset,
} from "../../../features/wiki/llm/presets";
import { testConnection } from "../../../features/wiki/llm/health";
import { slashCommandSummary } from "../../../features/wiki/logic/slash";
import { AdvancedSettingsModal } from "../../../features/wiki/ui/advanced-settings-modal";
import { SlashCommandModal } from "../../../features/wiki/ui/slash-command-modal";
import { clampLlmNumbers } from "../llm-fields";
import type { SettingsContext } from "./types";

import { Notice } from "../../ui/notice";
export interface LlmState {
  /** LLM：当前协议与当前协议的接入参数 */
  llmPreset: LLMPreset;
  llmProvider: ProviderId;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  /** 连接测试进行中 */
  llmTesting: boolean;
  /** 数字输入框绑定值可能是字符串，写回时统一 Number() */
  llmTemperature: number | string;
  llmMaxTokens: number | string;
  llmContextBudget: number | string;
  llmSystemPrompt: string;
  /** Wiki 根目录（留空 = Vault 根目录） */
  wikiRoot: string;
  /** ingest 时自动打标签 */
  tagsEnabled: boolean;
  /** 每页最多标签数（数字输入框绑定值可能是字符串） */
  tagsMax: number | string;
  /** 斜杠命令补全菜单的显示摘要 */
  slashSummary: string;
  choosePreset(preset?: string): Promise<void>;
  onPresetChange(event?: Event): Promise<void>;
  persistLlm(): Promise<void>;
  testLlm(): Promise<void>;
  openAdvancedSettings(): void;
  openSlashCommandSettings(): void;
  persistPolicies(): Promise<void>;
  persistTags(): Promise<void>;
}

export function createLlmState(ctx: SettingsContext): LlmState {
  const plugin = ctx.plugin;
  const llm = plugin.settings.llm;
  const activeApi = llm.provider === "anthropic" ? llm.anthropic : llm.openai;

  return {
    llmPreset: llm.preset,
    llmProvider: llm.provider,
    llmBaseUrl: activeApi.baseUrl,
    llmApiKey: llm.keys[llm.preset],
    llmModel: activeApi.model,
    llmTesting: false,
    llmTemperature: llm.temperature,
    llmMaxTokens: llm.maxTokens,
    llmContextBudget: llm.contextTokenBudget,
    llmSystemPrompt: llm.systemPrompt,
    wikiRoot: llm.wikiRoot,
    tagsEnabled: llm.tags.enabled,
    tagsMax: llm.tags.max,
    slashSummary: slashCommandSummary(llm.slashCommands),

    /** 下拉 change 入口：直接从事件取值，不依赖 x-model 与 x-on 的执行顺序 */
    async onPresetChange(this: LlmState, event?: Event): Promise<void> {
      const value = (event?.target as HTMLSelectElement | null)?.value;
      await this.choosePreset(value);
    },

    /** 切换服务商预设：自动写回协议、Base URL、模型与对应密钥 */
    async choosePreset(this: LlmState, preset?: string): Promise<void> {
      const candidate = isPreset(preset) ? preset : this.llmPreset;
      const next: LLMPreset = isPreset(candidate) ? candidate : "custom";
      this.llmPreset = next;
      const settings = plugin.settings.llm;
      settings.preset = next;

      const config = resolvePreset(next);
      if (config) {
        settings.provider = config.provider;
        const api = config.provider === "anthropic" ? settings.anthropic : settings.openai;
        api.baseUrl = config.baseUrl;
        api.model = config.model;
        // 切换后展示该服务商自己的密钥，并同步给对话流程
        api.apiKey = settings.keys[next];

        this.llmProvider = config.provider;
        this.llmBaseUrl = api.baseUrl;
        this.llmModel = api.model;
        this.llmApiKey = settings.keys[next];
      } else {
        // 自定义：保留现有协议与地址，密钥切到 custom 那一份
        this.llmApiKey = settings.keys.custom;
        const api = settings.provider === "anthropic" ? settings.anthropic : settings.openai;
        api.apiKey = settings.keys.custom;
      }

      await plugin.saveSettings();
      new Notice(
        config ? `已切换到 ${config.label}，模型 ${config.model}` : "已切换到自定义服务商",
        3000,
      );
    },

    async persistLlm(this: LlmState): Promise<void> {
      const settings = plugin.settings.llm;
      const api = this.llmProvider === "anthropic" ? settings.anthropic : settings.openai;
      api.baseUrl = this.llmBaseUrl.trim();
      api.apiKey = this.llmApiKey.trim();
      api.model = this.llmModel.trim();
      // 密钥按服务商独立保存，切换预设时各显各的
      settings.keys[this.llmPreset] = api.apiKey;

      clampLlmNumbers(settings, {
        temperature: this.llmTemperature,
        maxTokens: this.llmMaxTokens,
        contextTokenBudget: this.llmContextBudget,
      });
      settings.systemPrompt = this.llmSystemPrompt;

      // 把夹紧后的值回写输入框，避免显示与落盘不一致
      this.llmTemperature = settings.temperature;
      this.llmMaxTokens = settings.maxTokens;
      this.llmContextBudget = settings.contextTokenBudget;

      await plugin.saveSettings();
    },

    /** 保存密钥并发一次极小请求验证配置 */
    async testLlm(this: LlmState): Promise<void> {
      if (this.llmTesting) return;
      await this.persistLlm();

      this.llmTesting = true;
      try {
        const result = await testConnection(plugin.settings.llm);
        new Notice(result.message, result.ok ? 5000 : 10000);
      } finally {
        this.llmTesting = false;
      }
    },

    /** 打开高级设置弹窗；保存后把状态同步回当前面板 */
    openAdvancedSettings(this: LlmState): void {
      new AdvancedSettingsModal(plugin.app, plugin, () => {
        const settings = plugin.settings.llm;
        const api = settings.provider === "anthropic" ? settings.anthropic : settings.openai;

        this.llmPreset = settings.preset;
        this.llmProvider = settings.provider;
        this.llmBaseUrl = api.baseUrl;
        this.llmApiKey = settings.keys[settings.preset];
        this.llmModel = api.model;
        this.llmTemperature = settings.temperature;
        this.llmMaxTokens = settings.maxTokens;
        this.llmContextBudget = settings.contextTokenBudget;
        this.llmSystemPrompt = settings.systemPrompt;
        this.wikiRoot = settings.wikiRoot;
        this.tagsEnabled = settings.tags.enabled;
        this.tagsMax = settings.tags.max;
      }).open();
    },

    /** 打开斜杠命令管理弹窗；保存后刷新主卡片上的显示摘要 */
    openSlashCommandSettings(this: LlmState): void {
      new SlashCommandModal(plugin.app, plugin, () => {
        this.slashSummary = slashCommandSummary(plugin.settings.llm.slashCommands);
      }).open();
    },

    async persistPolicies(this: LlmState): Promise<void> {
      const settings = plugin.settings.llm;
      settings.wikiRoot = this.wikiRoot.trim();

      this.wikiRoot = settings.wikiRoot;
      await plugin.saveSettings();
      new Notice("LLM 策略已保存", 3000);
    },

    async persistTags(this: LlmState): Promise<void> {
      const settings = plugin.settings.llm;
      settings.tags.enabled = Boolean(this.tagsEnabled);
      const max = Number(this.tagsMax);
      settings.tags.max = Number.isFinite(max)
        ? Math.min(20, Math.max(1, Math.round(max)))
        : settings.tags.max;

      this.tagsEnabled = settings.tags.enabled;
      this.tagsMax = settings.tags.max;
      await plugin.saveSettings();
      new Notice(
        settings.tags.enabled
          ? `已开启自动打标签，每页最多 ${settings.tags.max} 个`
          : "已关闭自动打标签",
        3000,
      );
    },
  };
}
