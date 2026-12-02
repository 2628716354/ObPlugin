/**
 * 设置面板：Alpine.js（CSP 构建）管理交互状态。
 * 状态方法只调插件实例的设置/更新接口，不在这里放网络与渲染逻辑。
 */
import { App, Notice, PluginSettingTab } from "obsidian";
import Alpine from "@alpinejs/csp";
import type ObPluginPlugin from "../../main";
import { installRelease, reloadPlugin } from "../updater";
import type { PolicyMode, ProviderId } from "../../features/wiki/llm/types";
import {
  isPreset,
  resolvePreset,
  type LLMPreset,
} from "../../features/wiki/llm/presets";
import { testConnection } from "../../features/wiki/llm/health";
import {
  getRuntimeStatus,
  installRuntime,
  testRuntime,
} from "../../features/wiki/runtime/runtime";
import { AdvancedSettingsModal } from "../../features/wiki/ui/advanced-settings-modal";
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
  /** LLM：全局策略与 ACP 运行时状态 */
  acpEnabled: boolean;
  acpStatusText: string;
  acpStatusState: "unsupported" | "not-installed" | "installed";
  acpDetail: string;
  acpBusy: boolean;
  acpInstallDisabled: boolean;
  acpTestDisabled: boolean;
  writePolicy: PolicyMode;
  terminalPolicy: PolicyMode;
  wikiRoot: string;
  $watch?(path: string, callback: (value: boolean) => void): void;
  init(): void;
  check(): Promise<void>;
  update(): Promise<void>;
  primaryAction(): Promise<void>;
  persistFolder(): Promise<void>;
  toggleConflictMenu(): void;
  closeConflictMenu(): void;
  chooseConflict(mode: string): Promise<void>;
  choosePreset(preset?: string): Promise<void>;
  onPresetChange(event?: Event): Promise<void>;
  persistLlm(): Promise<void>;
  testLlm(): Promise<void>;
  openAdvancedSettings(): void;
  persistAcpMode(): Promise<void>;
  refreshAcpStatus(): void;
  installAcp(): Promise<void>;
  testAcp(): Promise<void>;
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
      acpEnabled: llm.mode === "acp",
      acpStatusText: "尚未检测",
      acpStatusState: "unsupported",
      acpDetail: "",
      acpBusy: false,
      acpInstallDisabled: true,
      acpTestDisabled: true,
      writePolicy: llm.writePolicy,
      terminalPolicy: llm.terminalPolicy,
      wikiRoot: llm.wikiRoot,

      init(this: SettingsState): void {
        // x-model 改动后写回插件设置
        this.$watch?.("autoCheck", (value: boolean) => {
          plugin.settings.autoCheckUpdates = value;
          void plugin.saveSettings();
        });
        this.refreshAcpStatus();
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

      /** 下拉 change 入口：直接从事件取值，不依赖 x-model 与 x-on 的执行顺序 */
      async onPresetChange(this: SettingsState, event?: Event): Promise<void> {
        const value = (event?.target as HTMLSelectElement | null)?.value;
        await this.choosePreset(value);
      },

      /** 切换服务商预设：自动写回协议、Base URL、模型与对应密钥 */
      async choosePreset(this: SettingsState, preset?: string): Promise<void> {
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

      async persistLlm(this: SettingsState): Promise<void> {
        const settings = plugin.settings.llm;
        const api = this.llmProvider === "anthropic" ? settings.anthropic : settings.openai;
        api.baseUrl = this.llmBaseUrl.trim();
        api.apiKey = this.llmApiKey.trim();
        api.model = this.llmModel.trim();
        // 密钥按服务商独立保存，切换预设时各显各的
        settings.keys[this.llmPreset] = api.apiKey;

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

      /** 保存密钥并发一次极小请求验证配置 */
      async testLlm(this: SettingsState): Promise<void> {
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
      openAdvancedSettings(this: SettingsState): void {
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
          this.writePolicy = settings.writePolicy;
          this.terminalPolicy = settings.terminalPolicy;
          this.wikiRoot = settings.wikiRoot;
        }).open();
      },

      /** 启用/关闭 ACP；未安装运行时不允许开启 */
      async persistAcpMode(this: SettingsState): Promise<void> {
        if (this.acpEnabled && this.acpStatusState !== "installed") {
          this.acpEnabled = false;
          new Notice("请先安装 ACP 运行时，再启用 ACP");
          return;
        }
        plugin.settings.llm.mode = this.acpEnabled ? "acp" : "api";
        await plugin.saveSettings();
        new Notice(this.acpEnabled ? "已启用 ACP 代理" : "已切换为 API 直连", 3000);
      },

      /** 刷新运行时状态与按钮可用性 */
      refreshAcpStatus(this: SettingsState): void {
        const status = getRuntimeStatus();
        this.acpStatusState = status.state;
        this.acpStatusText = status.detail;
        this.acpInstallDisabled = this.acpBusy || status.state !== "not-installed";
        this.acpTestDisabled = this.acpBusy || status.state !== "installed";
      },

      /** 一键下载并安装官方独立运行时 */
      async installAcp(this: SettingsState): Promise<void> {
        if (this.acpBusy) return;
        this.acpBusy = true;
        this.acpInstallDisabled = true;
        this.acpTestDisabled = true;
        this.acpDetail = "正在准备下载…";

        try {
          const status = await installRuntime((text) => {
            this.acpDetail = text;
          });
          this.acpStatusState = status.state;
          this.acpStatusText = status.detail;
          this.acpDetail = status.detail;
          new Notice(`ACP 运行时已安装：${status.detail}`, 5000);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.acpDetail = `安装失败：${message}`;
          this.acpStatusText = "安装失败";
          new Notice(`ACP 运行时安装失败：${message}`, 12000);
        } finally {
          this.acpBusy = false;
          this.refreshAcpStatus();
        }
      },

      /** 启动一次 ACP 握手，验证运行时与凭证 */
      async testAcp(this: SettingsState): Promise<void> {
        if (this.acpBusy) return;
        this.acpBusy = true;
        this.acpInstallDisabled = true;
        this.acpTestDisabled = true;
        this.acpDetail = "正在测试 ACP…";

        try {
          const message = await testRuntime(plugin.settings.llm);
          this.acpDetail = message;
          new Notice(message, 5000);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.acpDetail = `测试失败：${message}`;
          new Notice(`ACP 测试失败：${message}`, 12000);
        } finally {
          this.acpBusy = false;
          this.refreshAcpStatus();
        }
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
