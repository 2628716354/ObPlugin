/**
 * 设置面板：Alpine.js（CSP 构建）管理交互状态。
 * 状态方法只调插件实例的设置/更新接口，不在这里放网络与渲染逻辑。
 */
import { App, Notice, PluginSettingTab } from "obsidian";
import Alpine from "@alpinejs/csp";
import type ObPluginPlugin from "../../main";
import type { FeatureModule } from "../feature";
import { installRelease, reloadPlugin } from "../updater";
import type { ProviderId } from "../../features/wiki/llm/types";
import {
  isPreset,
  resolvePreset,
  type LLMPreset,
} from "../../features/wiki/llm/presets";
import { testConnection } from "../../features/wiki/llm/health";
import { getRuntimeDefinition } from "../../features/wiki/runtime/agent";
import {
  getRuntimeStatus,
  installRuntime,
  openRuntimeDirectory,
  testRuntime,
  uninstallRuntime,
} from "../../features/wiki/runtime/runtime";
import { slashCommandSummary } from "../../features/wiki/logic/slash";
import { AdvancedSettingsModal } from "../../features/wiki/ui/advanced-settings-modal";
import { SlashCommandModal } from "../../features/wiki/ui/slash-command-modal";
import { openStyleSettings } from "../../features/style-settings";
import {
  openVaultSwitchPicker,
  vaultSwitchStatus,
} from "../../features/vault-switch";
import { SortableList } from "../ui/sortable-list";
import { enhanceTooltips, hideTooltip } from "../ui/tooltip";
import { CapabilityModal } from "./capability-modal";
import { capabilitySummary } from "../capabilities";
import type { ConflictMode } from "./config";
import { normalizeFeatureOrder, orderFeatures } from "./config";
import { clampLlmNumbers } from "./llm-fields";
import { buildTemplate, type FeatureItem } from "./template";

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
  runtimeId: string;
  runtimeReady: boolean;
  runtimeBusy: boolean;
  claudeInstalled: boolean;
  claudeStatusText: string;
  dshInstalled: boolean;
  dshManaged: boolean;
  dshStatusText: string;
  runtimeProgressVisible: boolean;
  runtimeProgressStyle: string;
  runtimeProgressText: string;
  runtimeCanCancel: boolean;
  wikiRoot: string;
  /** ingest 时自动打标签 */
  tagsEnabled: boolean;
  /** 每页最多标签数（数字输入框绑定值可能是字符串） */
  tagsMax: number | string;
  /** 斜杠命令补全菜单的显示摘要 */
  slashSummary: string;
  /** 齿轮浮层里的功能列表 */
  featureItems: FeatureItem[];
  /** 功能 id → 是否启用，供卡片 x-show 使用 */
  featureEnabled: Record<string, boolean>;
  $watch?(path: string, callback: (value: boolean) => void): void;
  $refs?: Record<string, HTMLElement>;
  $root?: HTMLElement;
  $nextTick?(callback: () => void): void;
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
  openSlashCommandSettings(): void;
  /** 打开样式设置面板 */
  openStyleSettings(): void;
  /** 打开该功能的命令 / 功能区图标管理弹窗 */
  openCapabilities(featureId: string): void;
  /** 仓库快速切换的运行状态文案 */
  vaultSwitchStatus: string;
  /** 打开仓库选择器 */
  openVaultSwitchPicker(): void;
  persistAcpMode(): Promise<void>;
  persistRuntime(): Promise<void>;
  refreshRuntimes(): void;
  startInstall(id: string): Promise<void>;
  runTest(id: string): Promise<void>;
  removeRuntime(id: string): void;
  installClaude(): Promise<void>;
  installDsh(): Promise<void>;
  testClaude(): Promise<void>;
  testDsh(): Promise<void>;
  uninstallClaude(): void;
  uninstallDsh(): void;
  openClaudeFolder(): void;
  openDshFolder(): void;
  openFolder(id: string): Promise<void>;
  cancelRuntime(): void;
  persistPolicies(): Promise<void>;
  persistTags(): Promise<void>;
  isFeatureOn(id: string): boolean;
  toggleFeature(id: string): Promise<void>;
  /** 齿轮菜单拖拽手柄上的空点击：阻止 label 误触开关 */
  noop(): void;
  /** 功能顺序被拖动后同步状态并落盘 */
  onFeatureReorder(keys: string[]): void;
}

export class ObPluginSettingTab extends PluginSettingTab {
  private readonly plugin: ObPluginPlugin;
  private readonly features: FeatureModule[];
  /** 点击齿轮菜单外部 / 窗口失焦时收起浮层 */
  private outsideHandler: ((event: Event) => void) | null = null;
  /** Esc 收起浮层 */
  private escapeHandler: ((event: Event) => void) | null = null;
  /** 窗口失焦（切到其它应用）时收起浮层 */
  private blurHandler: (() => void) | null = null;
  private clickHandler: ((event: Event) => void) | null = null;
  /** 当前设置面板根节点：能力弹窗改完后回来更新齿轮提示 */
  private settingsRoot: HTMLElement | null = null;

  constructor(app: App, plugin: ObPluginPlugin, features: FeatureModule[]) {
    super(app, plugin);
    this.plugin = plugin;
    this.features = features;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const root = containerEl.createDiv();
    this.settingsRoot = root;
    const orderedFeatures = orderFeatures(this.features, this.plugin.settings.featureOrder);
    root.innerHTML = buildTemplate(
      orderedFeatures.map((feature) => ({
        id: feature.id,
        name: feature.name,
        html: feature.settingsCard(),
      })),
    );

    const closeAll = (): void => {
      root
        .querySelectorAll<HTMLDetailsElement>(".obplugin-feature-menu-wrap[open]")
        .forEach((menu) => {
          menu.open = false;
        });
    };

    const closeMenus = (event: Event): void => {
      const target = event.target as Node | null;
      if (!target) return;
      root
        .querySelectorAll<HTMLDetailsElement>(".obplugin-feature-menu-wrap[open]")
        .forEach((menu) => {
          if (!menu.contains(target)) menu.open = false;
        });
    };

    const closeOnEscape = (event: Event): void => {
      if ((event as KeyboardEvent).key === "Escape") closeAll();
    };

    const closeOnBlur = (): void => closeAll();

    // 兜底：浮层自带透明背板，点击背板直接收起，不依赖事件传播顺序
    const onClick = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (target?.classList.contains("obplugin-feature-backdrop")) closeAll();
    };
    root.addEventListener("click", onClick);
    this.clickHandler = onClick;

    // 用 window 捕获阶段：比 document 更早，Obsidian 自己的事件处理挡不住
    window.addEventListener("pointerdown", closeMenus, true);
    window.addEventListener("keydown", closeOnEscape, true);
    window.addEventListener("blur", closeOnBlur);
    this.outsideHandler = closeMenus;
    this.escapeHandler = closeOnEscape;
    this.blurHandler = closeOnBlur;

    // 每次 display 前重新注册，保证拿到最新的插件实例与设置
    Alpine.data("obpluginSettings", () => this.createState());
    Alpine.initTree(root);
    // 齿轮提示不能是一句到处一样的「命令与图标」：换成该功能实际挂了几条、隐藏了几条
    this.refreshCapabilityTips(root);
    // 模板里所有 `[data-tip]` 统一接上共享的即时悬浮提示
    enhanceTooltips(root);
  }

  /** 设置面板改完能力后刷新齿轮提示（面板可能已关闭，判空即可） */
  private refreshCapabilityTipsNow(): void {
    if (this.settingsRoot) this.refreshCapabilityTips(this.settingsRoot);
  }

  /** 卡片齿轮的悬浮提示：按当前注册结果生成「命令 N · 图标 M（隐藏 K）」 */
  private refreshCapabilityTips(root: HTMLElement): void {
    const gears = root.querySelectorAll<HTMLElement>(".obplugin-card-gear");
    for (let index = 0; index < gears.length; index += 1) {
      const gear = gears[index];
      const featureId = gear.dataset.featureId;
      if (!featureId) continue;
      const summary = capabilitySummary(this.plugin.listCapabilities(featureId));
      gear.setAttribute("data-tip", summary ? `${summary}｜点击管理` : "管理命令与图标");
    }
  }

  hide(): void {
    if (this.outsideHandler) {
      window.removeEventListener("pointerdown", this.outsideHandler, true);
      this.outsideHandler = null;
    }
    if (this.escapeHandler) {
      window.removeEventListener("keydown", this.escapeHandler, true);
      this.escapeHandler = null;
    }
    if (this.blurHandler) {
      window.removeEventListener("blur", this.blurHandler);
      this.blurHandler = null;
    }
    if (this.clickHandler) {
      this.containerEl.removeEventListener("click", this.clickHandler);
      this.clickHandler = null;
    }
    Alpine.destroyTree(this.containerEl);
    hideTooltip(this.containerEl.ownerDocument);
  }

  private createState(): SettingsState {
    const plugin = this.plugin;
    const features = this.features;
    const tab = this;
    const currentVersion = plugin.manifest.version;
    const llm = plugin.settings.llm;
    const activeApi = llm.provider === "anthropic" ? llm.anthropic : llm.openai;
    // 运行时安装/取消在闭包里共享，避免把 AbortController 放进 Alpine 响应式状态
    let activeAbort: AbortController | null = null;
    let lastProgressAt = 0;

    // 功能清单直接从 FeatureModule 列表生成，新增功能无需改设置面板；顺序取用户保存值
    const featureItems: FeatureItem[] = orderFeatures(
      this.features,
      plugin.settings.featureOrder,
    ).map((feature) => ({
      id: feature.id,
      name: feature.name,
      enabled: plugin.isFeatureEnabled(feature.id),
      sortLabel: `拖拽排序 ${feature.name}`,
    }));
    const featureEnabled: Record<string, boolean> = {};
    for (const item of featureItems) featureEnabled[item.id] = item.enabled;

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
      runtimeId: llm.runtimeId,
      runtimeReady: false,
      runtimeBusy: false,
      claudeInstalled: false,
      claudeStatusText: "尚未检测",
      dshInstalled: false,
      dshManaged: false,
      dshStatusText: "尚未检测",
      runtimeProgressVisible: false,
      runtimeProgressStyle: "width: 0%",
      runtimeProgressText: "",
      runtimeCanCancel: false,
      wikiRoot: llm.wikiRoot,
      tagsEnabled: llm.tags.enabled,
      tagsMax: llm.tags.max,
      slashSummary: slashCommandSummary(llm.slashCommands),
      vaultSwitchStatus: vaultSwitchStatus(),
      featureItems,
      featureEnabled,

      init(this: SettingsState): void {
        // x-model 改动后写回插件设置
        this.$watch?.("autoCheck", (value: boolean) => {
          plugin.settings.autoCheckUpdates = value;
          void plugin.saveSettings();
        });
        // x-ref / x-for 在这一帧才就绪；事件委托在容器上，之后行怎么重建都不用重绑
        this.$nextTick?.(() => {
          const list = this.$refs?.featureList;
          if (!list) return;
          new SortableList(list, {
            handleSelector: ".obplugin-feature-drag",
            onReorder: (keys) => this.onFeatureReorder(keys),
          });
        });
        this.refreshRuntimes();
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
          this.wikiRoot = settings.wikiRoot;
          this.tagsEnabled = settings.tags.enabled;
          this.tagsMax = settings.tags.max;
        }).open();
      },

      /** 打开斜杠命令管理弹窗；保存后刷新主卡片上的显示摘要 */
      openSlashCommandSettings(this: SettingsState): void {
        new SlashCommandModal(plugin.app, plugin, () => {
          this.slashSummary = slashCommandSummary(plugin.settings.llm.slashCommands);
        }).open();
      },

      openStyleSettings(): void {
        openStyleSettings();
      },

      /** 卡片标题旁齿轮：管理该功能的命令与功能区图标（隐藏 / 改名 / 换图标） */
      openCapabilities(this: SettingsState, featureId: string): void {
        const feature = features.find((item) => item.id === featureId);
        new CapabilityModal(
          plugin.app,
          plugin,
          featureId,
          feature?.name ?? featureId,
          // 改完名称 / 显隐后顺手更新卡片齿轮的提示（「命令 2 · 图标 1（隐藏 1）」）
          () => tab.refreshCapabilityTipsNow(),
        ).open();
      },

      openVaultSwitchPicker(): void {
        openVaultSwitchPicker();
        this.vaultSwitchStatus = vaultSwitchStatus();
      },

      /** 启用/关闭 ACP；未安装时也允许先打开，便于进入列表安装 */
      async persistAcpMode(this: SettingsState): Promise<void> {
        plugin.settings.llm.mode = this.acpEnabled ? "acp" : "api";
        await plugin.saveSettings();
        new Notice(
          this.acpEnabled
            ? "已启用 ACP 代理，请安装并选择一个运行时"
            : "已切换为 API 直连",
          3000,
        );
      },

      /** 切换当前运行时 */
      async persistRuntime(this: SettingsState): Promise<void> {
        plugin.settings.llm.runtimeId = this.runtimeId;
        await plugin.saveSettings();
        this.refreshRuntimes();
      },

      /** 刷新两个可安装运行时的状态 */
      refreshRuntimes(this: SettingsState): void {
        const claude = getRuntimeStatus("claude-code");
        this.claudeInstalled = claude.state === "installed";
        this.claudeStatusText = claude.detail;

        const dsh = getRuntimeStatus("deepseek-harness");
        this.dshInstalled = dsh.state === "installed";
        this.dshManaged = dsh.source === "managed";
        this.dshStatusText = dsh.detail;

        this.runtimeReady = getRuntimeStatus(this.runtimeId).state === "installed";
      },

      /** 安装指定运行时，带下载进度 */
      async startInstall(this: SettingsState, id: string): Promise<void> {
        if (this.runtimeBusy) return;

        const status = getRuntimeStatus(id);
        const label = getRuntimeDefinition(id)?.name ?? id;
        if (status.state === "installed") {
          new Notice(`${label} 已安装`);
          return;
        }
        if (status.state === "unsupported") {
          new Notice(status.detail);
          return;
        }

        this.runtimeBusy = true;
        this.runtimeProgressVisible = true;
        this.runtimeCanCancel = true;
        this.runtimeProgressText = "准备下载…";
        this.runtimeProgressStyle = "width: 0%";

        const controller = new AbortController();
        activeAbort = controller;

        try {
          const result = await installRuntime(id, {
            signal: controller.signal,
            onText: (text) => {
              this.runtimeProgressText = text;
            },
            onDownload: (progress) => {
              const now = Date.now();
              if (now - lastProgressAt < 120) return;
              lastProgressAt = now;
              const loadedMb = (progress.loaded / 1048576).toFixed(1);
              if (progress.total > 0) {
                const percent = Math.min(100, Math.round((progress.loaded / progress.total) * 100));
                this.runtimeProgressStyle = `width: ${percent}%`;
                this.runtimeProgressText = `已下载 ${loadedMb} / ${(
                  progress.total / 1048576
                ).toFixed(1)} MB（${percent}%）`;
              } else {
                this.runtimeProgressText = `已下载 ${loadedMb} MB`;
              }
            },
          });
          this.runtimeProgressStyle = "width: 100%";
          this.runtimeProgressText = result.detail;
          new Notice(`${label} 安装完成：${result.detail}`, 5000);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.runtimeProgressText = controller.signal.aborted
            ? "已取消安装"
            : `安装失败：${message}`;
          new Notice(`${label} 安装失败：${message}`, 12000);
        } finally {
          activeAbort = null;
          this.runtimeBusy = false;
          this.runtimeCanCancel = false;
          this.refreshRuntimes();
        }
      },

      /** 启动一次 ACP 握手，验证运行时与凭证 */
      async runTest(this: SettingsState, id: string): Promise<void> {
        if (this.runtimeBusy) return;

        const status = getRuntimeStatus(id);
        if (status.state !== "installed") {
          new Notice("请先安装该运行时");
          return;
        }

        this.runtimeBusy = true;
        this.runtimeProgressVisible = true;
        this.runtimeCanCancel = false;
        this.runtimeProgressText = "正在测试 ACP…";
        this.runtimeProgressStyle = "width: 30%";

        try {
          const message = await testRuntime({ ...plugin.settings.llm, runtimeId: id });
          this.runtimeProgressStyle = "width: 100%";
          this.runtimeProgressText = message;
          new Notice(message, 5000);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.runtimeProgressText = `测试失败：${message}`;
          new Notice(`ACP 测试失败：${message}`, 12000);
        } finally {
          this.runtimeBusy = false;
          this.refreshRuntimes();
        }
      },

      /** 卸载指定运行时 */
      removeRuntime(this: SettingsState, id: string): void {
        if (this.runtimeBusy) return;
        if (getRuntimeStatus(id).state !== "installed") return;
        uninstallRuntime(id);
        this.runtimeProgressVisible = false;
        this.runtimeProgressText = "";
        this.refreshRuntimes();
        new Notice("已卸载运行时", 3000);
      },

      async installClaude(this: SettingsState): Promise<void> {
        await this.startInstall("claude-code");
      },

      async installDsh(this: SettingsState): Promise<void> {
        await this.startInstall("deepseek-harness");
      },

      async testClaude(this: SettingsState): Promise<void> {
        await this.runTest("claude-code");
      },

      async testDsh(this: SettingsState): Promise<void> {
        await this.runTest("deepseek-harness");
      },

      uninstallClaude(this: SettingsState): void {
        this.removeRuntime("claude-code");
      },

      uninstallDsh(this: SettingsState): void {
        this.removeRuntime("deepseek-harness");
      },

      /** 在系统文件管理器中定位安装目录 */
      async openFolder(this: SettingsState, id: string): Promise<void> {
        try {
          await openRuntimeDirectory(id);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          new Notice(`无法打开安装目录：${message}`, 8000);
        }
      },

      openClaudeFolder(this: SettingsState): void {
        void this.openFolder("claude-code");
      },

      openDshFolder(this: SettingsState): void {
        void this.openFolder("deepseek-harness");
      },

      cancelRuntime(): void {
        activeAbort?.abort();
      },

      async persistPolicies(this: SettingsState): Promise<void> {
        const settings = plugin.settings.llm;
        settings.wikiRoot = this.wikiRoot.trim();

        this.wikiRoot = settings.wikiRoot;
        await plugin.saveSettings();
        new Notice("LLM 策略已保存", 3000);
      },

      async persistTags(this: SettingsState): Promise<void> {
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

      isFeatureOn(this: SettingsState, id: string): boolean {
        return Boolean(this.featureEnabled[id]);
      },

      /** 齿轮菜单里的开关：保存设置并立即注册/撤销功能 */
      async toggleFeature(this: SettingsState, id: string): Promise<void> {
        const item = this.featureItems.find((entry) => entry.id === id);
        if (!item) return;
        const next = !item.enabled;
        item.enabled = next;
        this.featureEnabled[id] = next;
        await plugin.setFeatureEnabled(id, next);
        if (id === "vault-switch") this.vaultSwitchStatus = vaultSwitchStatus();
        new Notice(next ? `已启用「${item.name}」` : `已停用「${item.name}」`, 3000);
      },

      /** 手柄点击落进 label 时不要连带切换开关 */
      noop(): void {},

      /** 拖拽结束：同步菜单顺序、即时重排设置卡片并写回设置 */
      onFeatureReorder(this: SettingsState, keys: string[]): void {
        const order = normalizeFeatureOrder(keys);
        this.featureItems = orderFeatures(this.featureItems, order);
        plugin.settings.featureOrder = order;
        void plugin.saveSettings();

        // 卡片由各功能自己的 settingsCard() 提供，这里只按 id 调整 DOM 顺序，
        // 不重建 DOM：Alpine 的 x-show / x-model 绑定与开关状态都原样保留。
        const root = this.$root;
        if (!root) return;
        for (const id of order) {
          const block = root.querySelector<HTMLElement>(
            `.obplugin-feature-block[data-feature-id="${id}"]`,
          );
          if (block) root.appendChild(block);
        }
      },
    };
  }
}
