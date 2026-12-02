/**
 * 设置面板：Alpine.js（CSP 构建）管理交互状态。
 * 状态方法只调插件实例的设置/更新接口，不在这里放网络与渲染逻辑。
 */
import { App, Notice, PluginSettingTab } from "obsidian";
import Alpine from "@alpinejs/csp";
import type ObPluginPlugin from "../../main";
import { installRelease, reloadPlugin } from "../updater";
import type { LLMMode, PolicyMode, ProviderId } from "../../features/wiki/llm/types";
import type { ConflictMode } from "./config";
import { TEMPLATE } from "./template";

/** Alpine 组件状态 */
interface SettingsState {
  badge: string;
  autoCheck: boolean;
  busy: boolean;
  statusText: string;
  statusState: "idle" | "checking" | "ok" | "update" | "error";
  /** 检查到的新版本号，没有则为空 */
  latest: string;
  /** 默认导出目录（输入框绑定） */
  exportFolder: string;
  /** 同名文件处理方式（下拉框绑定） */
  conflictMode: ConflictMode;
  /** 自定义下拉菜单是否展开 */
  conflictOpen: boolean;
  /** LLM：当前协议与当前协议的接入参数 */
  llmProvider: ProviderId;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  /** 数字输入框绑定值可能是字符串，写回时统一 Number() */
  llmTemperature: number | string;
  llmMaxTokens: number | string;
  llmContextBudget: number | string;
  llmSystemPrompt: string;
  /** LLM：后端模式与 ACP 配置 */
  llmMode: LLMMode;
  acpCommand: string;
  acpArgs: string;
  acpEnv: string;
  acpTimeout: number | string;
  writePolicy: PolicyMode;
  terminalPolicy: PolicyMode;
  wikiRoot: string;
  /** LLM 协议下拉菜单是否展开 */
  llmProviderOpen: boolean;
  $watch?(path: string, callback: (value: boolean) => void): void;
  init(): void;
  check(): Promise<void>;
  update(): Promise<void>;
  primaryAction(): Promise<void>;
  persistFolder(): Promise<void>;
  toggleConflictMenu(): void;
  closeConflictMenu(): void;
  chooseConflict(mode: string): Promise<void>;
  toggleLlmProviderMenu(): void;
  closeLlmProviderMenu(): void;
  chooseLlmProvider(provider: string): Promise<void>;
  persistLlm(): Promise<void>;
  persistMode(): Promise<void>;
  persistAcp(): Promise<void>;
  persistPolicies(): Promise<void>;
}

export class ObPluginSettingTab extends PluginSettingTab {
  private readonly plugin: ObPluginPlugin;

  constructor(app: App, plugin: ObPluginPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const root = containerEl.createDiv();
    root.innerHTML = TEMPLATE;

    // 每次 display 前重新注册，保证拿到最新的插件实例与设置
    Alpine.data("obpluginSettings", () => this.createState());
    Alpine.initTree(root);
  }

  hide(): void {
    Alpine.destroyTree(this.containerEl);
  }

  private createState(): SettingsState {
    const plugin = this.plugin;
    const currentVersion = plugin.manifest.version;
    const llm = plugin.settings.llm;
    const activeApi = llm.provider === "anthropic" ? llm.anthropic : llm.openai;

    return {
      badge: `v${currentVersion}`,
      autoCheck: plugin.settings.autoCheckUpdates,
      busy: false,
      statusText: "尚未检查更新",
      statusState: "idle",
      latest: "",
      exportFolder: plugin.settings.exportModule.folder,
      conflictMode: plugin.settings.exportModule.conflictMode,
      conflictOpen: false,
      llmProvider: llm.provider,
      llmBaseUrl: activeApi.baseUrl,
      llmApiKey: activeApi.apiKey,
      llmModel: activeApi.model,
      llmTemperature: llm.temperature,
      llmMaxTokens: llm.maxTokens,
      llmContextBudget: llm.contextTokenBudget,
      llmSystemPrompt: llm.systemPrompt,
      llmMode: llm.mode,
      acpCommand: llm.acp.command,
      acpArgs: llm.acp.args,
      acpEnv: llm.acp.env,
      acpTimeout: llm.acp.timeoutMs,
      writePolicy: llm.writePolicy,
      terminalPolicy: llm.terminalPolicy,
      wikiRoot: llm.wikiRoot,
      llmProviderOpen: false,

      init(this: SettingsState): void {
        // x-model 改动后写回插件设置
        this.$watch?.("autoCheck", (value: boolean) => {
          plugin.settings.autoCheckUpdates = value;
          void plugin.saveSettings();
        });
      },

      async check(this: SettingsState): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        this.statusState = "checking";
        this.statusText = "正在检查…";
        this.latest = "";

        // 面板里是用户主动触发，传 false 让「已是最新 / 检查失败」可见
        const result = await plugin.checkForUpdates(false);

        this.busy = false;
        if (result.state === "update") {
          this.latest = result.latest ?? "";
          this.statusState = "update";
          this.statusText = `发现新版本 ${result.latest}（当前 ${currentVersion}）`;
        } else if (result.state === "latest") {
          this.statusState = "ok";
          this.statusText = `已是最新版本（${currentVersion}）`;
        } else {
          this.statusState = "error";
          this.statusText = `检查失败：${result.message ?? "未知错误"}`;
        }
      },

      async update(this: SettingsState): Promise<void> {
        if (this.busy || !this.latest) return;
        this.busy = true;
        this.statusText = "正在下载更新…";

        try {
          await installRelease(plugin.app, plugin, this.latest, (progress) => {
            this.statusText = `正在下载 ${progress.file}（${progress.index}/${progress.total}）…`;
          });
          this.statusState = "ok";
          this.statusText = `已更新到 ${this.latest}，正在重新加载插件…`;
          new Notice(`ObPlugin 已更新到 ${this.latest}，正在重新加载插件…`, 3000);
          // 等文件写入稳定后只重载本插件，不重启整个 Obsidian
          window.setTimeout(() => {
            // 热重载若未真正发生，按钮必须可再次点击，否则会永久禁用
            this.busy = false;
            void reloadPlugin(plugin.app, plugin);
          }, 600);
        } catch (error) {
          this.busy = false;
          const message = error instanceof Error ? error.message : String(error);
          this.statusState = "error";
          this.statusText = `更新失败：${message}`;
          new Notice(`ObPlugin 更新失败：${message}`, 8000);
        }
      },

      async primaryAction(this: SettingsState): Promise<void> {
        await this.check();
        // 检查到新版本就直接更新，无需二次点击
        if (this.statusState === "update") {
          await this.update();
        }
      },

      async persistFolder(this: SettingsState): Promise<void> {
        const value = this.exportFolder.trim().replace(/^\/+|\/+$/g, "");
        this.exportFolder = value;
        plugin.settings.exportModule.folder = value;
        await plugin.saveSettings();
        new Notice(value ? `默认导出目录：${value}` : "已改为每次询问导出位置", 3000);
      },

      toggleConflictMenu(this: SettingsState): void {
        this.conflictOpen = !this.conflictOpen;
      },

      closeConflictMenu(this: SettingsState): void {
        this.conflictOpen = false;
      },

      async chooseConflict(this: SettingsState, mode: string): Promise<void> {
        this.conflictOpen = false;
        const next: ConflictMode = mode === "rename" ? "rename" : "overwrite";
        if (next === this.conflictMode) return;
        this.conflictMode = next;
        plugin.settings.exportModule.conflictMode = next;
        await plugin.saveSettings();
        new Notice(next === "overwrite" ? "同名文件将直接覆盖" : "同名文件将自动加序号", 3000);
      },

      toggleLlmProviderMenu(this: SettingsState): void {
        this.llmProviderOpen = !this.llmProviderOpen;
      },

      closeLlmProviderMenu(this: SettingsState): void {
        this.llmProviderOpen = false;
      },

      async chooseLlmProvider(this: SettingsState, provider: string): Promise<void> {
        this.llmProviderOpen = false;
        const next: ProviderId = provider === "anthropic" ? "anthropic" : "openai";
        if (next === this.llmProvider) return;

        // 先保存当前协议的编辑内容，再切换并加载另一套配置
        await this.persistLlm();
        this.llmProvider = next;
        plugin.settings.llm.provider = next;

        const api =
          next === "anthropic" ? plugin.settings.llm.anthropic : plugin.settings.llm.openai;
        this.llmBaseUrl = api.baseUrl;
        this.llmApiKey = api.apiKey;
        this.llmModel = api.model;

        await plugin.saveSettings();
        new Notice(`已切换到${next === "anthropic" ? "Anthropic" : "OpenAI 兼容"}接口`, 3000);
      },

      async persistLlm(this: SettingsState): Promise<void> {
        const settings = plugin.settings.llm;
        const api = this.llmProvider === "anthropic" ? settings.anthropic : settings.openai;
        api.baseUrl = this.llmBaseUrl.trim();
        api.apiKey = this.llmApiKey.trim();
        api.model = this.llmModel.trim();

        const temperature = Number(this.llmTemperature);
        if (Number.isFinite(temperature)) {
          settings.temperature = Math.min(2, Math.max(0, temperature));
        }
        const maxTokens = Number(this.llmMaxTokens);
        if (Number.isFinite(maxTokens)) {
          settings.maxTokens = Math.min(131072, Math.max(1, Math.round(maxTokens)));
        }
        const budget = Number(this.llmContextBudget);
        if (Number.isFinite(budget)) {
          settings.contextTokenBudget = Math.min(1000000, Math.max(1000, Math.round(budget)));
        }
        settings.systemPrompt = this.llmSystemPrompt;

        // 把夹紧后的值回写输入框，避免显示与落盘不一致
        this.llmTemperature = settings.temperature;
        this.llmMaxTokens = settings.maxTokens;
        this.llmContextBudget = settings.contextTokenBudget;

        await plugin.saveSettings();
      },

      async persistMode(this: SettingsState): Promise<void> {
        const next: LLMMode = this.llmMode === "acp" ? "acp" : "api";
        this.llmMode = next;
        plugin.settings.llm.mode = next;
        await plugin.saveSettings();
        new Notice(
          next === "acp"
            ? "已切换到 ACP 代理模式（仅桌面端可用）"
            : "已切换到 API 直连模式",
          3000,
        );
      },

      async persistAcp(this: SettingsState): Promise<void> {
        const acp = plugin.settings.llm.acp;
        acp.command = this.acpCommand.trim();
        acp.args = this.acpArgs.trim();
        acp.env = this.acpEnv.replace(/\r\n/g, "\n").trim();

        const timeout = Number(this.acpTimeout);
        if (Number.isFinite(timeout)) {
          acp.timeoutMs = Math.min(600000, Math.max(1000, Math.round(timeout)));
        }
        this.acpTimeout = acp.timeoutMs;
        await plugin.saveSettings();
      },

      async persistPolicies(this: SettingsState): Promise<void> {
        const settings = plugin.settings.llm;
        settings.writePolicy = this.writePolicy === "allow" ? "allow" : "prompt";
        settings.terminalPolicy = this.terminalPolicy === "allow" ? "allow" : "prompt";
        settings.wikiRoot = this.wikiRoot.trim() || "LLM Wiki";

        this.writePolicy = settings.writePolicy;
        this.terminalPolicy = settings.terminalPolicy;
        this.wikiRoot = settings.wikiRoot;
        await plugin.saveSettings();
        new Notice("LLM 策略已保存", 3000);
      },
    };
  }
}
